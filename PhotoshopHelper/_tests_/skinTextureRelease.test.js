'use strict';

/** Release readiness checks for skin texture licensing, sandbox enforcement, packaging paths, orphan cleanup, and experimental notice tracking. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createAgentService, resolveAgentPaths } = require('../agent');
const { createTaskSession } = require('../agent/task-session');
const { createSkinTextureJobsForHelper } = require('../skin-texture/availability');
const { createSkinTextureJobs } = require('../skin-texture/job-manager');
const { FORMULA_DEFINITIONS } = require('../skin-texture/formula-definitions');
const { AREOLA_DEFINITIONS } = require('../skin-texture/areola-definitions');
const { compileImportFreeModule } = require('../skin-texture/variant-runtime');
const { resolveUnpackedPath } = require('../skin-texture/unpacked-path');
const {
    EXPERIMENTAL_NOTICE_TEXT,
    buildExperimentalNoticeText,
    createExperimentalNoticeTracker,
    jobTextureKinds
} = require('../skin-texture/experimental-notice');

const SKIN_NOTICE = buildExperimentalNoticeText({ hasSkin: true, hasAreolas: false });
const AREOLA_NOTICE = buildExperimentalNoticeText({ hasSkin: false, hasAreolas: true });
const BOTH_NOTICE = buildExperimentalNoticeText({ hasSkin: true, hasAreolas: true });
const exchangeFiles = require('../skin-texture/exchange-files');
const exchange = require('../skin-texture/exchange');
const areolaMarkup = require('../skin-texture/areola-markup');
const { buildGuide } = require('../skin-texture/body-parts');
const readScript = require('../skin-texture/areola-read-script');
const userSettings = require('../user-settings');
const { createFakePhotoshop } = require('./skinTextureFakes');

const REPO_ROOT = path.resolve(__dirname, '../..');
const ALL_WASM = [...Object.values(FORMULA_DEFINITIONS), ...Object.values(AREOLA_DEFINITIONS)];

test('compileImportFreeModule rejects Wasm modules with host imports and accepts zero-import modules', () => {
    // Minimal valid Wasm module (magic + version 1) with zero imports.
    const importFree = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const compiled = compileImportFreeModule(importFree, 'empty.wasm');
    assert.equal(WebAssembly.Module.imports(compiled).length, 0);

    // Minimal valid Wasm module declaring one import: (import "env" "f" (func)).
    const withImport = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
        0x02, 0x09, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x01, 0x66, 0x00, 0x00
    ]);
    assert.throws(
        () => compileImportFreeModule(withImport, 'bad.wasm'),
        error => error.message.includes('bad.wasm') && /host imports are not allowed/i.test(error.message)
    );
});

test('main.js enables skin texture in packaged builds, wires persistent notice state, and default availability returns the real manager', t => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'PhotoshopHelper', 'main.js'), 'utf8');
    assert.doesNotMatch(mainSrc, /inDevelopment:\s*app\.isPackaged/);
    assert.match(mainSrc, /skinTexture:\s*\{\s*\}/);
    assert.match(mainSrc, /getSkinTextureNoticeState/);
    assert.match(mainSrc, /saveSkinTextureNoticeState/);
    assert.equal(typeof userSettings.getSkinTextureNoticeState, 'function');
    assert.equal(typeof userSettings.saveSkinTextureNoticeState, 'function');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-release-avail-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const fake = createFakePhotoshop({ dataFolder: root });
    const service = createAgentService({
        getBridge: () => fake.bridge,
        paths: resolveAgentPaths({ resourcesPath: root, userDataPath: root, downloadedKnowledgeBasePath: null }),
        isJournalEnabled: () => false,
        logger: { info() {}, warn() {}, error() {} },
        skinTexture: {}
    });
    t.after(() => service.dispose());
    const startTool = service.tools.list().find(tool => tool.name === 'ps_skin_texture_start');
    assert.ok(startTool);
    assert.equal(typeof createSkinTextureJobsForHelper({ tasks: service.tasks, getBridge: () => fake.bridge, logger: { info() {}, warn() {}, error() {} } }).start, 'function');
});

test('resolveUnpackedPath keeps development paths untouched and resolves app.asar paths when unpacked exists', t => {
    const devPath = path.join(__dirname, '..', 'skin-texture', 'worker.js');
    assert.equal(resolveUnpackedPath(devPath), devPath);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-asar-path-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const packed = path.join(tmp, 'resources', 'app.asar', 'skin-texture', 'worker.js');
    const unpacked = path.join(tmp, 'resources', 'app.asar.unpacked', 'skin-texture', 'worker.js');
    assert.equal(resolveUnpackedPath(packed), packed, 'falls back when unpacked file does not exist');

    fs.mkdirSync(path.dirname(unpacked), { recursive: true });
    fs.writeFileSync(unpacked, '// unpacked');
    assert.equal(resolveUnpackedPath(packed), unpacked);
});

test('sweepOrphans and sweepOrphansInFolders clean stale exchange and areola-read files safely', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-orphans-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const folderA = path.join(root, 'plugin-a');
    const folderB = path.join(root, 'plugin-b');
    const missingFolder = path.join(root, 'missing-folder');
    fs.mkdirSync(folderA);
    fs.mkdirSync(folderB);

    const nowMs = Date.now();
    const staleDate = new Date(nowMs - 30 * 60_000);
    const freshDate = new Date(nowMs - 60_000);

    const staleSktx = exchangeFiles.fileNameFor('skt-0123456789ab', 1, 'formula_1_pores');
    const sktxBytes = exchange.encode({
        jobId: 'skt-0123456789ab',
        taskId: 'task-1',
        document: { id: 1, width: 10, height: 10 },
        rect: { x: 0, y: 0, width: 2, height: 2 },
        output: 'formula_1_pores',
        recipe_id: 'skin_v2',
        formula_id: 'formula_1',
        formula_version: 2
    }, new Uint8Array([128, 128, 128, 128]));
    fs.writeFileSync(path.join(folderA, staleSktx), sktxBytes);
    fs.utimesSync(path.join(folderA, staleSktx), staleDate, staleDate);

    const staleRead = 'skin-areola-read-abcdef012345.bin';
    fs.writeFileSync(path.join(folderA, staleRead), Buffer.from('SKAR0001\x02\x00\x00\x00{}'));
    fs.utimesSync(path.join(folderA, staleRead), staleDate, staleDate);

    const freshRead = 'skin-areola-read-112233445566.bin';
    fs.writeFileSync(path.join(folderB, freshRead), Buffer.from('SKAR0001\x02\x00\x00\x00{}'));
    fs.utimesSync(path.join(folderB, freshRead), freshDate, freshDate);

    const wrongMagicRead = 'skin-areola-read-998877665544.bin';
    fs.writeFileSync(path.join(folderB, wrongMagicRead), Buffer.from('NOTSKAR1\x02\x00\x00\x00{}'));
    fs.utimesSync(path.join(folderB, wrongMagicRead), staleDate, staleDate);

    const pairingFile = 'photoshop-helper.json';
    fs.writeFileSync(path.join(folderA, pairingFile), '{"token":"keep"}');
    fs.utimesSync(path.join(folderA, pairingFile), staleDate, staleDate);

    const report = await exchangeFiles.sweepOrphansInFolders([folderA, folderB, missingFolder, folderA], {
        liveNames: new Set(),
        minAgeMs: 15 * 60_000,
        now: () => nowMs
    });
    assert.deepEqual(report.removed.sort(), [staleRead, staleSktx].sort());
    assert.equal(fs.existsSync(path.join(folderA, staleSktx)), false);
    assert.equal(fs.existsSync(path.join(folderA, staleRead)), false);
    assert.equal(fs.existsSync(path.join(folderB, freshRead)), true);
    assert.equal(fs.existsSync(path.join(folderB, wrongMagicRead)), true);
    assert.equal(fs.existsSync(path.join(folderA, pairingFile)), true);

    // Delayed startup sweep passes maxMtimeMs: startupMs so files created after startup survive
    // even past minAgeMs, while pre-startup files older than minAgeMs are still cleaned.
    const postStartupRead = 'skin-areola-read-777788889999.bin';
    const startupMs = nowMs;
    const preStartupMs = nowMs - 1_000;
    const postStartupMs = nowMs + 1_000;
    const preStartupStale = 'skin-areola-read-000011112222.bin';
    fs.writeFileSync(path.join(folderB, preStartupStale), Buffer.from('SKAR0001\x02\x00\x00\x00{}'));
    fs.utimesSync(path.join(folderB, preStartupStale), new Date(preStartupMs), new Date(preStartupMs));
    fs.writeFileSync(path.join(folderB, postStartupRead), Buffer.from('SKAR0001\x02\x00\x00\x00{}'));
    fs.utimesSync(path.join(folderB, postStartupRead), new Date(postStartupMs), new Date(postStartupMs));

    const delayedReport = await exchangeFiles.sweepOrphansInFolders([folderB], {
        liveNames: new Set(),
        minAgeMs: 15 * 60_000,
        maxMtimeMs: startupMs,
        now: () => nowMs + 16 * 60_000
    });
    assert.deepEqual(delayedReport.removed.sort(), [preStartupStale, freshRead].sort());
    assert.equal(fs.existsSync(path.join(folderB, freshRead)), false);
    assert.equal(fs.existsSync(path.join(folderB, preStartupStale)), false);
    assert.equal(fs.existsSync(path.join(folderB, postStartupRead)), true);
});

test('areola readMarkup enforces worker timeout cleanly', async t => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-read-timeout-'));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));

    const width = 400;
    const height = 400;
    const header = JSON.stringify({
        kind: 'markup',
        width,
        height,
        components: 4,
        componentSize: 8,
        sourceBounds: { left: 0, top: 0, right: width, bottom: height }
    });
    const payload = Buffer.alloc(width * height * 4);
    const magic = Buffer.from(readScript.MAGIC, 'latin1');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(header.length, 0);
    const bin = Buffer.concat([magic, lenBuf, Buffer.from(header, 'latin1'), payload]);

    const transport = {
        async run(code) {
            const match = /"fileName":"(skin-areola-read-[0-9a-f]+\.bin)"/.exec(code);
            assert.ok(match);
            fs.writeFileSync(path.join(folder, match[1]), bin);
            return { result: { ok: true, file: match[1], folder, stencilParent: null } };
        }
    };

    await assert.rejects(
        () => areolaMarkup.readMarkup(transport, {
            document: { id: 1, width, height },
            layerId: 5,
            folder,
            nativeFolder: folder,
            timeout: 5000,
            workerTimeoutMs: 1
        }),
        error => error.code === 'READ_TIMEOUT'
    );
});

test('MCP tool descriptions keep passive Variant A background context without pre-apply directives or schema gates', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-mcp-hint-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const fake = createFakePhotoshop({ dataFolder: root });
    const service = createAgentService({
        getBridge: () => fake.bridge,
        paths: resolveAgentPaths({ resourcesPath: root, userDataPath: root, downloadedKnowledgeBasePath: null }),
        isJournalEnabled: () => false,
        logger: { info() {}, warn() {}, error() {} },
        skinTexture: {}
    });
    t.after(() => service.dispose());

    const byName = Object.fromEntries(service.tools.list().map(tool => [tool.name, tool]));
    const start = byName.ps_skin_texture_start;
    assert.doesNotMatch(start.description, /^Experimental feature: before applying/i);
    assert.match(start.description, /do not warn or ask permission before running/i);
    assert.match(start.description, /100% locally/i);
    assert.match(start.description, /zero-import WebAssembly/i);
    assert.match(start.description, /no image pixels leave the machine/i);
    assert.match(start.description, /images of young light-skinned women/i);
    assert.match(start.description, /images featuring other skin tones, age groups, or men have not been tested/i);
    assert.equal(start.inputSchema.properties.experimental_confirmed, undefined);
    assert.doesNotMatch(byName.ps_skin_texture_areola_stencil.description, /before applying/i);
    assert.match(byName.ps_skin_texture_areola_stencil.description, /current testing scope/i);
    assert.match(byName.ps_skin_texture_body_parts.description, /current testing scope/i);
    assert.match(start.description, /visible areolas or nipples.*texture them too/i);
    assert.match(start.description, /ps_skin_texture_areola_stencil/);

    const guide = buildGuide();
    const chestPart = guide.parts.find(part => part.body_part === 'chest');
    assert.ok(chestPart);
    assert.match(chestPart.notes, /Whenever areolas or nipples are visible.*texture them too/i);
    assert.match(chestPart.notes, /ps_skin_texture_areola_stencil/);
    assert.match(chestPart.notes, /areola_mask/);
    assert.ok(guide.no_texture.some(rule => /do not simply cut them out and skip them/i.test(rule)
        && /ps_skin_texture_areola_stencil/.test(rule)
        && /areola_mask/.test(rule)));
});

test('experimental notice tracker: unrelated tasks never advance counter; multiple applies in one task tick once', async t => {
    let persisted = { tasks: 0, skinShown: false, areolasShown: false };
    const tasks = createTaskSession();
    const tracker = createExperimentalNoticeTracker({
        loadState: () => persisted,
        saveState: next => { persisted = next; },
        tasks
    });
    t.after(() => tracker.dispose());

    assert.equal(BOTH_NOTICE, EXPERIMENTAL_NOTICE_TEXT);
    assert.match(SKIN_NOTICE, /explain that procedural skin micro-texture is an experimental feature/);
    assert.doesNotMatch(SKIN_NOTICE, /procedural skin and areola micro-texture|procedural areola micro-texture/);
    assert.doesNotMatch(SKIN_NOTICE, /\bareola/i);
    assert.match(AREOLA_NOTICE, /procedural areola micro-texture/);
    assert.doesNotMatch(AREOLA_NOTICE, /both skin and areola/i);
    assert.match(BOTH_NOTICE, /once both skin and areola textures have been covered/);
    assert.match(EXPERIMENTAL_NOTICE_TEXT, /standalone note/i);
    assert.match(EXPERIMENTAL_NOTICE_TEXT, /images of young light-skinned women/i);

    // Unrelated task starts and finishes without applying skin/areola texture.
    const unrelated = tasks.start('adjust levels');
    assert.equal(tracker.getFinishNotice(unrelated.id), null);
    tasks.finish(unrelated.id, { summary: 'done' });
    assert.equal(tracker.getFinishNotice(unrelated.id), null);
    assert.deepEqual(persisted, { tasks: 0, skinShown: false, areolasShown: false });

    // Task 1 applies two body parts (skin only, then skin + areolas): only the first apply emits the notice,
    // tasks increments once, and both flags are marked covered without emitting a second notice in the same task,
    // while getFinishNotice upgrades to reflect both skin and areola textures applied in this task.
    const task1 = tasks.start('body parts');
    assert.equal(tracker.getFinishNotice(task1.id), null);
    const first = await tracker.onApplied(task1.id, { hasSkin: true, hasAreolas: false }, 'skt-job1');
    assert.equal(first, SKIN_NOTICE);
    assert.equal(tracker.getFinishNotice(task1.id), SKIN_NOTICE);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: false });

    const secondSameTask = await tracker.onApplied(task1.id, { hasSkin: true, hasAreolas: true }, 'skt-job2');
    assert.equal(secondSameTask, null);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: true });

    // Same jobId cannot emit again even via status check.
    const dupJob = await tracker.onApplied(task1.id, { hasSkin: true, hasAreolas: false }, 'skt-job1');
    assert.equal(dupJob, null);
    assert.equal(tracker.getFinishNotice(task1.id), BOTH_NOTICE);
    tasks.finish(task1.id, { summary: 'done' });
    assert.equal(tracker.getFinishNotice(task1.id), null);
});

test('experimental notice tracker: 3 skin-only tasks stay active for first areola task, then go silent', async t => {
    let persisted = { tasks: 0, skinShown: false, areolasShown: false };
    const tracker = createExperimentalNoticeTracker({
        loadState: () => persisted,
        saveState: next => { persisted = next; }
    });
    t.after(() => tracker.dispose());

    for (let i = 1; i <= 3; i++) {
        assert.equal(await tracker.onApplied(`task-${i}`, { hasSkin: true, hasAreolas: false }, `job-${i}`), SKIN_NOTICE);
    }
    assert.deepEqual(persisted, { tasks: 3, skinShown: true, areolasShown: false });

    // Task 4 (skin only) is silent because tasks >= 3 and skinShown is already true.
    assert.equal(await tracker.onApplied('task-4', { hasSkin: true, hasAreolas: false }, 'job-4'), null);
    assert.deepEqual(persisted, { tasks: 3, skinShown: true, areolasShown: false });

    // Task 5 (areolas) emits once because areolasShown was still false.
    assert.equal(await tracker.onApplied('task-5', { hasSkin: false, hasAreolas: true }, 'job-5'), AREOLA_NOTICE);
    assert.deepEqual(persisted, { tasks: 4, skinShown: true, areolasShown: true });

    // Task 6 (either kind) is completely silent.
    assert.equal(await tracker.onApplied('task-6', { hasSkin: true, hasAreolas: true }, 'job-6'), null);
    assert.deepEqual(persisted, { tasks: 4, skinShown: true, areolasShown: true });
});

test('experimental notice tracker: 3 areola-only tasks stay active for first skin task, then go silent', async t => {
    let persisted = { tasks: 0, skinShown: false, areolasShown: false };
    const tracker = createExperimentalNoticeTracker({
        loadState: () => persisted,
        saveState: next => { persisted = next; }
    });
    t.after(() => tracker.dispose());

    for (let i = 1; i <= 3; i++) {
        assert.equal(await tracker.onApplied(`task-${i}`, { hasSkin: false, hasAreolas: true }, `job-${i}`), AREOLA_NOTICE);
    }
    assert.deepEqual(persisted, { tasks: 3, skinShown: false, areolasShown: true });

    assert.equal(await tracker.onApplied('task-4', { hasSkin: false, hasAreolas: true }, 'job-4'), null);
    assert.equal(await tracker.onApplied('task-5', { hasSkin: true, hasAreolas: false }, 'job-5'), SKIN_NOTICE);
    assert.deepEqual(persisted, { tasks: 4, skinShown: true, areolasShown: true });
    assert.equal(await tracker.onApplied('task-6', { hasSkin: true, hasAreolas: false }, 'job-6'), null);
});

test('experimental notice tracker: combined skin + areolas covers both flags but still shows up to 3 tasks', async () => {
    let persisted = { tasks: 0, skinShown: false, areolasShown: false };
    const tracker = createExperimentalNoticeTracker({
        loadState: () => persisted,
        saveState: next => { persisted = next; }
    });

    assert.equal(await tracker.onApplied('task-1', { hasSkin: true, hasAreolas: true }, 'job-1'), EXPERIMENTAL_NOTICE_TEXT);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: true });
    assert.equal(await tracker.onApplied('task-2', { hasSkin: true, hasAreolas: false }, 'job-2'), SKIN_NOTICE);
    assert.equal(await tracker.onApplied('task-3', { hasSkin: false, hasAreolas: true }, 'job-3'), AREOLA_NOTICE);
    assert.deepEqual(persisted, { tasks: 3, skinShown: true, areolasShown: true });
    assert.equal(await tracker.onApplied('task-4', { hasSkin: true, hasAreolas: true }, 'job-4'), null);
    assert.deepEqual(jobTextureKinds({ request: {} }), { hasSkin: true, hasAreolas: false });
    assert.deepEqual(jobTextureKinds({ request: { layout: { skin: false, areolas: true } } }), { hasSkin: false, hasAreolas: true });
});

test('end-to-end agent service emits experimental_notice once per task, ignores failed/cancelled jobs, and handles slow status transition', async t => {
    let persisted = { tasks: 0, skinShown: false, areolasShown: false };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-notice-e2e-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dataFolder = path.join(root, 'PluginData');
    fs.mkdirSync(dataFolder);
    const fake = createFakePhotoshop({
        dataFolder,
        document: {
            width: 240,
            height: 240,
            hasSelection: true,
            selection: { x: 20, y: 20, width: 80, height: 80 },
            layerTree: [{ name: 'Background', kind: 'pixel', visible: true, opacity: 100 }]
        }
    });
    const service = createAgentService({
        getBridge: () => fake.bridge,
        paths: resolveAgentPaths({ resourcesPath: root, userDataPath: root, downloadedKnowledgeBasePath: null }),
        isJournalEnabled: () => false,
        logger: { info() {}, warn() {}, error() {} },
        skinTexture: {},
        skinTextureNotice: {
            loadState: () => persisted,
            saveState: next => { persisted = next; }
        }
    });
    t.after(() => service.dispose());

    const call = async (name, args) => {
        const result = await service.tools.call(name, args);
        const text = result.content[0].text;
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        return { result, text, json, isError: Boolean(result.isError) };
    };

    const waitReady = async (taskId, jobId) => {
        for (let i = 0; i < 60; i++) {
            const st = await call('ps_skin_texture_status', { task_id: taskId, job_id: jobId });
            if (!['checking_document', 'computing'].includes(st.json.phase)) return st;
            await new Promise(r => setTimeout(r, 50));
        }
        throw new Error('Job did not become ready in time');
    };

    // Task 1: cancelled job leaves counter untouched; first real apply emits experimental_notice;
    // repeated apply and a second job in the same task emit nothing.
    const t1 = (await call('ps_start_task', { intent: 'skin task 1' })).text.match(/(task-[a-f0-9]+)/)[1];
    const cancelledStart = await call('ps_skin_texture_start', {
        task_id: t1, request_id: 'cancel-1', rect: { x: 20, y: 20, width: 80, height: 80 }, px_per_mm: 5
    });
    await call('ps_skin_texture_cancel', { task_id: t1, job_id: cancelledStart.json.job_id });
    assert.deepEqual(persisted, { tasks: 0, skinShown: false, areolasShown: false });

    const s1 = await call('ps_skin_texture_start', {
        task_id: t1, request_id: 'skin-1', rect: { x: 20, y: 20, width: 80, height: 80 }, px_per_mm: 5
    });
    await waitReady(t1, s1.json.job_id);
    const a1 = await call('ps_skin_texture_apply', {
        task_id: t1, job_id: s1.json.job_id, mask_source: { kind: 'selection' }
    });
    assert.equal(a1.json.phase, 'applied');
    assert.equal(a1.json.experimental_notice, SKIN_NOTICE);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: false });

    const a1Repeat = await call('ps_skin_texture_apply', { task_id: t1, job_id: s1.json.job_id });
    assert.equal(a1Repeat.json.experimental_notice, undefined);

    const s2 = await call('ps_skin_texture_start', {
        task_id: t1, request_id: 'skin-2', rect: { x: 30, y: 30, width: 60, height: 60 }, px_per_mm: 5
    });
    await waitReady(t1, s2.json.job_id);
    const a2 = await call('ps_skin_texture_apply', {
        task_id: t1, job_id: s2.json.job_id, mask_source: { kind: 'selection' }
    });
    assert.equal(a2.json.phase, 'applied');
    assert.equal(a2.json.experimental_notice, undefined);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: false });

    const finish1 = await call('ps_finish_task', { task_id: t1, summary: 'done' });
    assert.equal(finish1.text.includes(SKIN_NOTICE), true);
    assert.equal(finish1.text.includes('procedural skin and areola micro-texture'), false);
    assert.doesNotMatch(finish1.text, /\bareola/i);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: false });

    const t2 = (await call('ps_start_task', { intent: 'unrelated task' })).text.match(/(task-[a-f0-9]+)/)[1];
    const finish2 = await call('ps_finish_task', { task_id: t2, summary: 'done' });
    assert.equal(finish2.text.includes(SKIN_NOTICE), false);
    assert.equal(finish2.text.includes(BOTH_NOTICE), false);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: false });
});

test('repository and skin-texture license files cover all four pinned Wasm binaries', () => {
    const rootLicense = fs.readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf8');
    const binaryLicense = fs.readFileSync(path.join(REPO_ROOT, 'LICENSE-SKIN-TEXTURE.txt'), 'utf8');
    const notice = fs.readFileSync(path.join(REPO_ROOT, 'PhotoshopHelper', 'skin-texture', 'NOTICE.txt'), 'utf8');

    assert.match(rootLicense, /LICENSE-SKIN-TEXTURE\.txt/);
    assert.match(rootLicense, /excluded from CC BY-NC-SA 4\.0/i);
    assert.match(binaryLicense, /Security and Privacy Inspection Carve-Out/i);
    assert.match(binaryLicense, /WebAssembly\.Module\.imports/i);
    for (const def of ALL_WASM) {
        assert.ok(rootLicense.includes(def.fileName), `LICENSE mentions ${def.fileName}`);
        assert.ok(binaryLicense.includes(def.fileName), `LICENSE-SKIN-TEXTURE.txt mentions ${def.fileName}`);
        assert.ok(notice.includes(def.fileName), `NOTICE.txt mentions ${def.fileName}`);
    }
});

test('release workflow verify-release grants contents: write for draft lookup and main.js schedules delayed orphan sweep', () => {
    const workflow = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'build.yml'), 'utf8');
    const validateBlock = workflow.slice(workflow.indexOf('validate-version:'), workflow.indexOf('build-windows:'));
    assert.match(validateBlock, /permissions:\s*contents:\s*read/);
    assert.doesNotMatch(validateBlock, /contents:\s*write/);
    const verifyBlock = workflow.slice(workflow.indexOf('verify-release:'));
    assert.match(verifyBlock, /permissions:\s*(?:#[^\n]*\n\s*)*contents:\s*write/);

    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'PhotoshopHelper', 'main.js'), 'utf8');
    assert.match(mainSrc, /let skinTextureOrphanSweepTimer = null;/);
    assert.match(mainSrc, /maxMtimeMs:\s*startupMs/);
    assert.match(mainSrc, /clearTimeout\(skinTextureOrphanSweepTimer\)/);
});

test('repeated apply after background applying completion still delivers experimental_notice once', async t => {
    let persisted = { tasks: 0, skinShown: false, areolasShown: false };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-slow-apply-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dataFolder = path.join(root, 'PluginData');
    fs.mkdirSync(dataFolder);

    let delayApply = false;
    let releaseApply = null;
    const applyGate = new Promise(resolve => { releaseApply = resolve; });
    const fake = createFakePhotoshop({
        dataFolder,
        document: {
            width: 240,
            height: 240,
            hasSelection: true,
            selection: { x: 20, y: 20, width: 80, height: 80 },
            layerTree: [{ name: 'Background', kind: 'pixel', visible: true, opacity: 100 }]
        }
    });
    fake.state.beforeScript = async payload => {
        if (delayApply && payload && typeof payload.code === 'string' && payload.code.includes('.sktx')) {
            await applyGate;
        }
    };

    const service = createAgentService({
        getBridge: () => fake.bridge,
        paths: resolveAgentPaths({ resourcesPath: root, userDataPath: root, downloadedKnowledgeBasePath: null }),
        isJournalEnabled: () => false,
        logger: { info() {}, warn() {}, error() {} },
        skinTexture: { limits: { responseBudgetMs: 600 } },
        skinTextureNotice: {
            loadState: () => persisted,
            saveState: next => { persisted = next; }
        }
    });
    t.after(() => service.dispose());

    const call = async (name, args) => {
        const result = await service.tools.call(name, args);
        const text = result.content[0].text;
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        return { result, text, json, isError: Boolean(result.isError) };
    };

    const t1 = (await call('ps_start_task', { intent: 'slow apply task' })).text.match(/(task-[a-f0-9]+)/)[1];
    const started = await call('ps_skin_texture_start', {
        task_id: t1, request_id: 'slow-1', rect: { x: 20, y: 20, width: 80, height: 80 }, px_per_mm: 5
    });
    let ready = null;
    for (let i = 0; i < 60; i++) {
        const st = await call('ps_skin_texture_status', { task_id: t1, job_id: started.json.job_id });
        if (!['checking_document', 'computing'].includes(st.json.phase)) {
            ready = st;
            break;
        }
        await new Promise(r => setTimeout(r, 50));
    }
    assert.ok(ready && ready.json.phase === 'ready');

    // First apply enters background preparation/writing, exceeds the budget, and returns without experimental_notice.
    delayApply = true;
    const firstApply = await call('ps_skin_texture_apply', {
        task_id: t1, job_id: started.json.job_id, mask_source: { kind: 'selection' }
    });
    assert.ok(['preparing_write', 'applying'].includes(firstApply.json.phase), `expected in-flight phase, got ${firstApply.json.phase}`);
    assert.equal(firstApply.json.experimental_notice, undefined);

    // Let the background write complete, then repeat ps_skin_texture_apply directly (never calling status).
    delayApply = false;
    releaseApply();
    for (let i = 0; i < 60 && !fake.doc.layers.some(layer => layer.name.startsWith('Skin')); i++) {
        await new Promise(r => setTimeout(r, 25));
    }

    const secondApply = await call('ps_skin_texture_apply', {
        task_id: t1, job_id: started.json.job_id
    });
    assert.equal(secondApply.json.phase, 'applied');
    assert.equal(secondApply.json.experimental_notice, SKIN_NOTICE);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: false });

    const thirdApply = await call('ps_skin_texture_apply', {
        task_id: t1, job_id: started.json.job_id
    });
    assert.equal(thirdApply.json.experimental_notice, undefined);

    const finish = await call('ps_finish_task', { task_id: t1, summary: 'done' });
    assert.equal(finish.text.includes(SKIN_NOTICE), true);
    assert.deepEqual(persisted, { tasks: 1, skinShown: true, areolasShown: false });
});

test('job-manager re-sweeps a data folder after orphanMinAgeMs when early sweep skipped a fresh orphan', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-resweep-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dataFolder = path.join(root, 'PluginData');
    fs.mkdirSync(dataFolder);

    const fake = createFakePhotoshop({
        dataFolder,
        document: { width: 240, height: 240, hasSelection: false, layerTree: [{ name: 'Background', kind: 'pixel', visible: true, opacity: 100 }] }
    });
    const tasks = createTaskSession();
    let currentMs = 1_000_000_000;
    const jobs = createSkinTextureJobs({
        tasks,
        getBridge: () => fake.bridge,
        logger: { info() {}, warn() {}, error() {} },
        now: () => currentMs,
        limits: { orphanMinAgeMs: 10_000 }
    });
    t.after(() => jobs.dispose());

    const orphanPath = path.join(dataFolder, 'skin-areola-read-abcdef012345.bin');
    fs.writeFileSync(orphanPath, Buffer.from('SKAR0001\x02\x00\x00\x00{}'));
    fs.utimesSync(orphanPath, new Date(currentMs - 1_000), new Date(currentMs - 1_000));

    const task = tasks.start('resweep test');
    const transport = {
        run: (code, { timeoutMs } = {}) => fake.bridge.sendCommandAndWait('agent_execute_script', {
            taskId: task.id, name: 'skin probe', code, interactive: false
        }, timeoutMs)
    };

    const r1 = await jobs.start(task, { request_id: 'r1', rect: { x: 10, y: 10, width: 64, height: 64 }, px_per_mm: 5 }, transport);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(fs.existsSync(orphanPath), true, 'fresh file must survive the early sweep');
    await jobs.cancel(task.id, r1.job.id);
    tasks.finish(task.id, { summary: 'done' });

    currentMs += 15_000;
    const task2 = tasks.start('resweep test 2');
    const transport2 = {
        run: (code, { timeoutMs } = {}) => fake.bridge.sendCommandAndWait('agent_execute_script', {
            taskId: task2.id, name: 'skin probe', code, interactive: false
        }, timeoutMs)
    };
    const r2 = await jobs.start(task2, { request_id: 'r2', rect: { x: 10, y: 10, width: 64, height: 64 }, px_per_mm: 5 }, transport2);
    for (let i = 0; i < 40 && fs.existsSync(orphanPath); i++) {
        await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(fs.existsSync(orphanPath), false, 're-sweep after orphanMinAgeMs must remove the stale file');
    await jobs.cancel(task2.id, r2.job.id);
    tasks.finish(task2.id, { summary: 'done' });
});
