'use strict';

/**
 * Areolas (task20) end to end through the fake Photoshop with the real private binaries:
 * the structure the apply writes, the cut-out masks, and what happens when something fails.
 * Skipped with a reason in a checkout without the private binaries.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { makeHarness } = require('./skinTextureFakes');
const support = require('./skinTextureAreolasSupport');

const missing = support.missingAllBinariesReason();
if (missing) {
    test('areola end-to-end private binary prerequisite', { skip: missing }, () => {});
    return;
}

const { AREOLA_VARIANTS, twoAreolas, twoAreolaShapes, alphaBounds, to16, fromRelief16 } = support;
// Just large enough to hold the areola region (239..559 x 200..308), to keep the skin formulas cheap.
const RECT = { x: 235, y: 195, width: 330, height: 120 };
// An apply waits for its outcome instead of answering "still writing" when the machine is busy.
const PATIENT = { responseBudgetMs: 120_000 };
const FORMULA_GROUP_NAMES = ['Formula 1', 'Formula 2'];

/**
 * Start a job on a blue/yellow stencil layer (task35), wait until it is ready and return the
 * ready status. The agent's numbers are the two ovals of twoAreolas() as hints; the paint is the
 * same two ovals, soft at the edge, with a yellow nipple on the first.
 *
 * @param {object} [extra] - More ps_skin_texture_start arguments.
 * @param {object} [options]
 * @param {object} [options.stencil] - A stencil layer already in the fake document.
 * @returns {Promise<{ taskId: string, jobId: string, start: object, ready: object, stencil: object }>}
 */
async function computeJob(harness, extra = {}, { stencil = null } = {}) {
    const layer = stencil || await support.addStencil(harness.fake, { shapes: twoAreolaShapes() });
    const taskId = await harness.startTask();
    const start = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: 'areola-job', rect: RECT, px_per_mm: 4, fields: { areolas: twoAreolas() },
        areola_mask: { layer_id: layer.id }, ...extra
    });
    assert.equal(start.isError, false, start.text);
    const ready = await harness.waitForPhase(taskId, start.json.job_id, 'ready');
    return { taskId, jobId: start.json.job_id, start, ready, stencil: layer };
}

function applyArgs(taskId, jobId) {
    return { task_id: taskId, job_id: jobId, mask_source: { kind: 'selection' } };
}

/** Child layers by name of a fake group. */
const namesOf = group => group.layers.map(layer => layer.name);

