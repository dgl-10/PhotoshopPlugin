'use strict';

/**
 * Exercise the stencil route to the real v2 Wasm with synthetic geometry and simulated Photoshop.
 * Since task35 every areola job follows a blue/yellow stencil layer; fields.areolas only adds numbers.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { makeHarness } = require('./skinTextureFakes');
const support = require('./skinTextureAreolasSupport');
const { captureExchangeFiles, missingAreolaBinaryReason, missingAllBinariesReason } = support;
const recipe = require('../skin-texture/recipe-request');
const exchange = require('../skin-texture/exchange');
const { computeAreolas } = require('../skin-texture/areola-engine');
const { AREOLA_DEFINITIONS, FIXED_AREOLA_PARAMS } = require('../skin-texture/areola-definitions');
const { decodePaint } = require('../skin-texture/areola-markup');

const BENCH_ROOT = process.env.SKINBENCH_ROOT || path.resolve(__dirname, '../../../SkinBench');
const RUNNER_FILE = path.join(BENCH_ROOT, 'variants', 'runner.js');
// SkinBench keeps its own folder names; its build script for Helper holds the table.
const BENCH_BUILD_FILE = path.join(BENCH_ROOT, 'variants', 'build-helper.js');
const benchVariantDir = name => path.join(BENCH_ROOT, 'variants', require(BENCH_BUILD_FILE).FORMULAS[name]);
const CHECKS_CASES_DIR = path.join(BENCH_ROOT, 'bench', 'areola_v2_checks', 'cases');
const SIDE_VIEW_CHECK_CASES = [
    'case01_profile_sliver',
    'case04_occluded_gun_profile',
    'case05_near_profile_pair',
    'case06_shirt_occluded_profile',
    'synthetic_side'
];

const RECT = { x: 0, y: 0, width: 200, height: 140 };
const FRONTAL = { areola: { center: [78, 70], radii: [48, 36], angleDeg: 8 }, nipple: [136, 70], nippleRadiusPx: 8 };
const PROFILE = { ...FRONTAL, turn: [0.94, 0], nippleProtrusionPx: 58 };
const STENCIL = { areola_mask: { layer_id: 4 } };
const args = { recipe: 'areola_v1', rect: RECT, px_per_mm: 4 };

/** The stencil reader's answer for the paint of FRONTAL (a blue oval and a yellow nipple beside it). */
function paintedFrontal() {
    const window = support.paintShapes([
        { color: support.BLUE, center: FRONTAL.areola.center, radii: FRONTAL.areola.radii, angleDeg: FRONTAL.areola.angleDeg },
        { color: support.YELLOW, center: FRONTAL.nipple, radii: [FRONTAL.nippleRadiusPx, FRONTAL.nippleRadiusPx] }
    ]);
    return decodePaint(window.data, 4, { x: window.left, y: window.top, width: window.width, height: window.height });
}

test('section 11 validates pose, canonicalizes frontal defaults and delivers pose to both v2 variants', () => {
    const check = record => recipe.checkRequestShape({ ...args, ...STENCIL, fields: { areolas: [record] } });
    assert.equal(check(FRONTAL).key, check({ ...FRONTAL, turn: [0, 0], nippleProtrusionPx: null, nippleAxisDeg: 0 }).key);
    assert.throws(() => check({ ...FRONTAL, turn: [0.8, 0.8] }), /length from 0 to 0.99/);
    assert.throws(() => check({ ...FRONTAL, nippleProtrusionPx: 1 }), /required for positive protrusion/);
    assert.throws(() => check({ ...PROFILE, nippleAxisDeg: 3601 }), /nippleAxisDeg/);
    const painted = paintedFrontal();
    const normalized = recipe.normalizeForDocument(check(PROFILE), RECT, painted);
    // task35: the region is the painted stencil, not the oval band.
    assert.deepEqual(normalized.areola.region.rect, painted.rect);
    const expectedProfile = [{ ...PROFILE, nippleAxisDeg: 0 }];
    assert.deepEqual(normalized.areola.requests.areola_formula_1.fields.areolas, expectedProfile);
    assert.deepEqual(normalized.areola.requests.areola_formula_2.fields.areolas, expectedProfile);
    assert.deepEqual(normalized.areola.from, [{ oval: 'agent', nipple: 'agent', pose: 'agent' }]);
    assert.throws(() => recipe.checkRequestShape({ ...args, body_part: 'arm', recipe: 'skin_v2', areola_mask: { layer_id: 4 } }), /belongs to body_part "chest"/);
});

