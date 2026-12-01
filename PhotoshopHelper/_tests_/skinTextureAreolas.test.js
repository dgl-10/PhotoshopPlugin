'use strict';

/**
 * Areolas (task20, task35), the parts that need no private binary: request validation, the variant
 * band checks, and the installed build's refusal of the areola stencil tool. The Photoshop write is
 * in skinTextureAreolasApply.test.js and the stencil itself in skinTextureAreolaStencil.test.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const adapter = require('../skin-texture/core-adapter');
const geometry = require('../skin-texture/areola-geometry');
const { createAgentService, resolveAgentPaths } = require('../agent');
const { createFakePhotoshop } = require('./skinTextureFakes');
const { IN_DEVELOPMENT_CODE, CORE_UNAVAILABLE_CODE } = require('../skin-texture/availability');
const support = require('./skinTextureAreolasSupport');

const BASE = Object.freeze({ rect: { x: 0, y: 0, width: 100, height: 100 }, px_per_mm: 5 });
const GOOD = Object.freeze({ areola: { center: [50, 50], radii: [10, 8], angleDeg: 5 } });
// task35: every areola job names the blue/yellow stencil layer; fields.areolas are only hints.
const STENCIL = Object.freeze({ areola_mask: Object.freeze({ layer_id: 9 }) });
const FACE = Object.freeze({ eyes: [[10, 10], [30, 10]], noseTip: [20, 20], mouth: [[15, 30], [25, 30]], chin: [20, 40] });

/** Assert that a request is refused with a code; returns the error for further checks. */
function refused(extra, code) {
    let error = null;
    try {
        adapter.checkRequestShape({ ...BASE, ...extra });
    } catch (e) {
        error = e;
    }
    assert.ok(error, `expected a refusal with ${code} for ${JSON.stringify(extra)}`);
    assert.equal(error.code, code, error.message);
    return error;
}

// ---- 1. Request validation ----------------------------------------------------------------

test('areola hints: invalid ones are refused with INVALID_FIELDS naming the member', () => {
    const record = overrides => ({ areola: { ...GOOD.areola, ...(overrides.areola || {}) }, ...overrides.rest });
    const cases = [
        ['three areolas', { fields: { areolas: [GOOD, GOOD, GOOD] } }, /1 to 2/],
        ['no areolas', { fields: { areolas: [] } }, /1 to 2/],
        ['areolas not an array', { fields: { areolas: GOOD } }, /1 to 2/],
        ['radius below 1 (x)', { fields: { areolas: [record({ areola: { radii: [0.5, 5] } })] } }, /radii/],
        ['radius below 1 (y)', { fields: { areolas: [record({ areola: { radii: [5, 0.99] } })] } }, /radii/],
        ['radius not a number', { fields: { areolas: [record({ areola: { radii: ['5', 5] } })] } }, /radii/],
        ['NaN centre', { fields: { areolas: [record({ areola: { center: [NaN, 2] } })] } }, /center/],
        ['Infinity centre', { fields: { areolas: [record({ areola: { center: [1, Infinity] } })] } }, /center/],
        ['NaN radius', { fields: { areolas: [record({ areola: { radii: [NaN, 5] } })] } }, /radii/],
        ['NaN angle', { fields: { areolas: [record({ areola: { angleDeg: NaN } })] } }, /angleDeg/],
        ['unknown member of the record', { fields: { areolas: [{ ...GOOD, extra: 1 }] } }, /unknown fields: extra/],
        ['unknown member of the outline', { fields: { areolas: [{ areola: { ...GOOD.areola, tilt: 3 } }] } }, /unknown fields: tilt/],
        ['non-finite nipple', { fields: { areolas: [{ ...GOOD, nipple: [1, NaN] }] } }, /nipple/],
        ['nipple radius too small', { fields: { areolas: [{ ...GOOD, nippleRadiusPx: 0.1 }] } }, /nippleRadiusPx/],
        ['hint that is not an object', { fields: { areolas: [5] } }, /must be an object/],
        ['unknown member of fields', { fields: { areolas: [GOOD], tattoo: 1 } }, /unknown fields: tattoo/]
    ];
    for (const [label, extra, pattern] of cases) {
        const error = refused({ ...STENCIL, ...extra }, 'INVALID_FIELDS');
        assert.match(error.message, pattern, label);
    }
});

