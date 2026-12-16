'use strict';

/**
 * Shared plumbing for the areola tests (task20): independent expectations (the pinned binary
 * file names and hashes are transcribed here, not imported), synthetic stencil paint, and small
 * scene helpers. Not a test file itself.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SKIN_TEXTURE_DIR = path.join(__dirname, '../skin-texture');

/**
 * The two areola variants, top to bottom, updated by the author's decision of 22 November
 * 2026: "Areola Formula 1/2" in the order of the face formulas (Formula 1, then Formula 2); one earlier variant was removed in task28.
 */
const AREOLA_VARIANTS = Object.freeze([
    { id: 'areola_formula_1', label: 'Areola Formula 1', group: 'Areola Formula 1', visible: true, variant: 'areola_formula_1', version: '2.0.0',
        fileName: 'areola_formula_1.wasm', layers: ['Nipple', 'Areola Tubercles', 'Areola Skin'],
        outputs: ['areola_formula_1_nipple', 'areola_formula_1_tubercles', 'areola_formula_1_skin'] },
    { id: 'areola_formula_2', label: 'Areola Formula 2', group: 'Areola Formula 2', visible: false, variant: 'areola_formula_2', version: '2.0.0',
        fileName: 'areola_formula_2.wasm', layers: ['Nipple', 'Areola Tubercles', 'Areola Skin'],
        outputs: ['areola_formula_2_nipple', 'areola_formula_2_tubercles', 'areola_formula_2_skin'] }
]);

/** Skip reason when a private areola binary is absent from this checkout; false when all are there. */
function missingAreolaBinaryReason() {
    const missing = AREOLA_VARIANTS.filter(v => !fs.existsSync(path.join(SKIN_TEXTURE_DIR, v.fileName))).map(v => v.fileName);
    return missing.length ? `Private areola Wasm files missing: ${missing.join(', ')}` : false;
}

/** Skip reason covering the skin formula binaries as well (the default recipe needs them). */
function missingAllBinariesReason() {
    return missingAreolaBinaryReason() || require('./skinTextureTestSupport').missingBinaryReason();
}

/** SHA-256 of a private binary as it lies on disk. */
function sha256OfFile(fileName) {
    return crypto.createHash('sha256').update(fs.readFileSync(path.join(SKIN_TEXTURE_DIR, fileName))).digest('hex');
}

/**
 * Two areolas of one picture, a rotated one and an axis-aligned one, as they would reach
 * ps_skin_texture_start (document pixels).
 */
function twoAreolas() {
    return [
        { areola: { center: [300, 250], radii: [40, 30], angleDeg: 20 }, nipple: [302, 251], nippleRadiusPx: 8 },
        { areola: { center: [500, 260], radii: [38, 30], angleDeg: -10 } }
    ];
}

/**
 * Capture every exchange file Helper put into the data folder before the apply script runs,
 * decoded with the exchange module. The files are the independent record of what Helper computed.
 *
 * @param {object} fake - The fake Photoshop of a harness.
 * @param {string} dataFolder - Its data folder.
 * @returns {Map<string, {header: object, payload: Uint8Array}>} By output key, filled when apply runs.
 */
function captureExchangeFiles(fake, dataFolder) {
    const exchange = require('../skin-texture/exchange');
    const captured = new Map();
    fake.state.beforeScript = payload => {
        if (!payload.code.includes('Skin texture: write')) return;
        for (const name of fs.readdirSync(dataFolder).filter(n => n.startsWith('skin-texture-') && !n.endsWith('.partial'))) {
            const bytes = new Uint8Array(fs.readFileSync(path.join(dataFolder, name)));
            const decoded = exchange.decode(bytes);
            captured.set(decoded.header.output, { header: decoded.header, payload: Uint8Array.from(decoded.payload) });
        }
    };
    return captured;
}

/** Photoshop's reduced 16-bit range and its inverse, as the texture layers use them. */
const to16 = v => Math.round(v * 32768 / 255);
const from16 = w => Math.round(w * 255 / 32768);
// task20: texture layers use the relief mapping (128 -> 16384, the Linear Light neutral); its inverse.
const fromRelief16 = w => (w <= 16384 ? Math.round(w / 128) : Math.round(128 + (w - 16384) * 127 / 16384));

/**
 * Plain recursive view of a fake layer tree, for "the old scene is unchanged" checks.
 *
 * @param {object[]} layers - Sibling layers.
 * @returns {object[]} Parentage, order and visible properties.
 */
function snapshotLayerTree(layers) {
    return Array.from(layers || []).map(layer => ({
        id: layer.id, name: layer.name, kind: layer.kind, visible: layer.visible, opacity: layer.opacity,
        blendMode: String(layer.blendMode), parentId: layer.parent ? layer.parent.id : null,
        hasMask: Boolean(layer.mask), children: snapshotLayerTree(layer.layers)
    }));
}

/** All layers depth-first, as the original objects. */
function flattenLayers(layers) {
    const result = [];
    for (const layer of layers || []) {
        result.push(layer, ...flattenLayers(layer.layers));
    }
    return result;
}

// ---- Synthetic selections and pictures ------------------------------------------------------

// ---- The blue/yellow stencil layer (task35) ---------------------------------------------------

const BLUE = Object.freeze([0, 102, 255]);
const YELLOW = Object.freeze([255, 230, 0]);

