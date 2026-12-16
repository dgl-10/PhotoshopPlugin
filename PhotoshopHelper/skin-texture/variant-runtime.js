'use strict';

/**
 * Strict host for the import-free SkinBench WebAssembly binaries.
 * Each computation gets a fresh instance in a disposable worker. Only compiled code is
 * cached here; Wasm linear memory and response buffers never escape that worker.
 *
 * The .wasm modules are not covered by this file's license: they may be used only inside
 * PhotoshopHelper and must not be loaded by other software. See LICENSE-SKIN-TEXTURE.txt.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { resolveUnpackedPath } = require('./unpacked-path');
const { DEFAULT_RECIPE, FORMULA_DEFINITIONS } = require('./formula-definitions');
const { AREOLA_DEFINITIONS } = require('./areola-definitions');
const modules = new Map();

/**
 * Resolve the pinned asset for a known product formula or areola variant (task20). The areola
 * pins are looked up here only; checkWasmCore and getWasmCoreIdentity stay skin-only, so a
 * missing areola binary never stops the skin recipe.
 */
function definition(formulaId) {
    const formula = FORMULA_DEFINITIONS[formulaId] || AREOLA_DEFINITIONS[formulaId];
    if (!formula) throw new Error(`Unknown formulaId: ${formulaId}`);
    return formula;
}

/** Verify bytes before either reporting an identity or compiling executable code. */
function verifyWasmBytes(bytes, formulaId) {
    const formula = definition(formulaId);
    const actual = crypto.createHash('sha256').update(bytes).digest('hex');
    if (actual !== formula.sha256) {
        throw new Error(`Skin texture core ${formula.fileName} failed integrity check: expected SHA-256 ${formula.sha256}, got ${actual}.`);
    }
    return actual;
}

/** Read a pinned binary and verify its SHA-256 digest before compiling. */
function readVerified(formulaId) {
    const formula = definition(formulaId);
    const file = resolveUnpackedPath(path.join(__dirname, formula.fileName));
    let bytes;
    try {
        bytes = fs.readFileSync(file);
    } catch (error) {
        throw new Error(`Skin texture core ${file} is unavailable (${error.code || error.message}). Reinstall PhotoshopHelper or restore the pinned ${formula.fileName} from the repository.`);
    }
    verifyWasmBytes(bytes, formulaId);
    return bytes;
}

/** Check all assets without allocating Wasm memory or running a formula. */
function checkWasmCore() {
    try {
        for (const id of Object.keys(FORMULA_DEFINITIONS)) readVerified(id);
        return null;
    } catch (error) {
        return error.message;
    }
}

/** Return verified per-formula provenance, plus a digest identifying the complete recipe. */
function getWasmCoreIdentity() {
    const formulas = Object.values(FORMULA_DEFINITIONS).map(formula => {
        readVerified(formula.id);
        return {
            formulaId: formula.id, name: formula.variant, fileName: formula.fileName,
            version: formula.variantVersion, sha256: formula.sha256,
            rawSha256: formula.sha256, matchesPinned: true
        };
    });
    const sha256 = crypto.createHash('sha256').update(JSON.stringify(formulas)).digest('hex');
    return { name: DEFAULT_RECIPE, version: '2.0.0', sha256, matchesPinned: true, formulas };
}

/** Compile a WebAssembly module and reject any binary that declares host imports. */
function compileImportFreeModule(bytes, label = 'Wasm module') {
    const module = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(module).length) {
        throw new Error(`${label}: host imports are not allowed.`);
    }
    return module;
}

/** Reverify the disk asset even if its compiled module was already cached in this thread. */
function loadWasmModule(formulaId) {
    const bytes = readVerified(formulaId);
    if (!modules.has(formulaId)) {
        modules.set(formulaId, compileImportFreeModule(bytes, definition(formulaId).fileName));
    }
    return modules.get(formulaId);
}

/** Validate the complete contract ABI, including response length and exported memory. */
function createWasmInstance(formulaId) {
    const instance = new WebAssembly.Instance(loadWasmModule(formulaId), {});
    const exports = instance.exports;
    const functions = ['skinbench_alloc', 'skinbench_dealloc', 'skinbench_compute', 'skinbench_response_ptr', 'skinbench_response_len'];
    if (definition(formulaId).areolaInput === 2) functions.push('skinbench_compute_with_mask');
    if (!(exports.memory instanceof WebAssembly.Memory) || functions.some(key => typeof exports[key] !== 'function')) {
        throw new Error(`${definition(formulaId).fileName}: required SkinBench ABI exports are missing.`);
    }
    return { instance, exports };
}