test('areola hints: every member is optional, a record may hold any subset of the numbers', () => {
    const accepted = hint => adapter.checkRequestShape({ ...BASE, ...STENCIL, fields: { areolas: [hint] } }).fields.areolas[0];
    assert.deepEqual(accepted({ nipple: [1, 2] }), { nipple: [1, 2] });
    assert.deepEqual(accepted({ nipple: [1, 2], nippleRadiusPx: 3 }), { nipple: [1, 2], nippleRadiusPx: 3 });
    assert.deepEqual(accepted({ nippleRadiusPx: 3 }), { nippleRadiusPx: 3 });
    assert.deepEqual(accepted({ turn: [0.5, 0], nippleProtrusionPx: 4 }), { turn: [0.5, 0], nippleProtrusionPx: 4, nippleAxisDeg: 0 }, 'the axis defaults to the turn direction');
    assert.deepEqual(accepted({}), {}, 'an empty hint is allowed: the paint supplies everything');
    // Members come out in one fixed order, whatever order the agent used.
    assert.deepEqual(Object.keys(accepted({ nippleRadiusPx: 3, nipple: [1, 2], areola: GOOD.areola })), ['areola', 'nipple', 'nippleRadiusPx']);
    // A given oval is still checked the way section 10 says.
    assert.throws(() => accepted({ nipple: [1, 2], nippleRadiusPx: 1e9 }), error => error.code === 'INVALID_FIELDS');
});

test('areola request: strength, recipe and sources are validated', () => {
    // The strength belongs to jobs with areolas, which now means jobs with a stencil.
    refused({ params: { areolaStrength: 2 } }, 'INVALID_PARAMS');
    refused({ params: { areolaStrength: 2 }, fields: { face: FACE } }, 'INVALID_PARAMS');
    for (const bad of [-1, 21, NaN, '1', null]) {
        refused({ ...STENCIL, fields: { areolas: [GOOD] }, params: { areolaStrength: bad } }, 'INVALID_PARAMS');
    }
    refused({ ...STENCIL, params: { areolaStrength: 21 } }, 'INVALID_PARAMS');
    refused({ recipe: 'areola_v1' }, 'AREOLA_STENCIL_REQUIRED');
    refused({ recipe: 'areola_v1', fields: { face: FACE } }, 'AREOLA_STENCIL_REQUIRED');
    refused({ recipe: 'areola_v1', fields: { areolas: [GOOD] } }, 'AREOLA_STENCIL_REQUIRED');
    const withFace = refused({ recipe: 'areola_v1', ...STENCIL, fields: { face: FACE, areolas: [GOOD] } }, 'INVALID_FIELDS');
    assert.match(withFace.message, /fields\.face/);
    refused({ ...STENCIL, fields: { areolas: [GOOD] }, sources: { geometry: { kind: 'guess' } } }, 'INVALID_SOURCES');
    refused({ ...STENCIL, fields: { areolas: [GOOD] }, sources: { geometry: { kind: 'given', note: 'x'.repeat(301) } } }, 'INVALID_SOURCES');
    refused({ ...STENCIL, fields: { areolas: [GOOD] }, sources: { geometry: { kind: 'given', extra: 1 } } }, 'INVALID_SOURCES');
    refused({ ...STENCIL, fields: { areolas: [GOOD] }, sources: { colour: { kind: 'given' } } }, 'INVALID_SOURCES');
    refused({ ...STENCIL, fields: { areolas: [GOOD] }, sources: [] }, 'INVALID_SOURCES');
    refused({ ...STENCIL, fields: { areolas: [GOOD] }, sources: 'measured' }, 'INVALID_SOURCES');
});