for (const bits of [8, 16]) {
    test(`default recipe with two areolas on a ${bits}-bit document: groups, layers, bounds, cut-out masks, one history step`, async t => {
        const harness = makeHarness(t, { limits: PATIENT, document: { width: 800, height: 600, bits } });
        const { fake } = harness;
        const exchangeFiles = support.captureExchangeFiles(fake, harness.dataFolder);
        const records = twoAreolas();

        const { taskId, jobId, start, ready, stencil } = await computeJob(harness);
        // The region is the painted part of the stencil (task35), measured here on the layer's pixels.
        const region = alphaBounds(stencil.pixels);

        // Status before the apply: what computed the areolas, where, and where the parameters came from.
        assert.equal(start.json.recipe_id, 'skin_v2');
        assert.equal(ready.areolas.strength, 1);
        assert.deepEqual(ready.areolas.region, region);
        assert.equal(ready.areolas.general_skin_cut_out, true);
        assert.equal(ready.areolas.records.length, 2);
        assert.deepEqual(ready.areolas.records[0].areola, records[0].areola);
        assert.deepEqual(ready.areolas.records[0].nipple, [302, 251]);
        assert.deepEqual(ready.areolas.records[1].nipple, [500, 260], 'a missing nipple is filled in explicitly, with the centre');
        assert.deepEqual(ready.areolas.stencil, { layer_id: stencil.id });
        assert.deepEqual(ready.areolas.from.map(item => item.oval), ['agent', 'agent']);
        assert.deepEqual(ready.areolas.from.map(item => item.nipple), ['agent', 'centre of the oval']);
        assert.deepEqual(ready.areolas.from.map(item => item.pose), ['frontal', 'frontal']);
        assert.equal(ready.areolas.variants.length, 2);
        for (const [i, expected] of AREOLA_VARIANTS.entries()) {
            const variant = ready.areolas.variants[i];
            assert.equal(variant.id, expected.id);
            assert.equal(variant.label, expected.label);
            assert.equal(variant.group, expected.group);
            assert.equal(variant.visible, expected.visible);
            assert.equal(variant.variant, expected.variant);
            assert.equal(variant.variant_version, expected.version);
            assert.deepEqual(variant.layers, expected.layers);
            const disk = support.sha256OfFile(expected.fileName);
            assert.equal(variant.sha256, disk, 'pinned SHA-256 is the one of the file on disk');
            assert.equal(variant.computed_sha256, disk, 'the computation reports the same SHA-256');
            assert.match(variant.sha256, /^[0-9a-f]{64}$/);
            assert.equal(variant.transition.length, 2, 'one reported transition band per areola');
            for (const band of variant.transition) assert.ok(band.innerScale > 0 && band.outerScale > band.innerScale);
        }
        assert.equal(ready.sources.light.kind, 'default', 'light left out is reported as the default');
        assert.equal(ready.sources.geometry, undefined, 'nothing is claimed that the agent did not say');
        assert.deepEqual(ready.outputs.slice(0, 3), ['areola_formula_1_nipple', 'areola_formula_1_tubercles', 'areola_formula_1_skin']);
        assert.equal(ready.outputs[ready.outputs.length - 1], 'areola_cutout');
        assert.equal(fake.doc.layers.length, 2, 'nothing is written before apply: the Background and the stencil');

        const layersBefore = support.snapshotLayerTree(fake.doc.layers).filter(layer => layer.id !== stencil.id);
        const applied = await harness.call('ps_skin_texture_apply', applyArgs(taskId, jobId));
        assert.equal(applied.isError, false, applied.text);
        assert.equal(applied.json.phase, 'applied');
        assert.equal(applied.json.apply.code, 'APPLIED');

        // One undo step.
        assert.equal(fake.state.historySteps.length, 1, JSON.stringify(fake.state.historySteps));
        assert.match(fake.state.historySteps[0], /with areolas/);

        // Structure, in the Layers panel order.
        const root = fake.findLayerByName(`Skin [${jobId}] seed 1`);
        assert.ok(root, 'the outer group is "Skin [marker] seed 1"');
        assert.equal(fake.doc.layers.filter(layer => layer.id === root.id).length, 1);
        // The stencil lies hidden as the first child of the outer group, the groups follow.
        assert.equal(root.layers[0], stencil);
        assert.equal(stencil.visible, false);
        assert.equal(stencil.parent, root);
        const groups = root.layers.slice(1);
        assert.deepEqual(groups.map(group => group.name), [...AREOLA_VARIANTS.map(v => v.group), ...FORMULA_GROUP_NAMES]);
        // Areola Formula 1 starts visible, Areola Formula 2 hidden.
        assert.deepEqual(groups.map(group => group.visible), [true, false, true, false]);
        // Only the skin Formula 2 group starts at 75%; both areola groups and Formula 1 stay at 100%.
        assert.deepEqual(groups.map(group => group.opacity), [100, 100, 100, 75]);
        assert.ok(groups.every(group => group.kind === 'group'));
        assert.equal(root.layerSectionExpanded, true, 'outer Skin group stays expanded');
        assert.ok(groups.every(group => group.layerSectionExpanded === false), 'all areola and skin formula folders start collapsed');
        for (const variant of AREOLA_VARIANTS) {
            const group = fake.findLayerByName(variant.group);
            assert.deepEqual(namesOf(group), variant.layers, `${variant.group} layers`);
            for (const layer of group.layers) {
                assert.equal(layer.blendMode, 'linearLight');
                assert.equal(layer.opacity, 50);
                assert.equal(layer.fillOpacity, 100);
                assert.deepEqual(layer.bounds, { left: region.x, top: region.y, right: region.x + region.width, bottom: region.y + region.height },
                    `${variant.group} / ${layer.name} covers the areola region only`);
                assert.equal(layer.mask, null, 'no mask on an areola layer');
            }
            assert.equal(group.mask, null, 'no mask on an areola group');
        }
        for (const groupName of FORMULA_GROUP_NAMES) {
            const group = root.layers.find(item => item.name === groupName);
            assert.ok(group.layers.length >= 1);
            for (const layer of group.layers) {
                assert.deepEqual(layer.bounds, { left: RECT.x, top: RECT.y, right: RECT.x + RECT.width, bottom: RECT.y + RECT.height },
                    `${groupName} / ${layer.name} covers the job rect`);
                assert.equal(layer.mask, null, 'no mask on a skin layer');
            }
        }

        // The common mask is on the outer group; the cut-out is on exactly the two formula groups.
        assert.ok(root.mask, 'Skin keeps the common mask from mask_source');
        const withMask = support.flattenLayers(fake.doc.layers).filter(layer => layer.mask && layer.id !== root.id);
        assert.deepEqual(withMask.map(layer => layer.name).sort(), [...FORMULA_GROUP_NAMES].sort());

        // The cut-out bytes in the document are the ones Helper computed (the exchange payload).
        const cutout = exchangeFiles.get('areola_cutout');
        assert.ok(cutout, 'the cut-out travelled in an exchange file');
        assert.deepEqual(cutout.header.rect, region);
        assert.equal(cutout.payload.length, region.width * region.height);
        assert.ok(cutout.payload.some(v => v === 0) && cutout.payload.some(v => v === 255) && cutout.payload.some(v => v > 0 && v < 255),
            'the cut-out has removed, kept and soft values');
        for (const groupName of FORMULA_GROUP_NAMES) {
            const mask = root.layers.find(item => item.name === groupName).mask;
            assert.deepEqual(mask.bounds, { left: region.x, top: region.y, right: region.x + region.width, bottom: region.y + region.height });
            assert.equal(mask.outside, 255, 'white outside the region');
            assert.equal(mask.data.length, cutout.payload.length);
            for (let i = 0; i < mask.data.length; i++) {
                const wanted = bits === 16 ? to16(cutout.payload[i]) : cutout.payload[i];
                if (mask.data[i] !== wanted) assert.fail(`${groupName} mask byte ${i}: ${mask.data[i]} instead of ${wanted}`);
            }
        }

        // The areola layers carry the computed variants (gray of the exchange payload).
        for (const variant of AREOLA_VARIANTS) {
            const group = fake.findLayerByName(variant.group);
            for (const [i, layer] of group.layers.entries()) {
                const exchange = exchangeFiles.get(variant.outputs[i]);
                assert.ok(exchange, variant.outputs[i]);
                // The red channel of the written RGBA samples (fake.grayOf would truncate 16-bit values).
                const pixels = layer.pixels;
                assert.equal(pixels.data.length, exchange.payload.length * 4);
                assert.equal(pixels.componentSize, bits);
                for (let k = 0; k < exchange.payload.length; k++) {
                    const got = bits === 16 ? fromRelief16(pixels.data[k * 4]) : pixels.data[k * 4];
                    if (got !== exchange.payload[k]) assert.fail(`${variant.outputs[i]} byte ${k}: ${got} instead of ${exchange.payload[k]}`);
                }
                assert.ok(exchange.payload.some(v => v !== 128), `${variant.outputs[i]} draws something`);
            }
        }

        // What the apply reports.
        const structure = applied.json.apply.structure;
        assert.deepEqual(structure.stencil, { id: stencil.id, name: stencil.name, inGroup: root.id, visible: false });
        assert.equal(structure.subgroups.length, 4);
        assert.equal(structure.cutout.groups.length, 2);
        assert.equal(applied.json.apply.layers.length, 10);
        assert.match(applied.json.next_step, /"Areola Formula 1" \(visible\), "Areola Formula 2" \(hidden\)/);

        // The old scene is untouched: the Background is where it was, and nothing else was added at root
        // (the stencil left the root for the new group).
        const after = support.snapshotLayerTree(fake.doc.layers).filter(layer => layer.id !== root.id);
        assert.deepEqual(after, layersBefore);

        // A repeated apply writes nothing again.
        const again = await harness.call('ps_skin_texture_apply', applyArgs(taskId, jobId));
        assert.equal(again.json.phase, 'applied');
        assert.equal(fake.state.historySteps.length, 1);
        assert.equal(fake.doc.layers.length, 2);
    });
}