test('a job without the read stencil cannot be built: the paint is required', () => {
    const request = recipe.checkRequestShape({ ...args, ...STENCIL, fields: { areolas: [FRONTAL] } });
    assert.throws(() => recipe.normalizeForDocument(request, RECT), error => error.code === 'AREOLA_STENCIL_REQUIRED');
});

/** A hard-edged filled box as RGBA paint, for exact independent checks of the weights. */
function boxPaint(parts) {
    const left = Math.min(...parts.map(p => p.box[0])), top = Math.min(...parts.map(p => p.box[1]));
    const right = Math.max(...parts.map(p => p.box[2])), bottom = Math.max(...parts.map(p => p.box[3]));
    const width = right - left, height = bottom - top;
    const data = new Uint8Array(width * height * 4);
    for (const { color, box } of parts) {
        for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) data.set([...color, 255], ((y - top) * width + x - left) * 4);
    }
    return { left, top, width, height, data };
}

test('MCP stencil path keeps both Areola Formula 1 and Areola Formula 2 neutral on air and clothing, including the chest cut-out', { skip: missingAllBinariesReason() }, async t => {
    const harness = makeHarness(t, { document: RECT });
    const stencil = await support.addStencil(harness.fake, { pixels: boxPaint([
        { color: support.BLUE, box: [91, 47, 126, 93] },
        { color: support.YELLOW, box: [125, 62, 144, 78] }
    ]) });
    const taskId = await harness.startTask();
    const captured = captureExchangeFiles(harness.fake, harness.dataFolder);
    const start = await harness.call('ps_skin_texture_start', { ...args, recipe: 'skin_v2', task_id: taskId, request_id: 'side-stencil',
        fields: { areolas: [PROFILE] }, areola_mask: { layer_id: stencil.id } });
    assert.equal(start.isError, false, start.text);
    const ready = await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
    const [formula1, formula2] = ready.areolas.variants;
    assert.equal(formula1.visible, true);
    assert.equal(formula1.areola_input, 2);
    assert.equal(formula2.visible, false);
    assert.equal(formula2.areola_input, 2);
    assert.ok(formula1.transition[0].outerScale >= 1.6, `expected Areola Formula 1 outerScale >= 1.6, got ${formula1.transition[0].outerScale}`);
    assert.deepEqual(ready.areolas.region, { x: 91, y: 47, width: 53, height: 46 });
    // The agent's turn and stick-out reached the records; the paint gave the rest.
    assert.deepEqual(ready.areolas.records[0].turn, [0.94, 0]);
    assert.equal(ready.areolas.records[0].nippleProtrusionPx, 58);
    assert.deepEqual(ready.areolas.from[0], { oval: 'agent', nipple: 'agent', pose: 'agent' });

    const applied = await harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: start.json.job_id, mask_source: { kind: 'selection' } });
    assert.equal(applied.json.phase, 'applied', applied.text);
    assert.deepEqual(applied.json.apply.structure.subgroups.slice(0, 2).map(group => group.visible), [true, false]);
    const cutout = captured.get('areola_cutout');
    const { rect } = cutout.header;
    const weights = new Uint8Array(rect.width * rect.height * 2);
    for (const prefix of ['areola_formula_1', 'areola_formula_2']) {
        const nippleLayer = captured.get(`${prefix}_nipple`).payload;
        const otherLayers = ['skin', 'tubercles'].map(layer => captured.get(`${prefix}_${layer}`).payload);
        let reliefBeyondOval = false;
        for (let i = 0; i < rect.width * rect.height; i++) {
            const x = rect.x + i % rect.width, y = rect.y + Math.floor(i / rect.width);
            const nipple = x >= 125 && x < 144 && y >= 62 && y < 78;
            const blue = !nipple && x >= 91 && x < 126 && y >= 47 && y < 93;
            weights[i * 2] = blue ? 255 : 0;
            weights[i * 2 + 1] = nipple ? 255 : 0;
            if (prefix === 'areola_formula_1') assert.equal(cutout.payload[i], blue || nipple ? 0 : 255);
            if (!blue && !nipple) assert.ok([nippleLayer, ...otherLayers].every(layer => layer[i] === 128), `${prefix} ${x},${y}`);
            if (nipple && x >= 127 && nippleLayer[i] !== 128) reliefBeyondOval = true;
        }
        assert.ok(reliefBeyondOval, `${prefix} draws nipple relief outside the oval`);
    }
    const expectedMask = { width: rect.width, height: rect.height, byteLength: weights.length,
        sha256: createHash('sha256').update(weights).digest('hex') };
    assert.deepEqual(formula2.areola_mask, expectedMask);
    assert.deepEqual(formula1.areola_mask, expectedMask);
});