test('areola request: accepted values are canonical and carry the areola groups before the skin groups', () => {
    const request = adapter.checkRequestShape({ ...BASE, ...STENCIL, fields: { areolas: [{ areola: { center: [50, 50], radii: [10, 8] } }] } });
    assert.equal(request.areolaStrength, 1, 'the default strength is the variants own');
    // task35: the request keeps only the numbers the agent gave (angleDeg is canonical); the
    // rest is filled in from the paint when the stencil has been read.
    assert.deepEqual(request.fields.areolas, [{ areola: { center: [50, 50], radii: [10, 8], angleDeg: 0 } }]);
    assert.deepEqual(request.areolaMask, { layer_id: 9 });
    assert.deepEqual(request.outputs, [
        'areola_fable_nipple', 'areola_fable_tubercles', 'areola_fable_skin',
        'areola_gemini_nipple', 'areola_gemini_tubercles', 'areola_gemini_skin',
        'formula_1_pores', 'formula_1_unevenness', 'formula_2_pores', 'formula_2_furrows',
        'areola_cutout'
    ]);
    const only = adapter.checkRequestShape({ ...BASE, ...STENCIL, recipe: 'areola_v1', fields: { areolas: [GOOD] }, params: { areolaStrength: 20 } });
    assert.equal(only.areolaStrength, 20);
    assert.equal(only.outputs.length, 6, 'areolas only: no skin components and no cut-out');
    assert.ok(only.outputs.every(key => key.startsWith('areola_') && key !== 'areola_cutout'));
    // The key is independent of the order of members in the agent's JSON.
    const reordered = { areola: { angleDeg: 5, radii: [10, 8], center: [50, 50] } };
    const a = adapter.checkRequestShape({ ...BASE, ...STENCIL, fields: { areolas: [GOOD] } });
    const b = adapter.checkRequestShape({ ...BASE, ...STENCIL, fields: { areolas: [reordered] } });
    assert.equal(a.key, b.key);
    // Different strength, a different request.
    const c = adapter.checkRequestShape({ ...BASE, ...STENCIL, fields: { areolas: [GOOD] }, params: { areolaStrength: 2 } });
    assert.notEqual(a.key, c.key);
    // Another stencil layer, other hints, or no hints at all: each is a different request.
    const other = adapter.checkRequestShape({ ...BASE, areola_mask: { layer_id: 10 }, fields: { areolas: [GOOD] } });
    assert.notEqual(a.key, other.key);
    const bare = adapter.checkRequestShape({ ...BASE, ...STENCIL });
    assert.notEqual(a.key, bare.key);
    assert.equal(bare.layout.areolas, true, 'a stencil alone is a job with areolas');
    assert.equal(bare.layout.cutout, true);
    assert.equal(bare.fields, null);
    assert.equal(adapter.checkRequestShape({ ...BASE, ...STENCIL }).key, bare.key);
});

test('a request without areolas yields exactly the old key, outputs and parameters', () => {
    const plain = adapter.checkRequestShape({ ...BASE, params: { seed: 7, azimuthDeg: 200, elevationDeg: 30 } });
    // Transcribed by hand from the task15 contract, not produced by the code under test.
    assert.equal(plain.key, '{"recipe":"skin_v2","rect":{"x":0,"y":0,"width":100,"height":100},"pxPerMm":5,'
        + '"params":{"seed":7,"azimuthDeg":200,"elevationDeg":30},"fields":null}');
    assert.deepEqual(plain.outputs, ['formula_1_pores', 'formula_1_unevenness', 'formula_2_pores', 'formula_2_furrows']);
    assert.deepEqual(plain.params, { seed: 7, azimuthDeg: 200, elevationDeg: 30 });
    assert.equal(plain.fields, null);
    assert.equal(plain.recipe, 'skin_v2');
    assert.equal('areolaStrength' in plain, false, 'no areolaStrength member');
    assert.equal(plain.layout.areolas, false);
    assert.equal(plain.layout.cutout, false);
    assert.equal(plain.layout.components.length, 4);
    assert.doesNotMatch(plain.key, /areola|sources/i);

    const withFace = adapter.checkRequestShape({ ...BASE, fields: { face: FACE } });
    assert.equal(withFace.key, '{"recipe":"skin_v2","rect":{"x":0,"y":0,"width":100,"height":100},"pxPerMm":5,'
        + '"params":{"seed":1,"azimuthDeg":315,"elevationDeg":45},'
        + '"fields":{"face":{"eyes":[[10,10],[30,10]],"noseTip":[20,20],"mouth":[[15,30],[25,30]],"chin":[20,40]}}}');
    assert.deepEqual(Object.keys(withFace.fields), ['face']);
    assert.equal(withFace.outputs.length, 4);

    // Naming the origin of a parameter is the only thing that adds a member to the key.
    const named = adapter.checkRequestShape({ ...BASE, sources: { scale: { kind: 'given' } } });
    assert.match(named.key, /"sources"/);
    assert.equal(named.outputs.length, 4);

    // A face together with areolas keeps the face members exactly as without areolas.
    const both = adapter.checkRequestShape({ ...BASE, ...STENCIL, fields: { face: FACE, areolas: [GOOD] } });
    assert.deepEqual(both.fields.face, withFace.fields.face);
    assert.equal(both.recipe, 'skin_v2');
});

// ---- 2. Variant bands --------------------------------------------------------------------------