test('areola_v1: an "Areolas" root with the two areola groups only, no formula groups, no cut-out', async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: { width: 800, height: 600 } });
    const { fake } = harness;
    const exchangeFiles = support.captureExchangeFiles(fake, harness.dataFolder);
    const sources = { geometry: { kind: 'measured', note: 'by Helper' }, scale: { kind: 'estimated' } };
    const { taskId, jobId, start, ready, stencil } = await computeJob(harness, {
        recipe: 'areola_v1', params: { areolaStrength: 3 }, sources
    });
    assert.equal(start.json.recipe_id, 'areola_v1');
    assert.equal(ready.areolas.strength, 3);
    assert.equal(ready.areolas.general_skin_cut_out, false);
    assert.equal(ready.outputs.length, 6);
    assert.ok(!ready.formulas, 'no skin formula is computed or listed');
    assert.deepEqual(ready.sources, { ...sources, light: { kind: 'default', note: 'Helper default: azimuth 315, elevation 45' } });
    assert.equal(ready.sources.light.kind, 'default');
    assert.deepEqual(ready.areolas.variants.map(v => v.sha256), AREOLA_VARIANTS.map(v => support.sha256OfFile(v.fileName)));

    const applied = await harness.call('ps_skin_texture_apply', applyArgs(taskId, jobId));
    assert.equal(applied.isError, false, applied.text);
    assert.equal(applied.json.phase, 'applied');
    const root = fake.findLayerByName(`Areolas [${jobId}] seed 1`);
    assert.ok(root, 'the outer group is "Areolas [marker] seed 1"');
    assert.equal(fake.findLayerByName(`Skin [${jobId}] seed 1`), null);
    assert.equal(root.layers[0], stencil, 'the stencil lies first in the Areolas group');
    assert.equal(stencil.visible, false);
    const groups = root.layers.slice(1);
    assert.deepEqual(groups.map(group => group.name), AREOLA_VARIANTS.map(v => v.group));
    assert.deepEqual(groups.map(group => group.visible), [true, false]);
    assert.equal(root.layerSectionExpanded, true, 'outer Areolas group stays expanded');
    assert.ok(groups.every(group => group.layerSectionExpanded === false), 'all areola folders start collapsed');
    for (const name of FORMULA_GROUP_NAMES) assert.equal(fake.findLayerByName(name), null, `${name} must not exist`);
    assert.deepEqual(applied.json.apply.structure.stencil, { id: stencil.id, name: stencil.name, inGroup: root.id, visible: false });
    const region = alphaBounds(stencil.pixels);
    for (const variant of AREOLA_VARIANTS) {
        const group = fake.findLayerByName(variant.group);
        assert.deepEqual(namesOf(group), variant.layers);
        for (const layer of group.layers) {
            assert.deepEqual(layer.bounds, { left: region.x, top: region.y, right: region.x + region.width, bottom: region.y + region.height });
        }
    }
    // Only the common mask on the outer group; no cut-out anywhere.
    const masked = support.flattenLayers(fake.doc.layers).filter(layer => layer.mask).map(layer => layer.name);
    assert.deepEqual(masked, [root.name]);
    assert.equal(exchangeFiles.has('areola_cutout'), false);
    assert.equal(exchangeFiles.size, 6);
    assert.equal(fake.state.historySteps.length, 1);
    assert.ok(!applied.json.apply.structure.cutout, 'no cut-out is reported');
});