test('MCP stencil tool prepares and reuses its layer; the reader takes alpha, fits geometry; apply hides the paint in the group', { skip: missingAreolaBinaryReason() }, async t => {
    const harness = makeHarness(t, { document: { ...RECT, bits: 16 } });
    const taskId = await harness.startTask();
    const { fake } = harness;
    const prepare = () => harness.call('ps_skin_texture_areola_stencil', { task_id: taskId });
    const first = await prepare();
    assert.equal(first.isError, false, first.text);
    const id = first.json.layer_id;
    assert.equal(first.json.created, true);
    assert.equal(fake.state.activeTool, 'paintbrushTool');
    assert.deepEqual(fake.state.foregroundColor, { red: 0, green: 102, blue: 255 });
    assert.deepEqual(fake.state.backgroundColor, { red: 255, green: 230, blue: 0 });
    const second = await prepare();
    assert.equal(second.json.layer_id, id);
    assert.equal(second.json.created, false);

    const start = requestId => harness.call('ps_skin_texture_start', { ...args, task_id: taskId, request_id: requestId, areola_mask: { layer_id: id } });
    const blank = await start('blank-markup');
    assert.ok(blank.json, blank.text);
    assert.equal(blank.json.error.code, 'AREOLA_STENCIL_EMPTY', blank.text);
    const layer = fake.doc.layers.find(item => item.id === id);
    const width = 48, height = 36;
    const data = new Uint8Array(width * height * 4);
    // Cyan is semi-transparent, yellow is warm and lies partly past the blue region.
    for (let y = 1; y < 35; y++) for (let x = 1; x < 32; x++) data.set([20, 150, 195, 96], (y * width + x) * 4);
    for (let y = 12; y < 24; y++) for (let x = 30; x < 47; x++) data.set([235, 146, 24, 255], (y * width + x) * 4);
    layer.pixels = { left: 73, top: 46, width, height, data };
    const started = await start('painted-markup');
    assert.equal(started.isError, false, started.text);
    const ready = await harness.waitForPhase(taskId, started.json.job_id, ['ready', 'failed']);
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
    assert.deepEqual(ready.areolas.records[0].nipple, [111.5, 64]);
    assert.equal(ready.areolas.records[0].turn, undefined, 'paint offset cannot tell the turn from occlusion');
    assert.deepEqual(ready.areolas.from[0], { oval: 'stencil', nipple: 'stencil', pose: 'frontal' });
    assert.deepEqual(ready.areolas.stencil, { layer_id: id });
    assert.equal(ready.areolas.mask_source, undefined, 'replaced by "stencil"');
    assert.equal(fs.readdirSync(harness.dataFolder).some(name => name.startsWith('skin-areola-read-')), false);
    const rect = ready.areolas.region;
    const weights = new Uint8Array(rect.width * rect.height * 2);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const alpha = data[(y * width + x) * 4 + 3];
        const offset = ((46 + y - rect.y) * rect.width + 73 + x - rect.x) * 2;
        if (alpha) weights[offset + (alpha === 255 ? 1 : 0)] = alpha;
    }
    const expectedMaskSha = createHash('sha256').update(weights).digest('hex');
    assert.equal(ready.areolas.variants[0].areola_input, 2);
    assert.equal(ready.areolas.variants[1].areola_input, 2);
    assert.equal(ready.areolas.variants[0].areola_mask.sha256, expectedMaskSha);
    assert.equal(ready.areolas.variants[1].areola_mask.sha256, expectedMaskSha);
    const applied = await harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: started.json.job_id, mask_source: { kind: 'selection' } });
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { stencil } = applied.json.apply.structure;
    assert.equal(stencil.id, id);
    assert.equal(stencil.visible, false);
    assert.equal(stencil.inGroup, applied.json.apply.structure.mainGroup.id);
    assert.equal(layer.visible, false);
    assert.equal(layer.parent.id, stencil.inGroup);
    assert.deepEqual(layer.pixels.data, data, 'hide the guide and retain editable strokes');
});