test('checkTransitions refuses bands Helper does not accept, and findNeutralViolation finds a stray byte', () => {
    assert.throws(() => geometry.checkTransitions(null, 1, 'v'), /one transition per areola/);
    assert.throws(() => geometry.checkTransitions([{ innerScale: 1, outerScale: 0.9 }], 1, 'v'), /invalid transition band/);
    assert.throws(() => geometry.checkTransitions([{ innerScale: 0.9, outerScale: 1.46 }], 1, 'v'), /above the 1.5 Helper accepts/);
    const bands = geometry.checkTransitions([{ innerScale: 0.9, outerScale: 1.1 }], 1, 'v');
    const record = geometry.normalizeAreolas([{ areola: { center: [30.5, 30.5], radii: [10, 10] } }]).areolas;
    const rect = { x: 0, y: 0, width: 61, height: 61 };
    const gray = new Uint8Array(61 * 61).fill(128);
    assert.equal(geometry.findNeutralViolation(gray, rect, record, bands), null);
    gray[0] = 129;
    assert.match(geometry.findNeutralViolation(gray, rect, record, bands), /byte 129 at document pixel 0,0/);
    gray[0] = 128;
    gray[30 * 61 + 30] = 200;
    assert.equal(geometry.findNeutralViolation(gray, rect, record, bands), null, 'inside the band a value other than 128 is fine');
});

// ---- 6. Installed build -------------------------------------------------------------------

const STENCIL_TOOL = 'ps_skin_texture_areola_stencil';

function makeService(context, skinTexture, logger = { info() {}, warn() {}, error() {} }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-areola-indev-'));
    const dataFolder = path.join(root, 'PluginData');
    fs.mkdirSync(dataFolder);
    const fake = createFakePhotoshop({ dataFolder });
    const service = createAgentService({
        getBridge: () => fake.bridge,
        paths: resolveAgentPaths({ resourcesPath: root, userDataPath: root, downloadedKnowledgeBasePath: null }),
        isJournalEnabled: () => false,
        logger,
        skinTexture
    });
    context.after(async () => {
        await service.dispose();
        fs.rmSync(root, { recursive: true, force: true });
    });
    async function call(name, args) {
        const result = await service.tools.call(name, args);
        const text = result.content[0].text;
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        return { result, text, json, isError: Boolean(result.isError) };
    }
    return { service, fake, call };
}

test('installed build: ps_skin_texture_areola_stencil is published like in a development run and refuses with "in development"', async context => {
    const installed = makeService(context, { inDevelopment: true });
    const development = makeService(context, {});
    const published = installed.service.tools.list().find(tool => tool.name === STENCIL_TOOL);
    assert.ok(published, `${STENCIL_TOOL} is published in the installed build`);
    assert.deepEqual(published, development.service.tools.list().find(tool => tool.name === STENCIL_TOOL));

    const started = await installed.call('ps_start_task', { intent: 'areola stencil' });
    const taskId = started.text.match(/(task-[a-f0-9]+)/)[1];
    const scriptsBefore = installed.fake.state.scripts.length;
    const layersBefore = installed.fake.doc.layers.length;
    for (const args of [
        { task_id: taskId },
        { task_id: taskId, layer_id: 3 },
        { task_id: taskId, shapes: [{ part: 'areola', ellipse: { center: [100, 100], radii: [30, 20] } }] }
    ]) {
        const answer = await installed.call(STENCIL_TOOL, args);
        assert.equal(answer.isError, true, answer.text);
        assert.equal(answer.json.error.code, IN_DEVELOPMENT_CODE);
        assert.match(answer.json.error.message, /still in development/);
        assert.match(answer.json.error.message, /Do not call the ps_skin_texture_ tools again/);
    }
    assert.equal(installed.fake.state.scripts.length, scriptsBefore, 'no script reached Photoshop');
    assert.equal(installed.fake.doc.layers.length, layersBefore, 'no layer was created');
});

test('development run without a usable private skin binary: ps_skin_texture_areola_stencil refuses with the reason', async context => {
    const original = fs.readFileSync;
    const target = file => path.basename(String(file)) === 'fable_flecks2.wasm';
    fs.readFileSync = (file, ...rest) => {
        if (target(file)) throw Object.assign(new Error('private binary missing'), { code: 'ENOENT' });
        return original.call(fs, file, ...rest);
    };
    let service;
    try {
        service = makeService(context, {});
    } finally {
        fs.readFileSync = original;
    }
    const started = await service.call('ps_start_task', { intent: 'areola stencil' });
    const taskId = started.text.match(/(task-[a-f0-9]+)/)[1];
    const answer = await service.call(STENCIL_TOOL, { task_id: taskId });
    assert.equal(answer.isError, true, answer.text);
    assert.equal(answer.json.error.code, CORE_UNAVAILABLE_CODE);
    assert.ok(answer.json.error.message.includes('fable_flecks2.wasm'), answer.text);
    assert.equal(service.fake.state.scripts.length, 0);
});