test('areolas partly outside the document are computed and written inside the document', async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: { width: 300, height: 300 } });
    // The stencil layer reaches past the left canvas edge; Photoshop keeps such pixels on the layer.
    const full = support.paintShapes([
        { color: support.BLUE, center: [8, 150], radii: [30, 22], fade: 4 },
        { color: support.YELLOW, center: [14, 150], radii: [7, 7] }
    ]);
    assert.ok(full.left < 0);
    const stencil = await support.addStencil(harness.fake, { pixels: full });
    const taskId = await harness.startTask();
    const start = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: 'edge', recipe: 'areola_v1', px_per_mm: 4,
        rect: { x: 0, y: 0, width: 300, height: 300 }, areola_mask: { layer_id: stencil.id },
        fields: { areolas: [{ areola: { center: [8, 150], radii: [30, 22], angleDeg: 0 }, nipple: [14, 150], nippleRadiusPx: 7 }] }
    });
    assert.equal(start.isError, false, start.text);
    const ready = await harness.waitForPhase(taskId, start.json.job_id, 'ready');
    // Only the paint on the canvas is read: the region is cut by the left document edge.
    const visibleOnly = { left: 0, top: full.top, width: full.width + full.left, height: full.height, data: new Uint8Array((full.width + full.left) * full.height * 4) };
    for (let y = 0; y < full.height; y++) {
        for (let x = 0; x < visibleOnly.width; x++) {
            const from = (y * full.width + x - full.left) * 4, to = (y * visibleOnly.width + x) * 4;
            visibleOnly.data.set(full.data.subarray(from, from + 4), to);
        }
    }
    assert.deepEqual(ready.areolas.region, alphaBounds(visibleOnly));
    assert.equal(ready.areolas.region.x, 0);
    const applied = await harness.call('ps_skin_texture_apply', applyArgs(taskId, start.json.job_id));
    assert.equal(applied.isError, false, applied.text);
    for (const layer of applied.json.apply.layers) {
        assert.ok(layer.bounds.left >= 0 && layer.bounds.right <= 300);
        assert.equal(layer.bounds.left, 0);
    }
});