// A tight patch and an unmarked corner exercise both document-space cropping and neutrality.
const PART_RECT = { x: 44, y: 50, width: 24, height: 26 };
const inPart = (x, y) => y < 62 || x < 62;

for (const part of ['areola', 'nipple']) {
    test(`MCP applies ${part} alone from paint without a group mask`, { skip: missingAreolaBinaryReason() }, async t => {
        const harness = makeHarness(t, { document: { ...RECT, hasSelection: false } });
        const taskId = await harness.startTask();
        const captured = captureExchangeFiles(harness.fake, harness.dataFolder);
        const prepared = await harness.call('ps_skin_texture_areola_stencil', { task_id: taskId });
        assert.equal(prepared.isError, false, prepared.text);
        const id = prepared.json.layer_id;
        const { x: left, y: top, width, height } = PART_RECT;
        const data = new Uint8Array(width * height * 4);
        const color = part === 'areola' ? [0, 102, 255, 255] : [255, 230, 0, 255];
        for (let i = 0; i < width * height; i++) {
            if (inPart(left + i % width, top + Math.floor(i / width))) data.set(color, i * 4);
        }
        harness.fake.doc.layers.find(layer => layer.id === id).pixels = { left, top, width, height, data };
        const start = await harness.call('ps_skin_texture_start', { ...args, rect: PART_RECT, task_id: taskId,
            request_id: 'single-part', areola_mask: { layer_id: id } });
        assert.equal(start.isError, false, start.text);
        const ready = await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
        assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
        assert.doesNotMatch(ready.next_step, /mask_source/);
        const [record] = ready.areolas.records;
        if (part === 'nipple') {
            // The nipple-only oval is a circle around the nipple with radius nipple / 0.3.
            assert.equal(ready.areolas.from[0].oval, 'circle around the nipple');
            assert.deepEqual(record.areola.radii[0], record.areola.radii[1]);
            assert.ok(Math.abs(record.areola.radii[0] - record.nippleRadiusPx / 0.3) < 1e-9);
        } else {
            assert.equal(ready.areolas.from[0].oval, 'stencil');
            assert.equal(ready.areolas.from[0].nipple, 'centre of the oval');
        }
        const applied = await harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: start.json.job_id });
        assert.equal(applied.json.phase, 'applied', applied.text);
        assert.equal(applied.json.apply.structure.mainGroup.hasUserMask, false);
        assert.equal(applied.json.apply.structure.mainGroup.mask, null);
        const group = harness.fake.doc.layers.find(layer => layer.id === applied.json.apply.structure.mainGroup.id);
        assert.equal(group.mask, null);

        // Missing channels must be neutral across both v2 variants.
        let formula1Relief = false;
        let formula2Relief = false;
        for (const [key, { header, payload }] of captured) {
            assert.deepEqual(header.rect, PART_RECT);
            const visible = (part === 'nipple') === key.endsWith('_nipple');
            for (let i = 0; i < payload.length; i++) {
                const allowed = visible && inPart(PART_RECT.x + i % PART_RECT.width, PART_RECT.y + Math.floor(i / PART_RECT.width));
                if (!allowed) assert.equal(payload[i], 128, `${key} at ${i}`);
                else if (payload[i] !== 128) {
                    if (key.includes('formula_1')) formula1Relief = true;
                    if (key.includes('formula_2')) formula2Relief = true;
                }
            }
        }
        assert.ok(formula1Relief, `Areola Formula 1 draws relief for ${part}-only stencil`);
        assert.ok(formula2Relief, `Areola Formula 2 draws relief for ${part}-only stencil`);
    });
}