/**
 * Chunky straight-alpha RGBA pixels of coloured ellipses composed in order (a later shape lies
 * over an earlier one, like a brush stroke). Built here, independently of the product's own
 * rasterizer, so reader tests do not depend on it.
 *
 * @param {{ color: number[], center: number[], radii: number[], angleDeg?: number, fade?: number }[]} shapes -
 *   fade: width in pixels of a linear alpha ramp inwards from the edge; 0 or absent is a hard edge.
 * @param {{ width: number, height: number }} [clip] - Keep only pixels inside this canvas.
 * @returns {{ left: number, top: number, width: number, height: number, data: Uint8Array }}
 */
function paintShapes(shapes, clip = null) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const shape of shapes) {
        const t = (shape.angleDeg || 0) * Math.PI / 180;
        const hx = Math.hypot(shape.radii[0] * Math.cos(t), shape.radii[1] * Math.sin(t));
        const hy = Math.hypot(shape.radii[0] * Math.sin(t), shape.radii[1] * Math.cos(t));
        x0 = Math.min(x0, shape.center[0] - hx); y0 = Math.min(y0, shape.center[1] - hy);
        x1 = Math.max(x1, shape.center[0] + hx); y1 = Math.max(y1, shape.center[1] + hy);
    }
    const left = Math.max(clip ? 0 : -Infinity, Math.floor(x0)), top = Math.max(clip ? 0 : -Infinity, Math.floor(y0));
    const right = Math.min(clip ? clip.width : Infinity, Math.ceil(x1)), bottom = Math.min(clip ? clip.height : Infinity, Math.ceil(y1));
    const width = right - left, height = bottom - top;
    const data = new Uint8Array(width * height * 4);
    for (const shape of shapes) {
        const t = (shape.angleDeg || 0) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
        const small = Math.min(shape.radii[0], shape.radii[1]);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const dx = left + x + 0.5 - shape.center[0], dy = top + y + 0.5 - shape.center[1];
                const q = Math.hypot((dx * c + dy * s) / shape.radii[0], (-dx * s + dy * c) / shape.radii[1]);
                if (q >= 1) continue;
                const a = shape.fade ? Math.min(1, (1 - q) * small / shape.fade) : 1;
                if (a <= 0) continue;
                const at = (y * width + x) * 4;
                const under = data[at + 3] / 255;
                const outA = a + under * (1 - a);
                for (let k = 0; k < 3; k++) data[at + k] = Math.round((shape.color[k] * a + data[at + k] * under * (1 - a)) / outA);
                data[at + 3] = Math.round(outA * 255);
            }
        }
    }
    return { left, top, width, height, data };
}

/** Document pixel bounds of everything with alpha in an RGBA window, as { x, y, width, height } or null. */
function alphaBounds(window, minAlpha = 1) {
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0; y < window.height; y++) {
        for (let x = 0; x < window.width; x++) {
            if (window.data[(y * window.width + x) * 4 + 3] < minAlpha) continue;
            x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
    }
    return x1 < 0 ? null : { x: window.left + x0, y: window.top + y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** The paint of the two areolas of twoAreolas(): soft blue ovals, a yellow nipple on the first one. */
function twoAreolaShapes() {
    return [
        { color: BLUE, center: [300, 250], radii: [40, 30], angleDeg: 20, fade: 6 },
        { color: YELLOW, center: [302, 251], radii: [8, 8] },
        { color: BLUE, center: [500, 260], radii: [38, 30], angleDeg: -10, fade: 6 }
    ];
}

/**
 * Add a transparent pixel layer to a fake document the way a person would have it in the panel:
 * at the top of the root, or inside the given group, with any name; optionally with paint.
 *
 * @param {object} fake - Fake Photoshop of a harness.
 * @param {object} [options]
 * @param {string} [options.name] - Layer name.
 * @param {object} [options.parent] - A fake group to put the layer into (first child); default the root top.
 * @param {object[]} [options.shapes] - paintShapes() input; none leaves the layer empty.
 * @param {object} [options.pixels] - A ready pixel window instead of shapes.
 * @param {boolean} [options.clip] - Clip the shapes to the canvas.
 * @returns {Promise<object>} The fake layer.
 */
async function addStencil(fake, { name = 'Areola stencil [blue / yellow]', parent = null, shapes = null, pixels = null, clip = false } = {}) {
    const { doc, constants } = fake;
    const layer = await doc.createPixelLayer({ name });
    if (parent) await layer.move(parent, constants.ElementPlacement.PLACEINSIDE);
    else if (doc.layers[0] !== layer) await layer.move(doc.layers[0], constants.ElementPlacement.PLACEBEFORE);
    if (pixels) layer.pixels = pixels;
    else if (shapes) layer.pixels = paintShapes(shapes, clip ? { width: doc.width, height: doc.height } : null);
    return layer;
}

module.exports = {
    SKIN_TEXTURE_DIR, AREOLA_VARIANTS, missingAreolaBinaryReason, missingAllBinariesReason, sha256OfFile,
    twoAreolas, captureExchangeFiles, to16, from16, fromRelief16, snapshotLayerTree, flattenLayers,
    BLUE, YELLOW, paintShapes, alphaBounds, twoAreolaShapes, addStencil
};