test('an areola cut by the rect, or outside the document, is refused at start with a code and nothing is computed', async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: { width: 800, height: 600 } });
    const stencil = await support.addStencil(harness.fake, { shapes: twoAreolaShapes() });
    const taskId = await harness.startTask();
    const cut = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: 'cut', px_per_mm: 4, rect: { x: 280, y: 200, width: 100, height: 100 },
        areola_mask: { layer_id: stencil.id }, fields: { areolas: twoAreolas().slice(0, 1) }
    });
    assert.equal(cut.isError, true);
    assert.equal(cut.json.error.code, 'AREOLA_OUTSIDE_RECT');
    assert.match(cut.json.error.message, /A rect that contains it: \{/);
    // Paint that lies only outside the canvas is no stencil at all.
    const away = await support.addStencil(harness.fake, { name: 'far away', shapes: [
        { color: support.BLUE, center: [5000, 5000], radii: [30, 20] }
    ] });
    const gone = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: 'gone', px_per_mm: 4, rect: RECT, areola_mask: { layer_id: away.id }
    });
    assert.equal(gone.isError, true);
    assert.equal(gone.json.error.code, 'AREOLA_STENCIL_EMPTY');
    assert.equal(harness.fake.doc.layers.length, 3, 'Background and the two stencil layers');
    assert.equal(harness.fake.state.historySteps.length, 0);
});

// ---- Failure behaviour --------------------------------------------------------------------

/**
 * Replace fs.readFileSync for the private areola binary of one variant for the rest of a test.
 * The patch lives in the main thread only (workers are not affected) and is always undone; the
 * file on disk is never touched.
 */
function patchBinary(t, fileName, replacement) {
    const original = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => {
        if (require('node:path').basename(String(file)) === fileName) return replacement();
        return original.call(fs, file, ...rest);
    };
    t.after(() => { fs.readFileSync = original; });
    return () => { fs.readFileSync = original; };
}

test('a missing areola binary refuses only the request with areolas, naming variant and file; a plain request still works', async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: { width: 800, height: 600 } });
    const { fake } = harness;
    const restore = patchBinary(t, 'areola_formula_2.wasm', () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
    const stencil = await support.addStencil(fake, { shapes: twoAreolaShapes() });
    const taskId = await harness.startTask();
    const scriptsBefore = fake.state.scripts.length;

    const refused = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: 'with-areolas', rect: RECT, px_per_mm: 4, fields: { areolas: twoAreolas() },
        areola_mask: { layer_id: stencil.id }
    });
    assert.equal(refused.isError, true, refused.text);
    assert.equal(refused.json.error.code, 'AREOLA_CORE_UNAVAILABLE');
    assert.match(refused.json.error.message, /Areola Formula 2/);
    assert.ok(refused.json.error.message.includes('areola_formula_2.wasm'), refused.json.error.message);
    assert.match(refused.json.error.message, /Nothing was computed/);
    assert.equal(fake.state.scripts.length, scriptsBefore, 'no script was sent to Photoshop');
    assert.equal(harness.ownFiles().length, 0, 'no exchange file');
    // The same refusal for the areolas-only recipe.
    const only = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: 'only-areolas', recipe: 'areola_v1', rect: RECT, px_per_mm: 4, fields: { areolas: twoAreolas() },
        areola_mask: { layer_id: stencil.id }
    });
    assert.equal(only.json.error.code, 'AREOLA_CORE_UNAVAILABLE');
    assert.equal(fake.state.scripts.length, scriptsBefore);

    // The skin recipe without areolas still works with the same harness while the binary is gone.
    const plain = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: 'plain', rect: { x: 20, y: 20, width: 60, height: 50 }, px_per_mm: 4
    });
    assert.equal(plain.isError, false, plain.text);
    const ready = await harness.waitForPhase(taskId, plain.json.job_id, 'ready');
    assert.equal(ready.areolas, undefined, 'a plain job says nothing about areolas');
    const applied = await harness.call('ps_skin_texture_apply', applyArgs(taskId, plain.json.job_id));
    assert.equal(applied.isError, false, applied.text);
    assert.equal(applied.json.phase, 'applied');
    assert.deepEqual(namesOf(fake.findLayerByName(`Skin [${plain.json.job_id}] seed 1`)), FORMULA_GROUP_NAMES);
    restore();
});