for (const partialSide of ['nipple', 'areola']) {
    test(`MCP applies mixed paint with only the ${partialSide} on the second side`, { skip: missingAreolaBinaryReason() }, async t => {
        const harness = makeHarness(t, { document: { ...RECT, hasSelection: false } });
        const taskId = await harness.startTask();
        const prepared = await harness.call('ps_skin_texture_areola_stencil', { task_id: taskId });
        assert.equal(prepared.isError, false, prepared.text);
        const layerId = prepared.json.layer_id;
        const layer = harness.fake.doc.layers.find(layer => layer.id === layerId);

        // One full side plus a single visible part on the other. Leave transparent pixels
        // between them so that a texture leaking outside either mark can be detected.
        const { width, height } = RECT;
        const data = new Uint8Array(width * height * 4);
        const blue = [0, 102, 255, 255], yellow = [255, 230, 0, 255];
        const within = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
        for (let i = 0; i < width * height; i++) {
            const x = i % width + 0.5, y = Math.floor(i / width) + 0.5;
            if (within(x, y, 59, 64, 8, 7) || (partialSide === 'nipple' && within(x, y, 155, 67, 9, 8))) {
                data.set(yellow, i * 4);
            } else if (within(x, y, 56, 62, 26, 20) || (partialSide === 'areola' && within(x, y, 143, 66, 22, 17))) {
                data.set(blue, i * 4);
            }
        }
        layer.pixels = { left: 0, top: 0, width, height, data };
        const captured = captureExchangeFiles(harness.fake, harness.dataFolder);

        const start = await harness.call('ps_skin_texture_start', { ...args, task_id: taskId, request_id: 'mixed-paint',
            areola_mask: { layer_id: layerId } });
        assert.equal(start.isError, false, start.text);
        const ready = await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
        assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
        const [left, right] = ready.areolas.records;
        assert.equal(ready.areolas.records.length, 2);
        assert.deepEqual(left.nipple, [59, 64], 'the nearby yellow mark stays paired with the blue oval');
        assert.deepEqual(right.areola.center, [partialSide === 'nipple' ? 155 : 143, partialSide === 'nipple' ? 67 : 66]);
        assert.deepEqual(right.nipple, right.areola.center);

        const applied = await harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: start.json.job_id });
        assert.equal(applied.json.phase, 'applied', applied.text);
        assert.equal(applied.json.apply.structure.mainGroup.hasUserMask, false);
        assert.equal(layer.visible, false);
        assert.equal(captured.size, 6, 'both variants produced their three texture layers');

        const changed = new Set();
        for (const [key, { header, payload }] of captured) {
            const rect = header.rect;
            const part = key.endsWith('_nipple') ? 'nipple' : 'areola';
            const variant = key.includes('formula_2') ? 'formula_2' : 'formula_1';
            for (let i = 0; i < payload.length; i++) {
                if (payload[i] === 128) continue;
                const x = rect.x + i % rect.width, y = rect.y + Math.floor(i / rect.width);
                const color = part === 'nipple' ? yellow : blue;
                const pixel = (y * width + x) * 4;
                assert.deepEqual(Array.from(data.subarray(pixel, pixel + 4)), color, `${key} at ${x},${y}`);
                changed.add(`${variant}-${part}-${x < 100 ? 'left' : 'right'}`);
            }
        }
        for (const variant of ['formula_2', 'formula_1']) {
            for (const region of ['nipple-left', 'areola-left', `${partialSide}-right`]) {
                assert.ok(changed.has(`${variant}-${region}`), `${variant} adds relief at ${region}`);
            }
        }
    });
}