/**
 * Execute contract JSON and copy validated grayscale planes out of Wasm memory.
 * Allocation and compute may grow memory, invalidating prior JS views; create each view
 * only after the call that can grow it. No view into Wasm is returned to a caller.
 */
function executeWasm(formulaId, request, targetInstance = null, areolaMask = null) {
    const { fileName, areolaInput } = definition(formulaId);
    if (areolaMask !== null && (areolaInput !== 2 || !(areolaMask instanceof Uint8Array)
        || areolaMask.length !== request.width * request.height * 2)) {
        throw new Error(`${fileName}: an areola stencil needs the v2 ABI and two bytes per patch pixel.`);
    }
    const { exports } = targetInstance || createWasmInstance(formulaId);
    const input = Buffer.from(JSON.stringify(request), 'utf8');
    const ptr = exports.skinbench_alloc(input.length);
    if (!ptr) throw new Error(`${fileName}: Wasm request allocation failed.`);
    let maskPtr = 0;
    try {
        if (areolaMask) {
            maskPtr = exports.skinbench_alloc(areolaMask.length);
            if (!maskPtr) throw new Error(`${fileName}: Wasm stencil allocation failed.`);
        }
        // Either allocation may grow linear memory. Create the view after both allocations.
        const inputMemory = new Uint8Array(exports.memory.buffer);
        inputMemory.set(input, ptr);
        if (areolaMask) inputMemory.set(areolaMask, maskPtr);
        const started = performance.now();
        const code = areolaMask ? exports.skinbench_compute_with_mask(ptr, input.length, maskPtr, areolaMask.length)
            : exports.skinbench_compute(ptr, input.length);
        const computeMs = Math.round((performance.now() - started) * 1000) / 1000;
        const responsePtr = exports.skinbench_response_ptr();
        const responseLen = exports.skinbench_response_len();
        const memory = exports.memory.buffer;
        if (responseLen < 4 || responsePtr < 0 || responsePtr + responseLen > memory.byteLength) {
            throw new Error(`${fileName}: invalid Wasm response bounds (code ${code}).`);
        }
        const bytes = new Uint8Array(memory, responsePtr, responseLen);
        const headerLen = new DataView(memory, responsePtr, responseLen).getUint32(0, true);
        if (headerLen > responseLen - 4) throw new Error(`${fileName}: invalid Wasm response header length.`);
        const header = JSON.parse(Buffer.from(bytes.subarray(4, 4 + headerLen)).toString('utf8'));
        if (code !== 0 || header.status !== 'ok') {
            throw new Error(`${fileName}: ${header.errorMessage || `skinbench_compute failed with code ${code}`}`);
        }
        if (!Array.isArray(header.layers)) throw new Error(`${fileName}: missing response layers.`);
        const layers = {};
        const payloadStart = 4 + headerLen;
        let layerEnd = 0;
        for (const layer of header.layers) {
            if (typeof layer.id !== 'string' || Object.hasOwn(layers, layer.id)
                || !Number.isInteger(layer.byteOffset) || layer.byteOffset < 0
                || layer.byteLength !== request.width * request.height
                || payloadStart + layer.byteOffset + layer.byteLength > responseLen) {
                throw new Error(`${fileName}: invalid response layer bounds or identifier.`);
            }
            layers[layer.id] = bytes.slice(payloadStart + layer.byteOffset, payloadStart + layer.byteOffset + layer.byteLength);
            layerEnd = Math.max(layerEnd, layer.byteOffset + layer.byteLength);
        }
        // The optional common map follows the unchanged grayscale layer payload.
        let faceMap;
        if (header.faceMap !== undefined) {
            const slot = header.faceMap;
            if (!slot || slot.byteOffset !== layerEnd || !Number.isSafeInteger(slot.byteLength)
                || slot.byteLength <= 0 || payloadStart + layerEnd + slot.byteLength !== responseLen) {
                throw new Error(`${fileName}: invalid numeric face map bounds.`);
            }
            faceMap = bytes.slice(payloadStart + layerEnd);
        }
        return { status: header.status, header, layers, faceMap, diagnostics: header.diagnostics || {}, computeMs,
            wasmMemoryBytes: memory.byteLength };
    } finally {
        if (maskPtr) exports.skinbench_dealloc(maskPtr, areolaMask.length);
        exports.skinbench_dealloc(ptr, input.length);
    }
}

module.exports = {
    verifyWasmBytes, readVerified, checkWasmCore, getWasmCoreIdentity, loadWasmModule, createWasmInstance, executeWasm,
    // Exported for testing only; production code compiles verified pinned files via loadWasmModule.
    compileImportFreeModule
};