test('a different areola binary is refused by its SHA-256, and no other variant takes its place', async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: { width: 800, height: 600 } });
    const { fake } = harness;
    patchBinary(t, 'areola_formula_1.wasm', () => Buffer.from('an altered private build'));
    const stencil = await support.addStencil(fake, { shapes: twoAreolaShapes() });
    const taskId = await harness.startTask();
    const refused = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: 'altered', rect: RECT, px_per_mm: 4, fields: { areolas: twoAreolas() },
        areola_mask: { layer_id: stencil.id }
    });
    assert.equal(refused.isError, true, refused.text);
    assert.equal(refused.json.error.code, 'AREOLA_CORE_UNAVAILABLE');
    assert.match(refused.json.error.message, /Areola Formula 1/);
    assert.match(refused.json.error.message, /areola_formula_1\.wasm/);
    assert.match(refused.json.error.message, /SHA-256/i);
    assert.match(refused.json.error.message, /ebbf404fb63cc1154cbf92db0e7fc767582e1a47d58bcafc0b4861c21c7d999b/, 'the pinned hash is named');
    assert.equal(fake.state.scripts.length, 0);
    assert.equal(fake.doc.layers.length, 2, 'the Background and the stencil, nothing else');
});

for (const historyAvailable of [false, true]) {
    test(`a failing cut-out mask write rolls the whole apply back (${historyAvailable ? 'Photoshop history' : 'delete created layers'})`, async t => {
        const harness = makeHarness(t, {
            limits: PATIENT,
            document: {
                width: 800, height: 600, historyAvailable, activeLayerName: 'Base 2',
                layerTree: [
                    { name: 'Group 29 - Protected', kind: 'group', visible: false, opacity: 73, blendMode: 'passThrough', children: [
                        { name: 'Base 2', kind: 'pixel', visible: false, opacity: 81 },
                        { name: 'Protected Paint', kind: 'pixel', visible: true, opacity: 64 }
                    ] },
                    { name: 'Background', kind: 'pixel', visible: true, opacity: 100 }
                ]
            }
        });
        const { fake } = harness;
        // The person's stencil is part of the scene the rollback must give back untouched.
        const stencil = await support.addStencil(fake, { shapes: twoAreolaShapes() });
        const originals = support.flattenLayers(fake.doc.layers);
        const sceneBefore = support.snapshotLayerTree(fake.doc.layers);
        const { taskId, jobId } = await computeJob(harness, {}, { stencil });

        // The common mask is call 1 and the cut-outs are calls 2 and 3: fail the second cut-out.
        fake.state.failPutLayerMaskOnLayerName = 'Formula 2';
        const failed = await harness.call('ps_skin_texture_apply', applyArgs(taskId, jobId));
        fake.state.failPutLayerMaskOnLayerName = null;
        assert.equal(failed.isError, true, failed.text);
        assert.notEqual(failed.json.phase, 'applied');
        assert.equal(failed.json.phase, 'failed');
        assert.notEqual(failed.json.apply && failed.json.apply.state, 'applied');
        assert.match(JSON.stringify(failed.json), /simulated failure on Formula 2/);

        // No new layer remains, and every old layer is the same object with the same properties.
        const now = support.flattenLayers(fake.doc.layers);
        assert.equal(now.length, originals.length, `layers left: ${now.map(l => l.name).join(', ')}`);
        for (const layer of originals) assert.ok(now.includes(layer), `${layer.name} must still be the same object`);
        assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), sceneBefore);
        assert.equal(stencil.visible, true, 'the stencil is as visible as before');
        assert.equal(stencil.parent, null, 'and still at the root');
        assert.equal(fake.findLayerByName(`Skin [${jobId}] seed 1`), null);
        for (const variant of AREOLA_VARIANTS) assert.equal(fake.findLayerByName(variant.group), null);
        for (const name of FORMULA_GROUP_NAMES) assert.equal(fake.findLayerByName(name), null);

        // The job is not reported as applied and does not claim a write.
        const status = await harness.call('ps_skin_texture_status', { task_id: taskId, job_id: jobId });
        assert.notEqual(status.json.phase, 'applied');
        assert.ok(!(status.json.apply && status.json.apply.layers), 'no layer ids are reported');
    });
}