/** Run an areola_v1 job on an in-memory stencil layer and return its decoded exchange layers plus status. */
async function runAreolaJob(t, { document = RECT, shapes = null, pixels = null, areolas = undefined, requestId = 'v2-job' }) {
    const harness = makeHarness(t, { document: { ...document, hasSelection: false } });
    const stencil = await support.addStencil(harness.fake, { ...(shapes ? { shapes } : {}), ...(pixels ? { pixels } : {}) });
    const taskId = await harness.startTask();
    const captured = captureExchangeFiles(harness.fake, harness.dataFolder);
    const start = await harness.call('ps_skin_texture_start', {
        task_id: taskId,
        request_id: requestId,
        recipe: 'areola_v1',
        rect: { x: 0, y: 0, width: document.width, height: document.height },
        px_per_mm: 4,
        areola_mask: { layer_id: stencil.id },
        ...(areolas ? { fields: { areolas } } : {})
    });
    assert.equal(start.isError, false, start.text);
    const ready = await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
    const applied = await harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: start.json.job_id });
    assert.equal(applied.json.phase, 'applied', applied.text);
    return { ready, captured };
}

/** Assert every Areola Formula 1 layer matches stencil neutrality and return per-layer active pixel counts. */
function checkFormula1Neutrality(captured, expectedRect, isInsideBlue, isInsideYellow, label) {
    const counts = {};
    for (const output of ['nipple', 'tubercles', 'skin']) {
        const key = `areola_formula_1_${output}`;
        const file = captured.get(key);
        assert.ok(file, `${label}: missing ${key}`);
        assert.deepEqual(file.header.rect, expectedRect, `${label}: ${key} rect`);
        const payload = file.payload;
        let active = 0;
        for (let i = 0; i < payload.length; i++) {
            const x = expectedRect.x + i % expectedRect.width;
            const y = expectedRect.y + Math.floor(i / expectedRect.width);
            const blue = isInsideBlue(x, y);
            const yellow = isInsideYellow(x, y);
            if (!blue && !yellow) {
                assert.equal(payload[i], 128, `${label} ${key} non-128 outside stencil at ${x},${y}`);
            }
            if (payload[i] !== 128) active++;
        }
        counts[output] = active;
    }
    return counts;
}

test('Areola Formula 1 side-view request reports outerScale >= 1.6 and differs materially from frontal', { skip: missingAreolaBinaryReason() }, async t => {
    const shapes = [
        { color: support.BLUE, center: [70, 70], radii: [36, 28], angleDeg: 5 },
        { color: support.YELLOW, center: [128, 70], radii: [9, 9] }
    ];
    const baseRecord = {
        areola: { center: [70, 70], radii: [36, 28], angleDeg: 5 },
        nipple: [128, 70],
        nippleRadiusPx: 9
    };
    const sideRecord = {
        ...baseRecord,
        turn: [0.92, 0],
        nippleProtrusionPx: 58,
        nippleAxisDeg: 0
    };

    const frontal = await runAreolaJob(t, { shapes, areolas: [baseRecord], requestId: 'formula1-frontal' });
    const side = await runAreolaJob(t, { shapes, areolas: [sideRecord], requestId: 'formula1-side' });

    const [formula1Side, formula2Side] = side.ready.areolas.variants;
    assert.equal(formula1Side.areola_input, 2);
    assert.deepEqual(formula1Side.areola_mask, formula2Side.areola_mask);
    assert.ok(formula1Side.transition[0].innerScale > 0 && formula1Side.transition[0].outerScale >= 1.6,
        `expected outerScale >= 1.6 for Areola Formula 1, got ${JSON.stringify(formula1Side.transition[0])}`);

    let totalDifferingBytes = 0;
    for (const output of ['nipple', 'tubercles', 'skin']) {
        const key = `areola_formula_1_${output}`;
        const a = frontal.captured.get(key).payload;
        const b = side.captured.get(key).payload;
        assert.equal(a.length, b.length, key);
        let diffs = 0;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diffs++;
        assert.ok(diffs > 0, `${key} should differ between frontal and side-view hints`);
        totalDifferingBytes += diffs;
    }
    assert.ok(totalDifferingBytes > 50, `expected material byte difference from Section 11 hints, got ${totalDifferingBytes}`);
});

