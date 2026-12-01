'use strict';

/**
 * Exercise the stencil route to the real v2 Wasm with synthetic geometry and simulated Photoshop.
 * Since task35 every areola job follows a blue/yellow stencil layer; fields.areolas only adds numbers.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { makeHarness } = require('./skinTextureFakes');
const support = require('./skinTextureAreolasSupport');
const { captureExchangeFiles, missingAreolaBinaryReason, missingAllBinariesReason } = support;
const recipe = require('../skin-texture/recipe-request');
const { decodePaint } = require('../skin-texture/areola-markup');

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

test('section 11 validates pose, canonicalizes frontal defaults and strips pose from Fable v1', () => {
    const check = record => recipe.checkRequestShape({ ...args, ...STENCIL, fields: { areolas: [record] } });
    assert.equal(check(FRONTAL).key, check({ ...FRONTAL, turn: [0, 0], nippleProtrusionPx: null, nippleAxisDeg: 0 }).key);
    assert.throws(() => check({ ...FRONTAL, turn: [0.8, 0.8] }), /length from 0 to 0.99/);
    assert.throws(() => check({ ...FRONTAL, nippleProtrusionPx: 1 }), /required for positive protrusion/);
    assert.throws(() => check({ ...PROFILE, nippleAxisDeg: 3601 }), /nippleAxisDeg/);
    const painted = paintedFrontal();
    const normalized = recipe.normalizeForDocument(check(PROFILE), RECT, painted);
    // task35: the region is the painted stencil, not the oval band.
    assert.deepEqual(normalized.areola.region.rect, painted.rect);
    assert.deepEqual(normalized.areola.requests.areola_fable.fields.areolas, [FRONTAL]);
    assert.deepEqual(normalized.areola.requests.areola_gemini.fields.areolas, [{ ...PROFILE, nippleAxisDeg: 0 }]);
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

test('MCP stencil path keeps Gemini neutral on air and clothing, including the chest cut-out', { skip: missingAllBinariesReason() }, async t => {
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
    const [fable, gemini] = ready.areolas.variants;
    assert.equal(fable.areola_mask, null, 'Fable v1 takes no stencil');
    assert.equal(fable.visible, false);
    assert.equal(gemini.visible, true);
    assert.equal(gemini.areola_input, 2);
    assert.deepEqual(ready.areolas.region, { x: 91, y: 47, width: 53, height: 46 });
    // The agent's turn and stick-out reached the records; the paint gave the rest.
    assert.deepEqual(ready.areolas.records[0].turn, [0.94, 0]);
    assert.equal(ready.areolas.records[0].nippleProtrusionPx, 58);
    assert.deepEqual(ready.areolas.from[0], { oval: 'agent', nipple: 'agent', pose: 'agent' });

    const applied = await harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: start.json.job_id, mask_source: { kind: 'selection' } });
    assert.equal(applied.json.phase, 'applied', applied.text);
    assert.deepEqual(applied.json.apply.structure.subgroups.slice(0, 2).map(group => group.visible), [false, true]);
    const cutout = captured.get('areola_cutout');
    const { rect } = cutout.header;
    const weights = new Uint8Array(rect.width * rect.height * 2);
    const nippleLayer = captured.get('areola_gemini_nipple').payload;
    const otherLayers = ['skin', 'tubercles'].map(layer => captured.get(`areola_gemini_${layer}`).payload);
    let reliefBeyondOval = false;
    for (let i = 0; i < rect.width * rect.height; i++) {
        const x = rect.x + i % rect.width, y = rect.y + Math.floor(i / rect.width);
        const nipple = x >= 125 && x < 144 && y >= 62 && y < 78;
        const blue = !nipple && x >= 91 && x < 126 && y >= 47 && y < 93;
        weights[i * 2] = blue ? 255 : 0;
        weights[i * 2 + 1] = nipple ? 255 : 0;
        assert.equal(cutout.payload[i], blue || nipple ? 0 : 255);
        if (!blue && !nipple) assert.ok([nippleLayer, ...otherLayers].every(layer => layer[i] === 128), `${x},${y}`);
        if (nipple && x >= 127 && nippleLayer[i] !== 128) reliefBeyondOval = true;
    }
    assert.ok(reliefBeyondOval);
    assert.deepEqual(gemini.areola_mask, { width: rect.width, height: rect.height, byteLength: weights.length,
        sha256: createHash('sha256').update(weights).digest('hex') });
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
    assert.equal(ready.areolas.variants[1].areola_mask.sha256, createHash('sha256').update(weights).digest('hex'));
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

        // Missing channels must be neutral even when the author switches to the legacy variant.
        let geminiRelief = false;
        for (const [key, { header, payload }] of captured) {
            assert.deepEqual(header.rect, PART_RECT);
            const visible = (part === 'nipple') === key.endsWith('_nipple');
            for (let i = 0; i < payload.length; i++) {
                const allowed = visible && inPart(PART_RECT.x + i % PART_RECT.width, PART_RECT.y + Math.floor(i / PART_RECT.width));
                if (!allowed) assert.equal(payload[i], 128, `${key} at ${i}`);
                else if (key.includes('gemini') && payload[i] !== 128) geminiRelief = true;
            }
        }
        assert.ok(geminiRelief);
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
            const variant = key.includes('gemini') ? 'gemini' : 'fable';
            for (let i = 0; i < payload.length; i++) {
                if (payload[i] === 128) continue;
                const x = rect.x + i % rect.width, y = rect.y + Math.floor(i / rect.width);
                const color = part === 'nipple' ? yellow : blue;
                const pixel = (y * width + x) * 4;
                assert.deepEqual(Array.from(data.subarray(pixel, pixel + 4)), color, `${key} at ${x},${y}`);
                changed.add(`${variant}-${part}-${x < 100 ? 'left' : 'right'}`);
            }
        }
        for (const variant of ['gemini', 'fable']) {
            for (const region of ['nipple-left', 'areola-left', `${partialSide}-right`]) {
                assert.ok(changed.has(`${variant}-${region}`), `${variant} adds relief at ${region}`);
            }
        }
    });
}