test('Areola Formula 1 enforces stencil neutrality on protruding side-view, nipple-only, and areola-only stencils', { skip: missingAreolaBinaryReason() }, async t => {
    // 1. Side-view stencil where the protruding yellow nipple lies outside the blue oval.
    const sideShapes = [
        { color: support.BLUE, center: [70, 70], radii: [36, 28], angleDeg: 5 },
        { color: support.YELLOW, center: [128, 70], radii: [9, 9] }
    ];
    const sideWin = support.paintShapes(sideShapes);
    const sideDecoded = decodePaint(sideWin.data, 4, { x: sideWin.left, y: sideWin.top, width: sideWin.width, height: sideWin.height });
    const sideRun = await runAreolaJob(t, {
        pixels: sideWin,
        areolas: [{
            areola: { center: [70, 70], radii: [36, 28], angleDeg: 5 },
            nipple: [128, 70], nippleRadiusPx: 9,
            turn: [0.92, 0], nippleProtrusionPx: 58, nippleAxisDeg: 0
        }],
        requestId: 'formula1-protruding'
    });
    const weightAt = (decoded, x, y, channel) => decoded.weights[((y - decoded.rect.y) * decoded.rect.width + x - decoded.rect.x) * 2 + channel];
    const sideCounts = checkFormula1Neutrality(
        sideRun.captured,
        sideDecoded.rect,
        (x, y) => weightAt(sideDecoded, x, y, 0) > 0,
        (x, y) => weightAt(sideDecoded, x, y, 1) > 0,
        'protruding-side'
    );
    assert.ok(sideCounts.nipple > 0 && sideCounts.tubercles > 0 && sideCounts.skin > 0,
        `expected relief across all Areola Formula 1 layers, got ${JSON.stringify(sideCounts)}`);

    // Verify active nipple relief is present in the protruding yellow area beyond the oval.
    const sideNipple = sideRun.captured.get('areola_formula_1_nipple').payload;
    let beyondOvalActive = 0;
    for (let i = 0; i < sideNipple.length; i++) {
        const x = sideDecoded.rect.x + i % sideDecoded.rect.width;
        if (x > 110 && sideNipple[i] !== 128) beyondOvalActive++;
    }
    assert.ok(beyondOvalActive > 0, 'expected protruding nipple relief outside the blue oval');

    // 2. Nipple-only stencil (blue = 0, yellow > 0).
    const nippleOnly = await runAreolaJob(t, {
        shapes: [{ color: support.YELLOW, center: [100, 70], radii: [10, 10] }],
        requestId: 'formula1-nipple-only'
    });
    const nippleRect = nippleOnly.ready.areolas.region;
    const nippleCounts = checkFormula1Neutrality(
        nippleOnly.captured,
        nippleRect,
        () => false,
        (x, y) => Math.hypot(x + 0.5 - 100, y + 0.5 - 70) < 10,
        'nipple-only'
    );
    assert.ok(nippleCounts.nipple > 0, 'nipple-only stencil draws active nipple pixels');
    assert.equal(nippleCounts.tubercles, 0, 'nipple-only stencil keeps tubercles neutral');
    assert.equal(nippleCounts.skin, 0, 'nipple-only stencil keeps areola skin neutral');

    // 3. Areola-only stencil (blue > 0, yellow = 0).
    const areolaOnly = await runAreolaJob(t, {
        shapes: [{ color: support.BLUE, center: [95, 70], radii: [34, 26], angleDeg: 10 }],
        requestId: 'formula1-areola-only'
    });
    const areolaRect = areolaOnly.ready.areolas.region;
    const areolaCounts = checkFormula1Neutrality(
        areolaOnly.captured,
        areolaRect,
        (x, y) => {
            const ang = 10 * Math.PI / 180;
            const dx = x + 0.5 - 95, dy = y + 0.5 - 70;
            return Math.hypot((dx * Math.cos(ang) + dy * Math.sin(ang)) / 34, (-dx * Math.sin(ang) + dy * Math.cos(ang)) / 26) < 1;
        },
        () => false,
        'areola-only'
    );
    assert.equal(areolaCounts.nipple, 0, 'areola-only stencil keeps nipple neutral');
    assert.ok(areolaCounts.tubercles > 0 && areolaCounts.skin > 0,
        `areola-only stencil draws active areola pixels, got ${JSON.stringify(areolaCounts)}`);
});

test('Helper computeAreolas matches SkinBench runner byte-for-byte on areola_v2_checks side-view cases', {
    skip: missingAreolaBinaryReason()
        || (!fs.existsSync(RUNNER_FILE) && `SkinBench runner missing: ${RUNNER_FILE}`)
        || (!fs.existsSync(BENCH_BUILD_FILE) && `SkinBench build table missing: ${BENCH_BUILD_FILE}`)
        || (!fs.existsSync(CHECKS_CASES_DIR) && `SkinBench areola_v2_checks cases missing: ${CHECKS_CASES_DIR}`)
}, async () => {
    const { runVariant } = require(RUNNER_FILE);
    for (const caseId of SIDE_VIEW_CHECK_CASES) {
        const caseDir = path.join(CHECKS_CASES_DIR, caseId);
        const payload = JSON.parse(fs.readFileSync(path.join(caseDir, 'case.json'), 'utf8'));
        const maskBytes = new Uint8Array(fs.readFileSync(path.join(caseDir, 'mask.bin')));
        assert.equal(maskBytes.byteLength, payload.width * payload.height * 2, `${caseId}: section 11 mask size`);

        const document = { width: payload.width, height: payload.height };
        const rect = { x: 0, y: 0, width: payload.width, height: payload.height };
        const checked = recipe.checkRequestShape({
            recipe: 'areola_v1',
            rect,
            px_per_mm: payload.pxPerMm,
            areola_mask: { layer_id: 1 },
            fields: { areolas: payload.areolas }
        });
        const painted = {
            rect,
            weights: maskBytes,
            sides: payload.areolas.map(record => ({
                areola: record.areola,
                nipple: { center: record.nipple, radius: record.nippleRadiusPx }
            })),
            ignoredPx: 0,
            ignoredBoxes: []
        };
        const normalized = recipe.normalizeForDocument(checked, document, painted);
        const meta = { jobId: `skt-${caseId.slice(0, 12)}`, taskId: 'task-parity', document: { id: 7, ...document }, recipe_id: 'areola_v1' };
        const computed = await computeAreolas(normalized.areola, meta);

        const expectedMaskSha = createHash('sha256').update(maskBytes).digest('hex');
        assert.equal(computed.stats.areola_formula_1.areolaMask.sha256, expectedMaskSha, `${caseId}: formula1 mask SHA-256`);
        assert.equal(computed.stats.areola_formula_2.areolaMask.sha256, expectedMaskSha, `${caseId}: formula2 mask SHA-256`);
        for (const band of computed.bands.areola_formula_1) {
            assert.ok(band.outerScale >= 1.6, `${caseId}: expected Areola Formula 1 outerScale >= 1.6, got ${band.outerScale}`);
        }

        // Compare Helper exchange-decoded layer payloads byte-for-byte with SkinBench runner.js.
        const benchRequest = {
            width: payload.width,
            height: payload.height,
            document,
            rect,
            pxPerMm: payload.pxPerMm,
            seed: 1,
            lighting: { azimuthDeg: 315, elevationDeg: 45 },
            fields: { areolas: payload.areolas },
            params: { strength: 1, ...FIXED_AREOLA_PARAMS }
        };
        for (const definition of Object.values(AREOLA_DEFINITIONS)) {
            const benchResult = await runVariant(benchVariantDir(definition.variant), benchRequest, null, null, maskBytes);
            assert.equal(benchResult.layers.length, definition.layers.length, `${caseId}: ${definition.variant} layer count`);
            for (const layerDef of definition.layers) {
                const componentKey = `${definition.id}_${layerDef.output}`;
                const decoded = exchange.decode(computed.files[componentKey], {
                    jobId: meta.jobId,
                    taskId: meta.taskId,
                    output: componentKey,
                    documentId: meta.document.id,
                    document,
                    rect
                });
                const reference = benchResult.layers.find(layer => layer.id === layerDef.sourceLayerId);
                assert.ok(reference, `${caseId}: missing reference layer ${layerDef.sourceLayerId}`);
                assert.deepEqual(Buffer.from(decoded.payload), Buffer.from(reference.data), `${caseId}: ${componentKey} byte parity`);
            }
        }
    }
});
