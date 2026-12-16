'use strict';

/**
 * task35 addendum, "redo the areolas in place". A Skin group or a body-part folder is still
 * replaced by a new group: the old one is deleted when it holds only Helper's layers, or kept
 * hidden when it also holds the person's. An Areolas folder that already holds the two Areola
 * Formula groups is the exception. The new job overwrites the pixels of the existing Nipple,
 * Areola Tubercles and Areola Skin layers. Those layer ids, the groups, the person's masks,
 * the layer settings and the order stay. The old groups are not moved or deleted.
 *
 * The overwrite is declined, and the old create-and-delete path runs, when a formula group or
 * one of those pixel layers is missing or is not unique by name. A group that only shares the
 * name does not make the pixel layer ambiguous. Extra layers with other names stay where they
 * are and do not force a new group.
 *
 * An explicit mask_source does not add a mask to an Areolas folder that has none. That redo is
 * refused before any pixel is written, and the same job can be applied again without mask_source.
 * A folder that already has a mask keeps it, which is also how a disabled mask is retried.
 * skin_group_id is accepted only when it is already the folder's parent; the folder is not moved.
 * A same-rectangle overwrite that history cannot restore is a partial change: the scene snapshot
 * has no pixel bytes, so it cannot see that the first layers were already replaced.
 *
 * The unit tests need nothing private. The scenarios run the real scripts on the fake Photoshop
 * (whose layers have `parent`, null for a top layer, as UXP documents it) with the private
 * binaries, and are skipped with a reason in a checkout that lacks them. All pixels are synthetic.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const replace = require('../skin-texture/areola-replace');
const { makeHarness } = require('./skinTextureFakes');
const support = require('./skinTextureAreolasSupport');

const { BLUE, YELLOW, paintShapes, alphaBounds, addStencil } = support;

// ---- 0. The fake's Layer.parent ------------------------------------------------------------------

test('fake: Layer.parent is the containing group, and null for a top layer (as UXP documents it)', async t => {
    const harness = makeHarness(t, { document: { width: 100, height: 80, layerTree: [
        { name: 'Outer', kind: 'group', children: [{ name: 'Inner', kind: 'group', children: [{ name: 'Deep', kind: 'pixel' }] }] },
        { name: 'Background', kind: 'pixel' }
    ] } });
    const { fake } = harness;
    assert.equal(fake.findLayerByName('Outer').parent, null);
    assert.equal(fake.findLayerByName('Background').parent, null);
    assert.equal(fake.findLayerByName('Inner').parent, fake.findLayerByName('Outer'));
    assert.equal(fake.findLayerByName('Deep').parent, fake.findLayerByName('Inner'));
    // A layer made by script and moved keeps the rule.
    const made = await fake.doc.createPixelLayer({ name: 'Made' });
    await made.move(fake.findLayerByName('Inner'), fake.constants.ElementPlacement.PLACEINSIDE);
    assert.equal(made.parent, fake.findLayerByName('Inner'));
    await made.move(fake.doc.layers[0], fake.constants.ElementPlacement.PLACEBEFORE);
    assert.equal(made.parent, null, 'moved to the top of the document: no parent again');
});

test('fake: a linked user mask rejects a changed putPixels rectangle with Photoshop error -1', async t => {
    // This is the host behaviour the areola overwrite depends on. The same rectangle
    // still writes while the mask stays linked. A different rectangle throws -1 until
    // the link is turned off. A layer with no mask is not subject to the check.
    // Restoring the history state captured at the start of the script puts the pixels
    // and the link back; the write list is instrumentation and is not part of that state.
    const pixels = new Uint8Array(8 * 6 * 4).fill(9);
    const maskData = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const harness = makeHarness(t, { document: {
        width: 80, height: 60, historyAvailable: true,
        layerTree: [
            { name: 'Nipple', kind: 'pixel', userMaskLinked: true,
                pixels: { left: 10, top: 12, width: 8, height: 6, data: pixels },
                mask: { width: 4, height: 4, data: maskData, bounds: { left: 10, top: 12, right: 14, bottom: 16 }, outside: 0 } },
            { name: 'Bare', kind: 'pixel', pixels: { left: 10, top: 12, width: 8, height: 6, data: pixels.slice() } }
        ]
    } });
    const { fake } = harness;
    const nipple = fake.findLayerByName('Nipple');
    const bare = fake.findLayerByName('Bare');
    const code = `
        const same = await imaging.createImageDataFromBuffer(new Uint8Array(8 * 6 * 4).fill(3),
            { width: 8, height: 6, components: 4, chunky: true, colorSpace: 'RGB' });
        try {
            await imaging.putPixels({ documentID: doc.id, layerID: ${nipple.id}, imageData: same,
                targetBounds: { left: 10, top: 12 }, replace: true });
        } finally { same.dispose(); }
        const changed = await imaging.createImageDataFromBuffer(new Uint8Array(10 * 7 * 4).fill(4),
            { width: 10, height: 7, components: 4, chunky: true, colorSpace: 'RGB' });
        let rejected = null;
        try {
            await imaging.putPixels({ documentID: doc.id, layerID: ${nipple.id}, imageData: changed,
                targetBounds: { left: 8, top: 10 }, replace: true });
        } catch (error) { rejected = String(error && error.message || error); }
        finally { changed.dispose(); }
        const bareData = await imaging.createImageDataFromBuffer(new Uint8Array(10 * 7 * 4).fill(5),
            { width: 10, height: 7, components: 4, chunky: true, colorSpace: 'RGB' });
        let bareRejected = null;
        try {
            await imaging.putPixels({ documentID: doc.id, layerID: ${bare.id}, imageData: bareData,
                targetBounds: { left: 8, top: 10 }, replace: true });
        } catch (error) { bareRejected = String(error && error.message || error); }
        finally { bareData.dispose(); }
        const start = doc.activeHistoryState;
        await action.batchPlay([{ _obj: 'set', _target: [{ _ref: 'layer', _id: ${nipple.id} }],
            to: { _obj: 'layer', userMaskLinked: false } }], { synchronousExecution: true });
        const rewritten = await imaging.createImageDataFromBuffer(new Uint8Array(10 * 7 * 4).fill(6),
            { width: 10, height: 7, components: 4, chunky: true, colorSpace: 'RGB' });
        let wrote = true;
        try {
            await imaging.putPixels({ documentID: doc.id, layerID: ${nipple.id}, imageData: rewritten,
                targetBounds: { left: 8, top: 10 }, replace: true });
        } catch (error) { wrote = false; }
        finally { rewritten.dispose(); }
        const described = await action.batchPlay([{ _obj: 'get',
            _target: [{ _ref: 'layer', _id: ${nipple.id} }] }], { synchronousExecution: true });
        const widthAfterWrite = doc.layers.find(layer => layer.id === ${nipple.id}).pixels.width;
        doc.activeHistoryState = start;
        const restored = doc.layers.find(layer => layer.id === ${nipple.id});
        return { rejected, bareRejected, wrote, linkedAfterWrite: described[0].userMaskLinked, widthAfterWrite,
            restoredWidth: restored.pixels.width, restoredLeft: restored.pixels.left,
            restoredLinked: restored.userMaskLinked, restoredMask: restored.mask.data[0] };
    `;
    const answer = await fake.bridge.sendCommandAndWait('agent_execute_script', { code, historyName: 'mask link probe' }, 10000);
    const result = answer.result;
    assert.equal(result.rejected, 'Photoshop Error. Code: -1');
    assert.equal(result.bareRejected, null, 'a layer without a user mask accepts a new rectangle');
    assert.equal(result.wrote, true, 'the same write succeeds after the mask is unlinked');
    assert.equal(result.linkedAfterWrite, false);
    assert.equal(result.widthAfterWrite, 10);
    assert.equal(result.restoredWidth, 8, 'history restores the previous pixel rectangle');
    assert.equal(result.restoredLeft, 10);
    assert.equal(result.restoredLinked, true, 'history restores the link; a second batchPlay is not required');
    assert.equal(result.restoredMask, 1, 'history restores the mask bytes');
    assert.deepEqual(fake.state.userMaskLinkWrites, [{ id: nipple.id, linked: false }]);
    assert.equal(nipple.pixels.width, 8);
    assert.equal(nipple.pixels.data[0], 9);
    assert.equal(nipple.userMaskLinked, true);
    assert.equal(checksum(nipple.mask.data), checksum(maskData));
});

// ---- 1. Unit tests -----------------------------------------------------------------------------------

test('parseHelperGroup: Helper group names with and without a seed, and names that are not Helper\'s', () => {
    assert.deepEqual(replace.parseHelperGroup('Areolas [skt-0123456789ab] seed 7'), { base: 'Areolas', seed: 7 });
    assert.deepEqual(replace.parseHelperGroup('Skin [skt-a1] seed 0'), { base: 'Skin', seed: 0 });
    assert.deepEqual(replace.parseHelperGroup('Chest [skt-ff00ff00ff00]'), { base: 'Chest', seed: null }, 'a group without a seed in its name');
    assert.deepEqual(replace.parseHelperGroup('Arm L [skt-0123456789ab] seed 48213'), { base: 'Arm L', seed: 48213 }, 'a part name with a space');
    assert.deepEqual(replace.parseHelperGroup('Face [x] [skt-0123456789ab] seed 3'), { base: 'Face [x]', seed: 3 });
    // The largest seed is an unsigned 32-bit number; a number beyond it is not a seed.
    assert.equal(replace.parseHelperGroup('Skin [skt-01] seed 4294967295').seed, 4294967295);
    assert.deepEqual(replace.parseHelperGroup('Skin [skt-01] seed 4294967296'), { base: 'Skin', seed: null });
    assert.deepEqual(replace.parseHelperGroup('Skin [skt-01] seed 99999999999999999999'), { base: 'Skin', seed: null });
    for (const name of ['Areolas', 'Retouch', 'Areolas [skt-0123] seed', 'Areolas [skt-0123] seed x', 'Areolas [SKT-0123] seed 1',
        'Areolas [skt-0123 seed 1', 'Areolas [skt-0123] seed 1 ', ' [skt-0123] seed 1', 'Areolas [abc-0123] seed 1', 'Areolas [skt-] seed 1',
        'Areolas [skt-0123] seed -1', '', null, undefined, 5, {}]) {
        assert.equal(replace.parseHelperGroup(name), null, String(name));
    }
});

const jobOf = (kind, extra = {}) => ({
    request: { layout: { skin: kind === 'skin' }, ...(kind === 'part' ? { bodyPart: { code: 'chest', name: 'Chest' } } : {}), ...extra }
});

test('findReplacement: only a Helper group of the same kind is replaced', () => {
    const parent = (name, extra = {}) => ({ id: 41, name, parentId: 7, ...extra });
    // Same base, three kinds of job.
    assert.deepEqual(replace.findReplacement(jobOf('areolas'), parent('Areolas [skt-0123456789ab] seed 6')),
        { id: 41, name: 'Areolas [skt-0123456789ab] seed 6', seed: 6, parentId: 7, inCommonSkin: false });
    assert.equal(replace.findReplacement(jobOf('skin'), parent('Skin [skt-0123456789ab] seed 6')).seed, 6);
    assert.equal(replace.findReplacement(jobOf('part'), parent('Chest [skt-0123456789ab] seed 6')).id, 41);
    const named = { request: { layout: { skin: true }, bodyPart: { code: 'arm', name: 'Arm L' } } };
    assert.equal(replace.findReplacement(named, parent('Arm L [skt-0123456789ab] seed 1')).seed, 1, 'the folder name of the job is the base');
    assert.equal(replace.findReplacement(named, parent('Arm [skt-0123456789ab] seed 1')), null);
    // Another kind of Helper group.
    assert.equal(replace.findReplacement(jobOf('areolas'), parent('Skin [skt-0123456789ab] seed 6')), null);
    assert.equal(replace.findReplacement(jobOf('skin'), parent('Areolas [skt-0123456789ab] seed 6')), null);
    assert.equal(replace.findReplacement(jobOf('skin'), parent('Chest [skt-0123456789ab] seed 6')), null);
    assert.equal(replace.findReplacement(jobOf('part'), parent('Skin [skt-0123456789ab] seed 6')), null, 'a body part never replaces the common Skin');
    // A group of the person's.
    assert.equal(replace.findReplacement(jobOf('areolas'), parent('Retouch')), null);
    assert.equal(replace.findReplacement(jobOf('areolas'), parent('Areolas copy')), null);
    assert.equal(replace.findReplacement(jobOf('areolas'), parent('Areolas')), null);
    // The stencil at the root has no parent.
    assert.equal(replace.findReplacement(jobOf('areolas'), null), null);
    assert.equal(replace.findReplacement(jobOf('areolas'), undefined), null);
    assert.equal(replace.findReplacement(jobOf('areolas'), { name: 'Areolas [skt-01] seed 1' }), null, 'no group id');
    // Where the old group lies, when it is known.
    assert.equal(replace.findReplacement(jobOf('areolas'), parent('Areolas [skt-01] seed 1', { parentId: null })).parentId, null);
    assert.equal(replace.findReplacement(jobOf('areolas'), parent('Areolas [skt-01] seed 1', { parentId: 'x' })).parentId, null);
    // A group without a seed in its name is still replaced; it just keeps no seed.
    assert.equal(replace.findReplacement(jobOf('areolas'), parent('Areolas [skt-01]')).seed, null);
});

test('findReplacement: a folder counts as lying in a common Skin only when its parent is one', () => {
    const part = jobOf('part');
    const lies = parentName => replace.findReplacement(part, { id: 41, name: 'Chest [skt-0123456789ab] seed 6', parentId: 7, parentName }).inCommonSkin;
    assert.equal(lies('Skin'), true);
    assert.equal(lies('Skin seed 5'), true);
    assert.equal(lies('Skin seed 4294967295'), true);
    for (const name of ['Skin copy', 'Skin seed', 'Skin seed x', 'My Skin', 'Retouch', 'Skin [skt-0123456789ab] seed 5', 'skin seed 5', '', null, undefined, 7]) {
        assert.equal(lies(name), false, String(name));
    }
    // A folder at the root has no parent at all.
    const root = replace.findReplacement(part, { id: 41, name: 'Chest [skt-0123456789ab] seed 6', parentId: null, parentName: 'Skin' });
    assert.equal(root.inCommonSkin, false);
    assert.equal(root.parentId, null);
});

test('adoptSeed: the old group\'s seed is taken unless the request named one', () => {
    const job = (replaces, seedGiven) => ({ replaces, request: { seedGiven, params: { seed: 1, azimuthDeg: 300, elevationDeg: 40 } } });
    const kept = job({ seed: 7 }, false);
    const before = kept.request.params;
    replace.adoptSeed(kept);
    assert.deepEqual(kept.request.params, { seed: 7, azimuthDeg: 300, elevationDeg: 40 }, 'only the seed changes');
    assert.notEqual(kept.request.params, before, 'a new object, the old one is not edited');
    assert.equal(before.seed, 1);
    assert.equal(kept.request.seedFrom, 'replaced group');
    // A seed the agent gave wins.
    const given = job({ seed: 7 }, true);
    replace.adoptSeed(given);
    assert.equal(given.request.params.seed, 1);
    assert.equal(given.request.seedFrom, undefined);
    // Nothing to take: no replacement, or an old name without a seed.
    for (const other of [job(null, false), job(undefined, false), job({ seed: null }, false), job({}, false)]) {
        replace.adoptSeed(other);
        assert.equal(other.request.params.seed, 1);
        assert.equal(other.request.seedFrom, undefined);
    }
    // A seed of zero is a seed.
    const zero = job({ seed: 0 }, false);
    replace.adoptSeed(zero);
    assert.equal(zero.request.params.seed, 0);
});

test('applyDefaults: the old group\'s mask, and for a body part the common Skin that held the old folder', () => {
    const none = { request: { layout: { skin: true } } };
    assert.deepEqual(replace.applyDefaults(none, undefined, undefined, undefined), { maskSource: undefined, skinGroupId: undefined, seedChangeConfirmed: undefined });
    assert.deepEqual(replace.applyDefaults(none, { kind: 'selection' }, 9, false), { maskSource: { kind: 'selection' }, skinGroupId: 9, seedChangeConfirmed: false }, 'no replacement: nothing is changed');

    const areolas = { ...jobOf('areolas'), replaces: { id: 41, parentId: 7, inCommonSkin: true } };
    assert.deepEqual(replace.applyDefaults(areolas, undefined, undefined),
        { maskSource: { kind: 'layer_mask', layer_id: 41, fromReplaced: true }, skinGroupId: undefined, seedChangeConfirmed: undefined },
        'an Areolas job is not a body part: no group is chosen for it');
    assert.deepEqual(replace.applyDefaults(areolas, { kind: 'selection' }, undefined).maskSource, { kind: 'selection' }, 'a mask the agent passed wins');
    assert.deepEqual(replace.applyDefaults(areolas, { kind: 'layer_mask', layer_id: 5 }, undefined).maskSource, { kind: 'layer_mask', layer_id: 5 });

    const part = { ...jobOf('part'), replaces: { id: 41, parentId: 7, inCommonSkin: true } };
    assert.deepEqual(replace.applyDefaults(part, undefined, undefined), { maskSource: { kind: 'layer_mask', layer_id: 41, fromReplaced: true }, skinGroupId: 7, seedChangeConfirmed: undefined });
    assert.equal(replace.applyDefaults(part, undefined, null).skinGroupId, 7);
    assert.equal(replace.applyDefaults(part, undefined, 12).skinGroupId, 12, 'a group the agent named wins');
    const atRoot = { ...jobOf('part'), replaces: { id: 41, parentId: null, inCommonSkin: false } };
    assert.equal(replace.applyDefaults(atRoot, undefined, undefined).skinGroupId, undefined, 'a folder at the root has no group to go back to');
    // A folder inside some other group, such as a masked group of the person's, is not sent back there.
    const inOther = { ...jobOf('part'), replaces: { id: 41, parentId: 9, inCommonSkin: false } };
    assert.equal(replace.applyDefaults(inOther, undefined, undefined).skinGroupId, undefined);
    assert.equal(replace.applyDefaults(inOther, undefined, 12).skinGroupId, 12);
});

test('applyDefaults: a seed kept from a folder of the same common Skin needs no confirmation, any other seed does', () => {
    const kept = request => ({ ...jobOf('part'), replaces: { id: 41, parentId: 7, inCommonSkin: true }, request: { ...jobOf('part').request, ...request } });
    // Seed kept from the replaced folder, placed into the Skin it lay in: confirmed by default.
    assert.equal(replace.applyDefaults(kept({ seedFrom: 'replaced group' }), undefined, undefined).seedChangeConfirmed, true);
    assert.equal(replace.applyDefaults(kept({ seedFrom: 'replaced group' }), undefined, 7).seedChangeConfirmed, true, 'the same Skin named by the agent');
    // The agent chose the seed: no default.
    assert.equal(replace.applyDefaults(kept({}), undefined, undefined).seedChangeConfirmed, undefined);
    assert.equal(replace.applyDefaults(kept({ seedFrom: 'request' }), undefined, undefined).seedChangeConfirmed, undefined);
    // Placed into another Skin than the old folder lay in: the seed was never confirmed there.
    assert.equal(replace.applyDefaults(kept({ seedFrom: 'replaced group' }), undefined, 12).seedChangeConfirmed, undefined);
    // The agent's own answer is kept either way.
    assert.equal(replace.applyDefaults(kept({ seedFrom: 'replaced group' }), undefined, undefined, false).seedChangeConfirmed, false);
    assert.equal(replace.applyDefaults(kept({}), undefined, undefined, true).seedChangeConfirmed, true);
    // A folder that did not lie in a common Skin has no Skin to confirm a seed in.
    const root = { ...kept({ seedFrom: 'replaced group' }), replaces: { id: 41, parentId: null, inCommonSkin: false } };
    assert.equal(replace.applyDefaults(root, undefined, undefined).seedChangeConfirmed, undefined);
});

test('expectation, describe and the texts: what the script expects and what the agent reads', () => {
    const job = { ...jobOf('areolas'), replaces: { id: 41, name: 'Areolas [skt-01] seed 6', seed: 6, parentId: null } };
    job.request.layout.components = [
        { formulaName: 'Areola Formula 1', layerName: 'Nipple' }, { formulaName: 'Areola Formula 1', layerName: 'Areola Skin' },
        { formulaName: 'Areola Formula 2', layerName: 'Nipple' }, { formulaName: 'Areola Formula 2', layerName: 'Areola Skin' }
    ];
    const expected = replace.expectation(job, 'Face Map');
    assert.equal(expected.id, 41);
    assert.equal(expected.name, 'Areolas [skt-01] seed 6');
    assert.equal(expected.faceMap, 'Face Map');
    assert.deepEqual([...expected.helperGroups].sort(), ['Areola Formula 1', 'Areola Formula 2'], 'each group name once');
    assert.deepEqual([...expected.helperLayers].sort(), ['Areola Skin', 'Nipple'], 'each layer name once');
    assert.equal(replace.expectation(jobOf('areolas'), 'Face Map'), null);
    assert.equal(expected.inPlace, true, 'an areola-only redo overwrites the existing layers');
    assert.equal(replace.describe(jobOf('areolas')), null);
    assert.deepEqual(replace.describe(job), {
        group_id: 41, group: 'Areolas [skt-01] seed 6', seed_kept: false, in_place: true, layers_kept: true
    });
    job.request.seedFrom = 'replaced group';
    assert.equal(replace.describe(job).seed_kept, true);
    assert.equal(replace.readyText(jobOf('areolas')), '');
    assert.match(replace.readyText(job), /Areolas \[skt-01\] seed 6/);
    assert.match(replace.readyText(job), /updates the pixels of the existing Nipple, Areola Tubercles and Areola Skin/);
    assert.match(replace.readyText(job), /Their layer IDs stay/);
    assert.doesNotMatch(replace.readyText(job), /replaces that group/);
    assert.equal(replace.appliedText(jobOf('areolas')), '');

    // A Skin group and a body-part folder keep the create-and-delete sentence. The areola
    // flag must not leak into those jobs just because the same helper builds the text.
    const skin = { ...jobOf('skin'), replaces: { id: 9, name: 'Skin [skt-01] seed 6', seed: 6, parentId: null } };
    skin.request.layout.components = [
        { formulaName: 'Formula 1', layerName: 'Pores' }, { formulaName: 'Formula 2', layerName: 'Furrows' }
    ];
    assert.equal(replace.expectation(skin, 'Face Map').inPlace, false);
    assert.match(replace.readyText(skin), /apply replaces that group; its mask is reused when mask_source is left out/);
    assert.deepEqual(replace.describe(skin), { group_id: 9, group: 'Skin [skt-01] seed 6', seed_kept: false });
    const part = { ...jobOf('part'), replaces: { id: 3, name: 'Chest [skt-01] seed 1', seed: 1, parentId: null } };
    assert.equal(replace.areolaLayersInPlace(part), false);
    assert.equal(replace.describe(part).in_place, undefined);
    assert.match(replace.readyText(part), /replaces that group/);
});

test('appliedText: says "in place" only when the group was placed, and why nothing was replaced', () => {
    const textOf = (replaced, seedFrom) => replace.appliedText({
        request: { params: { seed: 7 }, ...(seedFrom ? { seedFrom } : {}) }, apply: { structure: { replaced } }
    });
    const base = { id: 41, name: 'Areolas [skt-01] seed 7', found: true, placed: true, deleted: true, hidden: false, carried: { groups: 2, layers: 6, mask: false } };
    assert.match(textOf(base, 'replaced group'), /replaced "Areolas \[skt-01\] seed 7" in place with its seed 7 and deleted it\./);
    assert.match(textOf(base), /replaced "Areolas \[skt-01\] seed 7" in place and deleted it/);
    assert.match(textOf(base), /visibility, opacity and mask settings chosen there carry over/);
    const unplaced = textOf({ ...base, placed: false });
    assert.match(unplaced, /replaced "Areolas \[skt-01\] seed 7" and deleted it/);
    assert.doesNotMatch(unplaced, /in place/);
    // A carry-over that failed is said, not claimed.
    const failed = textOf({ ...base, carried: { groups: 0, layers: 0, mask: false, error: 'layer is locked' } });
    assert.match(failed, /Carrying over the settings chosen there failed: layer is locked/);
    assert.doesNotMatch(failed, /carry over\./);
    // Kept and hidden, with what is not Helper's.
    const kept = textOf({ ...base, deleted: false, hidden: true, otherLayers: ['Areola Formula 2 / My dodge', 'Notes'] });
    assert.match(kept, /kept, hidden, because it also holds layers Helper did not write \(Areola Formula 2 \/ My dodge, Notes\)/);
    assert.match(textOf({ ...base, deleted: false, hidden: false }), /could not be deleted or hidden/);
    // Nothing was replaced, and the reason.
    const none = (reason, extra = {}) => textOf({ id: 41, name: 'Areolas [skt-01] seed 7', found: false, reason, placed: false, deleted: false, hidden: false, ...extra });
    assert.match(none('missing'), /"Areolas \[skt-01\] seed 7" was no longer in the document, so nothing was replaced/);
    assert.match(none('renamed'), /had been renamed, so nothing was replaced/);
    assert.match(none('stencil_moved'), /no longer held the stencil, so nothing was replaced/);
    assert.match(none('something else'), /was not found, so nothing was replaced/);
    // The areola overwrite says the old layers stayed. It does not say the group was deleted.
    const keptLayers = textOf({ ...base, placed: false, deleted: false, hidden: false, inPlace: true, layersKept: true }, 'replaced group');
    assert.match(keptLayers, /Updated the pixels of the existing Nipple, Areola Tubercles and Areola Skin layers in "Areolas \[skt-01\] seed 7"/);
    assert.match(keptLayers, /Their layer IDs are unchanged/);
    assert.match(keptLayers, /The old groups were not deleted or moved/);
    assert.match(keptLayers, /The pattern keeps that group's seed 7/);
    assert.doesNotMatch(keptLayers, /deleted it/);
    assert.doesNotMatch(textOf({ ...base, placed: false, deleted: false, hidden: false, inPlace: true }), /The pattern keeps/);
});

// ---- 2. Scenarios ---------------------------------------------------------------------------------------

const missing = support.missingAllBinariesReason();
const run = { skip: missing };
const PATIENT = { responseBudgetMs: 120_000 };
const RECT = { x: 20, y: 60, width: 360, height: 180 };
const SKIN_RECT = { x: 40, y: 100, width: 320, height: 100 };
const TOOL = 'ps_skin_texture_areola_stencil';

const FIRST_SIDES = [
    { color: BLUE, center: [100, 150], radii: [45, 32], angleDeg: 6, fade: 5 },
    { color: YELLOW, center: [102, 151], radii: [9, 9] },
    { color: BLUE, center: [290, 150], radii: [42, 30], angleDeg: -6, fade: 5 },
    { color: YELLOW, center: [288, 151], radii: [8, 8] }
];
// What the person corrects: a larger left areola, the right nipple moved, a different right oval.
const CORRECTED_SIDES = [
    { color: BLUE, center: [104, 148], radii: [56, 38], angleDeg: 0, fade: 5 },
    { color: YELLOW, center: [108, 149], radii: [11, 11] },
    { color: BLUE, center: [286, 156], radii: [36, 26], angleDeg: 10, fade: 5 },
    { color: YELLOW, center: [282, 157], radii: [7, 7] }
];

function sceneDocument(extra = {}) {
    return {
        width: 400, height: 300, hasSelection: true, selection: { x: 20, y: 60, width: 360, height: 180 },
        activeLayerName: 'Skin photo',
        layerTree: [
            { name: 'Retouch', kind: 'group', children: [{ name: 'Skin photo', kind: 'pixel' }, { name: 'Dodge', kind: 'pixel' }] },
            { name: 'Background', kind: 'pixel', isBackgroundLayer: true }
        ],
        ...extra
    };
}

let counter = 0;
const requestId = () => `redo-${++counter}`;

/** Start a job and wait for the ready status. Defaults to the Areolas recipe on the stencil. */
async function startReady(harness, taskId, layerId, extra = {}) {
    const start = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: requestId(), recipe: 'areola_v1', rect: RECT, px_per_mm: 4,
        areola_mask: { layer_id: layerId }, ...extra
    });
    assert.equal(start.isError, false, start.text);
    const ready = await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
    return { jobId: start.json.job_id, ready };
}

async function applyJob(harness, taskId, jobId, extra = {}) {
    return harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: jobId, ...extra });
}

const indexOf = (fake, layer) => (layer.parent ? layer.parent.layers : fake.doc.layers).indexOf(layer);

/** FNV-1a of a pixel or mask buffer. Tests compare this instead of printing the buffer. */
function checksum(data) {
    let hash = 2166136261;
    for (let i = 0; i < data.length; i++) {
        hash ^= data[i];
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

/** The first write: an Areolas job on a fresh stencil with a seed of 7. Returns what the scenarios need. */
async function firstAreolaWrite(harness, { seed = 7, sides = FIRST_SIDES, extra = {} } = {}) {
    const { fake } = harness;
    const stencil = await addStencil(fake, { shapes: sides });
    const taskId = await harness.startTask();
    const { jobId } = await startReady(harness, taskId, stencil.id, { params: { seed }, ...extra });
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const group = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    assert.equal(group.name, `Areolas [${jobId}] seed ${seed}`);
    assert.equal(stencil.parent, group, 'the stencil lies hidden in the group the write made');
    return { stencil, taskId, jobId, group, applied };
}

test('replace: areolas redone in place after the person corrected the stencil and the visibility', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const oldBounds = old.layers.find(layer => layer.kind === 'group').layers[0].bounds;

    // The person looks at the result: corrects the stencil, hides Formula 1 and shows Formula 2,
    // changes some opacities, and puts a note above the group.
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const [formula1, formula2] = old.layers.filter(layer => layer.kind === 'group');
    assert.deepEqual([formula1.name, formula2.name], ['Areola Formula 1', 'Areola Formula 2']);
    formula1.visible = false;
    formula2.visible = true;
    formula2.opacity = 40;
    formula2.layers[0].opacity = 30;
    formula1.layers[2].visible = false;
    old.opacity = 70;
    const note = await addStencil(fake, { name: 'Note' });
    // A Face Map the person added stays. The overwrite does not treat it as a reason to
    // delete the group, and it does not move the stencil back to the top.
    const faceMap = await addStencil(fake, { name: 'Face Map', parent: old });
    const oldParent = old.parent, oldIndex = indexOf(fake, old);
    assert.equal(oldIndex, 1);
    const stepsBefore = fake.state.historySteps.length;
    const orderBefore = old.layers.map(layer => layer.id);
    const formulaIds = old.layers.filter(layer => layer.kind === 'group').map(layer => layer.id);

    const { jobId, ready } = await startReady(harness, taskId, stencil.id);
    assert.deepEqual(ready.replaces, {
        group_id: old.id, group: old.name, seed_kept: true, in_place: true, layers_kept: true
    });
    assert.equal(ready.seed_source, 'kept from the group this job replaces');
    assert.equal(ready.recipe_params.seed, 7);
    assert.match(ready.next_step, /updates the pixels of the existing Nipple, Areola Tubercles and Areola Skin/);
    assert.match(ready.next_step, /Their layer IDs stay/);
    assert.doesNotMatch(ready.next_step, /replaces that group/);
    assert.doesNotMatch(ready.next_step, /and mask_source \(/, 'nothing more is asked of the agent');

    const captured = support.captureExchangeFiles(fake, harness.dataFolder);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.isError, false, applied.text);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { structure } = applied.json.apply;
    const fresh = fake.findLayerById(structure.mainGroup.id);
    // The group keeps the name of the first job. Renaming it would be a user-visible change,
    // and the next new job still finds the group because the stencil is still inside it.
    assert.equal(fresh, old, 'the same group object');
    assert.equal(fresh.name, old.name);
    assert.equal(fresh.parent, oldParent);
    assert.equal(indexOf(fake, fresh), oldIndex, 'same place in the Layers panel');
    assert.deepEqual(fresh.layers.map(layer => layer.id), orderBefore, 'child order is unchanged');
    assert.deepEqual(fresh.layers.filter(layer => layer.kind === 'group').map(layer => layer.id), formulaIds);
    assert.equal(structure.replaced.found, true);
    assert.equal(structure.replaced.deleted, false);
    assert.equal(structure.replaced.placed, false);
    assert.equal(structure.replaced.hidden, false);
    assert.equal(structure.replaced.inPlace, true);
    assert.equal(structure.replaced.layersKept, true);
    assert.equal(structure.replaced.name, old.name);
    assert.equal(fake.doc.layers.filter(layer => layer.name.startsWith('Areolas [')).length, 1);
    assert.equal(note.parent, null, 'a layer the person added beside the group stays there');
    assert.equal(faceMap.parent, fresh, 'the Face Map the person added stays in the group');

    // The stencil was already inside the group. The overwrite hides it again and does not move it.
    assert.equal(stencil.parent, fresh);
    assert.equal(stencil.visible, false);
    assert.deepEqual(structure.stencil, { id: stencil.id, name: stencil.name, inGroup: fresh.id, visible: false });

    // What the person chose is still on the same layers, not copied onto new ones.
    const [freshFormula1, freshFormula2] = fresh.layers.filter(layer => layer.kind === 'group');
    assert.deepEqual([freshFormula1.name, freshFormula2.name], ['Areola Formula 1', 'Areola Formula 2']);
    assert.equal(freshFormula1.visible, false);
    assert.equal(freshFormula2.visible, true);
    assert.equal(freshFormula2.opacity, 40);
    assert.equal(freshFormula2.layers[0].opacity, 30);
    assert.equal(freshFormula1.layers[2].visible, false);
    assert.equal(freshFormula1.layers[0].visible, true, 'a layer the person did not touch stays as it is');
    assert.equal(fresh.opacity, 70);
    assert.equal(structure.replaced.carried, null, 'settings are not copied: the layers are the old ones');
    assert.deepEqual(structure.subgroups.map(item => item.visible), [false, true], 'the answer reports the visibility that is on the groups');

    // One History step for the whole redo, and the text says the old layers stayed.
    assert.equal(fake.state.historySteps.length, stepsBefore + 1);
    assert.match(applied.json.next_step, /Updated the pixels of the existing Nipple, Areola Tubercles and Areola Skin/);
    assert.match(applied.json.next_step, /Their layer IDs are unchanged/);
    assert.match(applied.json.next_step, /The old groups were not deleted or moved/);
    assert.match(applied.json.next_step, /The pattern keeps that group's seed 7/);
    assert.match(applied.json.next_step, /stays inside the same group, hidden/);
    assert.doesNotMatch(applied.json.next_step, /deleted it/);
    assert.doesNotMatch(applied.json.next_step, /hidden inside the new group/);
    // The person's choice of visible variant is theirs: the text says so, and the status agrees with the layers.
    assert.match(applied.json.next_step, /"Areola Formula 1" \(hidden\), "Areola Formula 2" \(visible\)/);
    assert.match(applied.json.next_step, /Their visibility is what the person had chosen; leave it as it is/);
    assert.doesNotMatch(applied.json.next_step, /Leave "Areola Formula \d" visible and the other areola group hidden/);
    const status = await harness.call('ps_skin_texture_status', { task_id: taskId, job_id: jobId });
    assert.deepEqual(status.json.areolas.variants.map(variant => variant.visible), [freshFormula1.visible, freshFormula2.visible]);
    assert.deepEqual(status.json.areolas.variants.map(variant => variant.visible), [false, true]);

    // The new texture follows the corrected stencil, not the first one.
    const newBounds = alphaBounds(stencil.pixels);
    assert.notDeepEqual(newBounds, alphaBounds(paintShapes(FIRST_SIDES)));
    for (const layer of [...freshFormula1.layers, ...freshFormula2.layers]) {
        assert.deepEqual(layer.bounds, { left: newBounds.x, top: newBounds.y, right: newBounds.x + newBounds.width, bottom: newBounds.y + newBounds.height });
    }
    assert.notDeepEqual(freshFormula1.layers[0].bounds, oldBounds, 'a region that is not the old one');
    const paint = stencil.pixels;
    let drawn = 0;
    for (const [key, { header, payload }] of captured) {
        for (let i = 0; i < payload.length; i++) {
            if (payload[i] === 128) continue;
            const x = header.rect.x + i % header.rect.width, y = header.rect.y + Math.floor(i / header.rect.width);
            const p = ((y - paint.top) * paint.width + x - paint.left) * 4 + 3;
            assert.ok(paint.data[p] > 0, `${key} draws outside the corrected stencil at ${x},${y}`);
            drawn++;
        }
    }
    assert.ok(drawn > 500, 'the new texture is there');
    // A second apply of the same job writes nothing more.
    const again = await applyJob(harness, taskId, jobId);
    assert.equal(again.json.phase, 'applied');
    assert.equal(fake.state.historySteps.length, stepsBefore + 1);
});

test('replace: layers the person added inside an Areolas folder stay, and the formula pixels are updated', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const mine = await addStencil(fake, { name: 'My retouch', parent: old });
    const keep = await addStencil(fake, { name: 'Second of mine', parent: old });
    const order = old.layers.map(layer => layer.id);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { structure } = applied.json.apply;
    const fresh = fake.findLayerById(structure.mainGroup.id);
    assert.equal(fresh, old, 'no second Areolas group');
    assert.equal(structure.replaced.inPlace, true);
    assert.equal(structure.replaced.deleted, false);
    assert.equal(structure.replaced.hidden, false);
    assert.equal(structure.replaced.otherLayers, undefined);
    assert.equal(old.visible, true, 'the group is not hidden to protect the extra layers');
    assert.equal(old.name.endsWith('[not deleted: holds layers Helper did not write]'), false);
    assert.equal(mine.parent, old, 'the person\'s layers were not touched');
    assert.equal(keep.parent, old);
    assert.deepEqual(old.layers.map(layer => layer.id), order);
    assert.equal(stencil.parent, old);
    assert.equal(fake.doc.layers.filter(layer => layer.name.startsWith('Areolas [')).length, 1);
    const region = alphaBounds(stencil.pixels);
    const nipple = old.layers.find(layer => layer.name === 'Areola Formula 1').layers.find(layer => layer.name === 'Nipple');
    assert.deepEqual(nipple.bounds, { left: region.x, top: region.y, right: region.x + region.width, bottom: region.y + region.height });
    assert.match(applied.json.next_step, /Updated the pixels of the existing Nipple/);
    assert.doesNotMatch(applied.json.next_step, /kept, hidden/);
});

test('replace: the old group renamed or deleted between start and apply: areola_v1 writes normally, nothing is replaced', run, async t => {
    for (const how of ['renamed', 'deleted']) {
        const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
        const { fake } = harness;
        const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
        stencil.pixels = paintShapes(CORRECTED_SIDES);
        const { jobId, ready } = await startReady(harness, taskId, stencil.id);
        assert.equal(ready.replaces.group_id, old.id);
        const oldName = old.name;
        if (how === 'renamed') old.name = 'Areolas, my version';
        else {
            // The person deletes the group with its contents (Photoshop's "Group and Contents").
            // Layer.delete() of a group alone would leave its children in its place.
            const removeTree = async group => {
                for (const child of Array.from(group.layers || []).reverse()) {
                    if (child.layers) await removeTree(child);
                    else await child.delete();
                }
                await group.delete();
            };
            await removeTree(old);
        }
        const steps = fake.state.historySteps.length;
        const applied = await applyJob(harness, taskId, jobId);
        assert.equal(applied.json.phase, 'applied', `${how}: ${applied.text}`);
        const { structure } = applied.json.apply;
        assert.equal(structure.replaced.found, false, how);
        assert.equal(structure.replaced.name, oldName);
        assert.equal(structure.replaced.deleted, false);
        assert.equal(structure.replaced.placed, false);
        assert.equal(fake.state.historySteps.length, steps + 1);
        const fresh = fake.findLayerById(structure.mainGroup.id);
        assert.equal(fresh.name, `Areolas [${jobId}] seed 7`, 'the seed was kept when the job started');
        assert.equal(structure.replaced.reason, how === 'renamed' ? 'renamed' : 'missing');
        assert.match(applied.json.next_step, how === 'renamed'
            ? /had been renamed, so nothing was replaced/ : /was no longer in the document, so nothing was replaced/);
        if (how === 'renamed') {
            assert.equal(fake.findLayerById(old.id), old, 'a group the person renamed is theirs and stays');
            assert.equal(old.name, 'Areolas, my version');
            assert.equal(fresh.layers[0], stencil, 'the stencil still moved into the new group');
        } else {
            assert.equal(structure.stencil, undefined, 'the stencil went with the deleted group');
        }
        assert.equal(fresh.layers.filter(layer => layer.kind === 'group').length, 2, 'the texture is written');
    }
});

/** A root skin_v2 job with areolas, written once with the document selection as its mask. */
async function firstSkinWrite(harness, { seed = 3, extra = {} } = {}) {
    const { fake } = harness;
    const stencil = await addStencil(fake, { shapes: FIRST_SIDES });
    const taskId = await harness.startTask();
    const { jobId } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT, params: { seed }, ...extra });
    const applied = await applyJob(harness, taskId, jobId, { mask_source: { kind: 'selection' } });
    assert.equal(applied.json.phase, 'applied', applied.text);
    const group = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    assert.equal(group.name, `Skin [${jobId}] seed ${seed}`);
    return { stencil, taskId, jobId, group, applied };
}

/** The mask of a fake group as a function of the canvas pixel (inside the written patch, or the colour outside it). */
function maskOf(layer, width = 400, height = 300) {
    if (!layer.mask) return null;
    const { bounds: b, data, outside } = layer.mask;
    const values = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const inside = x >= b.left && y >= b.top && x < b.right && y < b.bottom;
            values[y * width + x] = inside ? data[(y - b.top) * (b.right - b.left) + x - b.left] : (outside ?? 255);
        }
    }
    return values;
}

/** Compare two canvas-sized masks without printing their pixel arrays when they differ. */
function assertSameMask(actual, expected, message) {
    assert.ok(actual && expected, `${message}: a mask is missing`);
    assert.equal(actual.length, expected.length, `${message}: size`);
    const at = actual.findIndex((value, i) => value !== expected[i]);
    assert.equal(at, -1, `${message}: first different pixel ${at % 400},${Math.floor(at / 400)} (${actual[at]} instead of ${expected[at]})`);
}

test('replace: a root skin_v2 job with areolas is replaced with the old group\'s mask, no mask_source needed', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstSkinWrite(harness);
    assert.ok(old.mask, 'the first write put the selection mask on the group');
    const oldMask = maskOf(old);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const oldIndex = indexOf(fake, old);
    const { jobId, ready } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    assert.equal(ready.replaces.group_id, old.id);
    assert.equal(ready.seed_source, 'kept from the group this job replaces');
    assert.match(ready.next_step, /apply replaces that group; its mask is reused when mask_source is left out/);
    assert.doesNotMatch(ready.next_step, /and mask_source \(/, 'the agent is not asked for a mask');
    const steps = fake.state.historySteps.length;
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    assert.equal(fresh.name, `Skin [${jobId}] seed 3`);
    assert.equal(fake.findLayerById(old.id), null);
    assert.equal(indexOf(fake, fresh), oldIndex);
    assert.equal(fresh.layers[0], stencil);
    assertSameMask(maskOf(fresh), oldMask, 'the old group\'s mask is the new group\'s mask');
    assert.match(applied.json.next_step, /The outer group has the mask of the group it replaced/);
    assert.deepEqual(fresh.layers.slice(1).map(layer => layer.name), ['Areola Formula 1', 'Areola Formula 2', 'Formula 1', 'Formula 2']);
    assert.equal(fake.state.historySteps.length, steps + 1);
    assert.equal(applied.json.apply.structure.replaced.deleted, true);
});

test('replace: a skin job whose old group is gone is refused with REPLACED_GROUP_MISSING when no mask_source is passed, and nothing changes', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstSkinWrite(harness);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    old.name = 'Skin, redone by hand';
    const before = support.snapshotLayerTree(fake.doc.layers);
    const steps = fake.state.historySteps.length;
    const refused = await applyJob(harness, taskId, jobId);
    assert.equal(refused.isError, true, refused.text);
    assert.equal(refused.json.apply.code, 'REPLACED_GROUP_MISSING', refused.text);
    assert.equal(refused.json.apply.state, 'not_applied');
    assert.match(refused.json.apply.message, /Pass mask_source/);
    assert.match(refused.json.apply.message, /Nothing was changed/);
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), before, 'not one layer changed');
    assert.equal(fake.state.historySteps.length, steps);
    assert.equal(stencil.parent, old, 'the stencil is where it was');
    // A new job on the same stencil no longer finds its group: it is a normal write that needs a mask_source.
    const fresh = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    assert.equal(fresh.ready.replaces, undefined);
    const written = await applyJob(harness, taskId, fresh.jobId, { mask_source: { kind: 'selection' } });
    assert.equal(written.json.phase, 'applied', written.text);
    assert.equal(fake.findLayerById(old.id), old, 'the renamed group stays');
});

// The refusal says "Pass mask_source", like NO_LAYER_MASK or SEED_MISMATCH: REPLACED_GROUP_MISSING
// is a retryable refusal, so the same job can be applied again with a mask_source.
test('replace: after REPLACED_GROUP_MISSING the same job can be applied again with a mask_source', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { stencil, taskId, group: old } = await firstSkinWrite(harness);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    old.name = 'Skin, redone by hand';
    const refused = await applyJob(harness, taskId, jobId);
    assert.equal(refused.json.apply.retryable, true);
    assert.equal(refused.json.phase, 'ready');
    const written = await applyJob(harness, taskId, jobId, { mask_source: { kind: 'selection' } });
    assert.equal(written.json.phase, 'applied', written.text);
});

test('replace: an Areolas folder inside the common Skin is replaced in the same Skin, at the same place, without skin_group_id', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const taskId = await harness.startTask();
    const guide = await harness.call('ps_skin_texture_body_parts', { task_id: taskId });
    assert.equal(guide.isError, false, guide.text);
    // A neck folder creates the common Skin (seed 3), then the Areolas folder goes into it.
    const neck = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: requestId(), rect: { x: 150, y: 20, width: 80, height: 50 },
        px_per_mm: 4, body_part: 'neck', params: { seed: 3 } });
    assert.equal(neck.isError, false, neck.text);
    await harness.waitForPhase(taskId, neck.json.job_id, ['ready', 'failed']);
    const neckDone = await applyJob(harness, taskId, neck.json.job_id, { mask_source: { kind: 'selection' } });
    assert.equal(neckDone.json.phase, 'applied', neckDone.text);
    const skinId = neckDone.json.apply.structure.skinGroup.id;
    const skin = fake.findLayerById(skinId);

    const stencil = await addStencil(fake, { shapes: FIRST_SIDES });
    const first = await startReady(harness, taskId, stencil.id, { params: { seed: 3 } });
    const written = await applyJob(harness, taskId, first.jobId, { skin_group_id: skinId });
    assert.equal(written.json.phase, 'applied', written.text);
    const old = fake.findLayerById(written.json.apply.structure.mainGroup.id);
    assert.equal(old.parent, skin);
    assert.equal(stencil.parent, old);

    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const siblingsBefore = skin.layers.map(layer => layer.id);
    const oldIndex = skin.layers.indexOf(old);
    const second = await startReady(harness, taskId, stencil.id);
    assert.equal(second.ready.seed_source, 'kept from the group this job replaces');
    const redone = await applyJob(harness, taskId, second.jobId);
    assert.equal(redone.json.phase, 'applied', redone.text);
    const fresh = fake.findLayerById(redone.json.apply.structure.mainGroup.id);
    assert.equal(fresh, old, 'the Areolas folder is updated, not replaced');
    assert.equal(fresh.parent, skin, 'the same Skin');
    assert.equal(skin.layers.indexOf(fresh), oldIndex, 'the same place inside it');
    assert.deepEqual(skin.layers.map(layer => layer.id), siblingsBefore, 'the neck folder stays, and the Areolas folder is not removed');
    assert.equal(fake.doc.layers.filter(layer => layer.name.startsWith('Skin seed')).length, 1);
    assert.equal(stencil.parent, fresh);
    assert.equal(redone.json.apply.structure.replaced.inPlace, true);
    assert.equal(redone.json.apply.structure.replaced.deleted, false);
    assert.equal(redone.json.apply.structure.skinGroup, undefined, 'no skin_group_id was passed, so the answer names no common group');
});

test('replace: a body part folder is redone with its mask, in its common Skin, with its seed', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const taskId = await harness.startTask();
    const guide = await harness.call('ps_skin_texture_body_parts', { task_id: taskId });
    assert.equal(guide.isError, false, guide.text);
    const stencil = await addStencil(fake, { shapes: FIRST_SIDES });
    const chestRect = { x: 60, y: 110, width: 280, height: 80 };
    const startChest = async extra => {
        const start = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: requestId(), rect: chestRect, px_per_mm: 4,
            body_part: 'chest', areola_mask: { layer_id: stencil.id }, ...extra });
        assert.equal(start.isError, false, start.text);
        const ready = await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
        assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
        return { jobId: start.json.job_id, ready };
    };
    const first = await startChest({ params: { seed: 5 } });
    const written = await applyJob(harness, taskId, first.jobId, { mask_source: { kind: 'selection' } });
    assert.equal(written.json.phase, 'applied', written.text);
    const old = fake.findLayerById(written.json.apply.structure.mainGroup.id);
    const skin = fake.findLayerById(written.json.apply.structure.skinGroup.id);
    assert.match(old.name, /^Chest \[skt-[0-9a-f]+\] seed 5$/);
    assert.equal(skin.name, 'Skin seed 5');
    assert.equal(old.parent, skin);
    const oldMask = maskOf(old);
    assert.ok(oldMask);

    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const oldIndex = skin.layers.indexOf(old);
    const second = await startChest({});
    assert.equal(second.ready.seed_source, 'kept from the group this job replaces');
    assert.equal(second.ready.recipe_params.seed, 5);
    assert.equal(second.ready.replaces.group_id, old.id);
    const steps = fake.state.historySteps.length;
    // No mask_source and no skin_group_id: both come from the old folder.
    const redone = await applyJob(harness, taskId, second.jobId);
    assert.equal(redone.json.phase, 'applied', redone.text);
    assert.notEqual(redone.json.apply.code, 'SEED_MISMATCH');
    const fresh = fake.findLayerById(redone.json.apply.structure.mainGroup.id);
    assert.match(fresh.name, /^Chest \[skt-[0-9a-f]+\] seed 5$/);
    assert.equal(fresh.parent, skin, 'the same common Skin');
    assert.equal(redone.json.apply.structure.skinGroup.id, skin.id);
    assert.equal(redone.json.apply.structure.skinGroup.created, false);
    assert.equal(skin.layers.indexOf(fresh), oldIndex);
    assert.equal(fake.findLayerById(old.id), null);
    assertSameMask(maskOf(fresh), oldMask, 'the old folder\'s mask');
    assert.equal(fresh.layers[0], stencil);
    assert.equal(fake.doc.layers.filter(layer => layer.name.startsWith('Skin seed')).length, 1);
    assert.equal(fake.state.historySteps.length, steps + 1);
});

test('replace: a seed the agent names is used, and the group is still replaced', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, jobId: firstJobId, group: old } = await firstAreolaWrite(harness, { seed: 7 });
    const nipple = old.layers.find(layer => layer.name === 'Areola Formula 1').layers.find(layer => layer.name === 'Nipple');
    const beforePixels = checksum(nipple.pixels.data);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId, ready } = await startReady(harness, taskId, stencil.id, { params: { seed: 9 } });
    assert.equal(ready.seed_source, 'request');
    assert.equal(ready.recipe_params.seed, 9);
    assert.deepEqual(ready.replaces, {
        group_id: old.id, group: old.name, seed_kept: false, in_place: true, layers_kept: true
    });
    const captured = support.captureExchangeFiles(fake, harness.dataFolder);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    // The folder name is the person's setting from the first write. Seed 9 is in the pixels.
    assert.equal(fresh, old);
    assert.equal(fresh.name, `Areolas [${firstJobId}] seed 7`);
    assert.notEqual(checksum(nipple.pixels.data), beforePixels, 'the pixels are the new computation');
    const exchange = captured.get('areola_formula_1_nipple');
    assert.ok(exchange, 'the seed 9 job published its own nipple file');
    assert.equal(nipple.pixels.data.length, exchange.payload.length * 4);
    for (let k = 0; k < exchange.payload.length; k++) {
        if (nipple.pixels.data[k * 4] !== exchange.payload[k]) {
            assert.fail(`nipple byte ${k}: ${nipple.pixels.data[k * 4]} instead of the seed 9 payload ${exchange.payload[k]}`);
        }
    }
    assert.doesNotMatch(applied.json.next_step, /with its seed/);
    assert.doesNotMatch(applied.json.next_step, /deleted it/);
    assert.match(applied.json.next_step, /Updated the pixels of the existing Nipple/);
    assert.match(applied.json.next_step, /The old groups were not deleted or moved/);
});

/** A document whose stencil already lies in a group named as given, for the "no replacement" cases. */
function documentWithStencilIn(groupName) {
    const pixels = paintShapes(FIRST_SIDES);
    return sceneDocument({
        layerTree: [
            { name: groupName, kind: 'group', children: [{ name: 'stencil in a group', kind: 'pixel', pixels }] },
            { name: 'Background', kind: 'pixel', isBackgroundLayer: true }
        ],
        activeLayerName: 'Background'
    });
}

test('replace: a stencil in a Helper-named group of the same kind replaces it even when no job of this run made it', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: documentWithStencilIn('Areolas [skt-0123456789ab] seed 4') });
    const { fake } = harness;
    const stencil = fake.findLayerByName('stencil in a group');
    const old = stencil.parent;
    const taskId = await harness.startTask();
    const { jobId, ready } = await startReady(harness, taskId, stencil.id);
    assert.equal(ready.replaces.group, 'Areolas [skt-0123456789ab] seed 4');
    assert.equal(ready.recipe_params.seed, 4);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    assert.equal(fresh.name, `Areolas [${jobId}] seed 4`);
    assert.equal(fake.findLayerById(old.id), null, 'it held nothing but the stencil, which moved out');
    assert.equal(applied.json.apply.structure.mainGroup.hasUserMask, false, 'the old group had no mask: the new one has none, and that is no refusal');
});

test('replace: a stencil in a group of the person\'s, or in a Helper group of another kind, is a normal write', run, async t => {
    for (const [groupName, label] of [['Retouch', 'a person\'s group'], ['Areolas copy', 'a name that only looks like Helper\'s'],
        ['Skin [skt-0123456789ab] seed 4', 'a Helper group of another kind'], ['Chest [skt-0123456789ab] seed 4', 'a body part folder'],
        ['Areolas [skt-0123456789ab] seeds 4', 'a damaged Helper name']]) {
        const harness = makeHarness(t, { limits: PATIENT, document: documentWithStencilIn(groupName) });
        const { fake } = harness;
        const stencil = fake.findLayerByName('stencil in a group');
        const old = stencil.parent;
        const taskId = await harness.startTask();
        const { jobId, ready } = await startReady(harness, taskId, stencil.id);
        assert.equal(ready.replaces, undefined, label);
        assert.equal(ready.seed_source, 'chosen by Helper for this task', label);
        assert.equal(ready.recipe_params.seed, 1, `${label}: the harness default seed`);
        const applied = await applyJob(harness, taskId, jobId);
        assert.equal(applied.json.phase, 'applied', `${label}: ${applied.text}`);
        assert.equal(applied.json.apply.structure.replaced, undefined, label);
        assert.doesNotMatch(applied.json.next_step, /replaced/, label);
        assert.equal(fake.findLayerById(old.id), old, `${label}: the group stays`);
        assert.equal(old.name, groupName);
        assert.equal(old.visible, true, `${label}: and is not hidden`);
        assert.equal(fake.findLayerById(applied.json.apply.structure.mainGroup.id).layers[0], stencil, `${label}: the stencil still moves into the new group`);
    }
});

test('replace: a skin job does not replace an Areolas group, and an areola_v1 job does not replace a Skin group', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: documentWithStencilIn('Areolas [skt-0123456789ab] seed 4') });
    const stencil = harness.fake.findLayerByName('stencil in a group');
    const taskId = await harness.startTask();
    const { ready } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    assert.equal(ready.replaces, undefined, 'the default recipe writes "Skin", not "Areolas"');
    assert.equal(ready.recipe_id, 'skin_v2');
    assert.match(ready.next_step, /mask_source/, 'and still needs its mask');
});

test('replace: an areola redo does not move the stencil, so a layer that cannot move still keeps the group', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    // The overwrite never calls Layer.move on the stencil. A host that would refuse the
    // move must not hide or replace the group: the stencil is already where it belongs.
    fake.state.failMoveLayerIds.add(stencil.id);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { structure } = applied.json.apply;
    assert.deepEqual(structure.stencil, { id: stencil.id, name: stencil.name, inGroup: old.id, visible: false });
    assert.equal(stencil.parent, old, 'the stencil is still in the same group');
    assert.equal(structure.mainGroup.id, old.id);
    assert.equal(structure.replaced.inPlace, true);
    assert.equal(structure.replaced.deleted, false);
    assert.equal(structure.replaced.hidden, false);
    assert.equal(structure.replaced.otherLayers, undefined);
    assert.equal(old.visible, true);
    const region = alphaBounds(stencil.pixels);
    const nipple = old.layers.find(layer => layer.name === 'Areola Formula 1').layers.find(layer => layer.name === 'Nipple');
    assert.deepEqual(nipple.bounds, { left: region.x, top: region.y, right: region.x + region.width, bottom: region.y + region.height });
    assert.match(applied.json.next_step, /stays inside the same group, hidden/);
    assert.doesNotMatch(applied.json.next_step, /could not be moved/);
    assert.doesNotMatch(applied.json.next_step, /kept, hidden/);
});

test('replace: a mask the person added to the old Areolas folder is given to the new one; without a mask there is none', run, async t => {
    // With a mask.
    const withMask = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    {
        const { fake } = withMask;
        const { stencil, taskId, group: old } = await firstAreolaWrite(withMask);
        assert.equal(old.mask, null, 'the first write made no mask');
        const data = new Uint8Array(400 * 300);
        for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) data[y * 400 + x] = (x * 3 + y) % 256;
        old.mask = { width: 400, height: 300, data, bounds: { left: 0, top: 0, right: 400, bottom: 300 }, outside: 255 };
        stencil.pixels = paintShapes(CORRECTED_SIDES);
        const { jobId } = await startReady(withMask, taskId, stencil.id);
        const applied = await applyJob(withMask, taskId, jobId);
        assert.equal(applied.json.phase, 'applied', applied.text);
        const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
        assert.equal(applied.json.apply.structure.mainGroup.hasUserMask, true);
        assert.ok(fresh.mask, 'the new folder has a mask');
        // The mask reads as the person made it, over the whole canvas.
        const m = fresh.mask;
        const at = (x, y) => {
            const b = m.bounds;
            if (x < b.left || y < b.top || x >= b.right || y >= b.bottom) return m.outside;
            return m.data[(y - b.top) * (b.right - b.left) + x - b.left];
        };
        for (const [x, y] of [[0, 0], [100, 150], [399, 299], [250, 40], [60, 200]]) assert.equal(at(x, y), data[y * 400 + x], `mask at ${x},${y}`);
        assert.equal(fresh, old, 'the mask stays on the same group; it is not copied onto a new one');
        assert.match(applied.json.next_step, /The outer group keeps the mask it already had/);
        assert.doesNotMatch(applied.json.next_step, /mask of the group it replaced/);
    }
    // Without a mask.
    const without = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    {
        const { fake } = without;
        const { stencil, taskId, group: old } = await firstAreolaWrite(without);
        stencil.pixels = paintShapes(CORRECTED_SIDES);
        const { jobId } = await startReady(without, taskId, stencil.id);
        const applied = await applyJob(without, taskId, jobId);
        assert.equal(applied.isError, false, applied.text);
        assert.equal(applied.json.phase, 'applied', applied.text);
        assert.equal(applied.json.apply.structure.mainGroup.id, old.id);
        assert.equal(applied.json.apply.structure.mainGroup.hasUserMask, false);
        assert.equal(old.mask, null);
        assert.doesNotMatch(applied.json.next_step, /mask of the group it replaced/);
        assert.doesNotMatch(applied.json.next_step, /keeps the mask it already had/);
    }
});

test('replace: an Areolas folder redone with a mask the old one had, but the old one gone, is written without a mask', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    old.mask = { width: 400, height: 300, data: new Uint8Array(400 * 300).fill(200), bounds: { left: 0, top: 0, right: 400, bottom: 300 }, outside: 255 };
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    old.name = 'Areolas, mine';
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    assert.equal(applied.json.apply.structure.replaced.found, false);
    assert.equal(applied.json.apply.structure.mainGroup.hasUserMask, false, 'the mask of a group that is gone cannot be reused; an Areolas folder needs none');
});

test('replace: tools and the stencil tool still work on a stencil that lies in a Helper group', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, group: old } = await firstAreolaWrite(harness);
    const taskId = await harness.startTask();
    // The person reopens the stencil for painting: the tool shows it, in its group, without moving it.
    const answer = await harness.call(TOOL, { task_id: taskId, layer_id: stencil.id });
    assert.equal(answer.isError, false, answer.text);
    assert.equal(stencil.visible, true);
    assert.equal(stencil.parent, old);
    assert.equal(fake.findLayerById(old.id), old);
});

// ---- 3. The fixes after the second review --------------------------------------------------------------

test('replace: anything of the person\'s at any depth stays put while the formula pixels are updated', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const [formula1, formula2] = old.layers.filter(layer => layer.kind === 'group');
    const dodge = await addStencil(fake, { name: 'My dodge', parent: formula2 });
    const nested = await fake.doc.createLayerGroup({ name: 'Nested group' });
    await nested.move(formula1, fake.constants.ElementPlacement.PLACEINSIDE);
    // A pixel layer that only wears a formula group's name is not that group. The real
    // formula group is still unique, so the overwrite proceeds and this layer stays.
    const direct = await addStencil(fake, { name: 'Areola Formula 2', parent: old });
    const order = old.layers.map(layer => layer.id);
    const nameBefore = old.name;
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { replaced, mainGroup } = applied.json.apply.structure;
    assert.equal(mainGroup.id, old.id);
    assert.equal(replaced.inPlace, true);
    assert.equal(replaced.deleted, false);
    assert.equal(replaced.hidden, false);
    assert.equal(replaced.placed, false);
    assert.equal(replaced.otherLayers, undefined);
    assert.equal(fake.findLayerById(old.id), old);
    assert.equal(old.visible, true);
    assert.equal(old.name, nameBefore, 'the group is not renamed to explain a delete that did not happen');
    assert.equal(dodge.parent, formula2, 'the person\'s layer is where it was');
    assert.equal(nested.parent, formula1);
    assert.equal(direct.parent, old);
    assert.deepEqual(old.layers.map(layer => layer.id), order);
    assert.equal(fake.doc.layers.filter(layer => layer.name.startsWith('Areolas [')).length, 1);
    assert.doesNotMatch(applied.json.next_step, /layers Helper did not write/);
    assert.match(applied.json.next_step, /were not deleted or moved/);
    const region = alphaBounds(stencil.pixels);
    const nipple = formula1.layers.find(layer => layer.name === 'Nipple' && !layer.layers);
    assert.deepEqual(nipple.bounds, { left: region.x, top: region.y, right: region.x + region.width, bottom: region.y + region.height });
});

test('replace: a group named Nipple does not make the pixel Nipple ambiguous', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const formula2 = old.layers.filter(layer => layer.kind === 'group')[1];
    const pixel = formula2.layers.find(layer => layer.name === 'Nipple' && !layer.layers);
    const pixelId = pixel.id;
    const folder = await fake.doc.createLayerGroup({ name: 'Nipple' });
    await folder.move(formula2, fake.constants.ElementPlacement.PLACEINSIDE);
    const nameBefore = old.name;
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { replaced, mainGroup } = applied.json.apply.structure;
    assert.equal(mainGroup.id, old.id);
    assert.equal(replaced.inPlace, true);
    assert.equal(replaced.deleted, false);
    assert.equal(replaced.hidden, false);
    assert.equal(old.visible, true);
    assert.equal(old.name, nameBefore);
    assert.equal(folder.parent, formula2, 'the group that only shares the name stays');
    assert.equal(fake.findLayerById(pixelId), pixel);
    const region = alphaBounds(stencil.pixels);
    assert.deepEqual(pixel.bounds, { left: region.x, top: region.y, right: region.x + region.width, bottom: region.y + region.height });
    assert.equal(fake.doc.layers.filter(layer => layer.name.startsWith('Areolas [')).length, 1);
});

test('replace: two pixel layers named Nipple are ambiguous, so the old group is kept and a new one is written', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const formula2 = old.layers.filter(layer => layer.kind === 'group')[1];
    // Author's requirement of 3 December 2026: the person's layer is never deleted, whatever its name.
    // Two pixel layers of the formula's name: which one to overwrite is unknown, so this redo
    // falls back to a new group and keeps the old one.
    const mine = await addStencil(fake, { name: 'Nipple', parent: formula2 });
    mine.opacity = 100;
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { replaced } = applied.json.apply.structure;
    assert.equal(replaced.inPlace, undefined);
    assert.equal(replaced.deleted, false);
    assert.equal(replaced.hidden, true);
    assert.ok(replaced.otherLayers.includes('Areola Formula 2 / Nipple'), JSON.stringify(replaced.otherLayers));
    assert.equal(fake.findLayerById(mine.id), mine, 'the person\'s layer is still there');
    assert.equal(fake.findLayerById(old.id), old);
    // Author's decision of 3 December 2026: the kept group says in its name why it stayed.
    assert.equal(old.name, `${replaced.name} [not deleted: holds layers Helper did not write]`);
    assert.equal(replaced.renamed, old.name);
    assert.ok(applied.json.next_step.includes(`renamed "${old.name}"`), applied.json.next_step);
    // Two layers named "Nipple" in the old group: which one was Helper's is unknown, so the
    // new Nipple keeps Helper's own opacity instead of taking the person's 100 %.
    const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    assert.notEqual(fresh.id, old.id);
    const freshFormula2 = fresh.layers.find(layer => layer.name === 'Areola Formula 2');
    assert.equal(freshFormula2.layers.find(layer => layer.name === 'Nipple').opacity, 50);
});

test('replace: a second Face Map does not stop an areola overwrite', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const firstMap = await addStencil(fake, { name: 'Face Map', parent: old });
    const secondMap = await addStencil(fake, { name: 'Face Map', parent: old });
    secondMap.opacity = 100;
    const order = old.layers.map(layer => layer.id);
    const nameBefore = old.name;
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { replaced, mainGroup } = applied.json.apply.structure;
    assert.equal(mainGroup.id, old.id);
    assert.equal(replaced.inPlace, true);
    assert.equal(replaced.deleted, false);
    assert.equal(replaced.hidden, false);
    assert.equal(replaced.renamed, undefined);
    assert.equal(old.name, nameBefore);
    assert.equal(old.visible, true);
    assert.equal(firstMap.parent, old);
    assert.equal(secondMap.parent, old);
    assert.equal(secondMap.opacity, 100);
    assert.deepEqual(old.layers.map(layer => layer.id), order);
    assert.equal(fake.doc.layers.filter(layer => layer.name.startsWith('Areolas [')).length, 1);
    assert.match(applied.json.next_step, /were not deleted or moved/);
    assert.doesNotMatch(applied.json.next_step, /not deleted: holds layers/);
    assert.doesNotMatch(applied.json.next_step, /renamed "/);
});

test('replace: a skin redo after the person swapped the formulas reports the visibility they chose', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstSkinWrite(harness);
    const groups = old.layers.filter(layer => layer.kind === 'group');
    const byName = name => groups.find(group => group.name === name);
    // Show Formula 2 instead of Formula 1, show Areola Formula 2 instead of Areola Formula 1, and change an opacity.
    byName('Formula 1').visible = false;
    byName('Formula 2').visible = true;
    byName('Formula 2').opacity = 65;
    byName('Areola Formula 1').visible = false;
    byName('Areola Formula 2').visible = true;
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    const freshGroup = name => fresh.layers.find(layer => layer.name === name);
    assert.equal(freshGroup('Formula 1').visible, false);
    assert.equal(freshGroup('Formula 2').visible, true);
    assert.equal(freshGroup('Formula 2').opacity, 65);
    const text = applied.json.next_step;
    assert.match(text, /Skin contains "Formula 1" \(hidden\), "Formula 2" \(visible\), as the person had them/);
    assert.match(text, /"Areola Formula 1" \(hidden\), "Areola Formula 2" \(visible\)/);
    assert.doesNotMatch(text, /Leave Formula 1 visible/);
    assert.doesNotMatch(text, /visible Formula 1 \(Pores, Unevenness\) and hidden Formula 2/);
    assert.doesNotMatch(text, /50% opacity/);
    // The status says the same, from the answer of the write.
    const status = await harness.call('ps_skin_texture_status', { task_id: taskId, job_id: jobId });
    assert.deepEqual(status.json.areolas.variants.map(variant => [variant.label, variant.visible]), [['Areola Formula 1', false], ['Areola Formula 2', true]]);
});

test('replace: the density and feather of the old mask carry over instead of refusing', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstSkinWrite(harness);
    const oldMask = maskOf(old);
    old.layerMaskDensity = 70;
    old.layerMaskFeather = 4;
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.isError, false, applied.text);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    assert.equal(fresh.layerMaskDensity, 70);
    assert.equal(fresh.layerMaskFeather, 4);
    assert.equal(applied.json.apply.structure.replaced.carried.mask, true);
    assertSameMask(maskOf(fresh), oldMask, 'the pixels of the mask');
    assert.match(applied.json.next_step, /mask settings chosen there carry over/);
    // The same for an Areolas folder whose mask the person added.
    const second = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const first = await firstAreolaWrite(second);
    first.group.mask = { width: 400, height: 300, data: new Uint8Array(400 * 300).fill(180), bounds: { left: 0, top: 0, right: 400, bottom: 300 }, outside: 255 };
    first.group.layerMaskDensity = 55;
    first.group.layerMaskFeather = 2;
    first.stencil.pixels = paintShapes(CORRECTED_SIDES);
    const again = await startReady(second, first.taskId, first.stencil.id);
    const done = await applyJob(second, first.taskId, again.jobId);
    assert.equal(done.json.phase, 'applied', done.text);
    const folder = second.fake.findLayerById(done.json.apply.structure.mainGroup.id);
    assert.equal(folder.layerMaskDensity, 55);
    assert.equal(folder.layerMaskFeather, 2);
});

test('replace: a turned-off mask on the old group is refused (REPLACED_GROUP_MASK_OFF), retryable, and nothing changes', run, async t => {
    for (const kind of ['skin', 'areolas']) {
        const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
        const { fake } = harness;
        const written = kind === 'skin' ? await firstSkinWrite(harness) : await firstAreolaWrite(harness);
        const { stencil, taskId, group: old } = written;
        if (kind === 'areolas') old.mask = { width: 400, height: 300, data: new Uint8Array(400 * 300).fill(255), bounds: { left: 0, top: 0, right: 400, bottom: 300 }, outside: 255 };
        old._userMaskEnabled = false;
        stencil.pixels = paintShapes(CORRECTED_SIDES);
        const extra = kind === 'skin' ? { recipe: undefined, rect: SKIN_RECT } : {};
        const { jobId } = await startReady(harness, taskId, stencil.id, extra);
        const before = support.snapshotLayerTree(fake.doc.layers);
        const steps = fake.state.historySteps.length;
        const refused = await applyJob(harness, taskId, jobId);
        assert.equal(refused.isError, true, kind);
        assert.equal(refused.json.apply.code, 'REPLACED_GROUP_MASK_OFF', `${kind}: ${refused.text}`);
        assert.equal(refused.json.apply.retryable, true);
        assert.equal(refused.json.phase, 'ready', 'the job can be applied again');
        assert.match(refused.json.apply.message, new RegExp(old.name.replace(/[[\]]/g, '\\$&')));
        assert.match(refused.json.apply.message, /turned off/);
        assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), before, `${kind}: not one layer changed`);
        assert.equal(fake.state.historySteps.length, steps);
        assert.equal(stencil.parent, old);
        // With a mask_source the same job is written.
        const written2 = await applyJob(harness, taskId, jobId, { mask_source: { kind: 'selection' } });
        assert.equal(written2.json.phase, 'applied', `${kind}: ${written2.text}`);
    }
});

test('replace: a skin redo of an old group that has no mask is refused (REPLACED_GROUP_NO_MASK), retryable, and nothing changes', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstSkinWrite(harness);
    old.mask = null;
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    const before = support.snapshotLayerTree(fake.doc.layers);
    const steps = fake.state.historySteps.length;
    const refused = await applyJob(harness, taskId, jobId);
    assert.equal(refused.isError, true);
    assert.equal(refused.json.apply.code, 'REPLACED_GROUP_NO_MASK', refused.text);
    assert.equal(refused.json.apply.retryable, true);
    assert.equal(refused.json.phase, 'ready');
    assert.match(refused.json.apply.message, /has no mask to reuse/);
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), before);
    assert.equal(fake.state.historySteps.length, steps);
    const written = await applyJob(harness, taskId, jobId, { mask_source: { kind: 'selection' } });
    assert.equal(written.json.phase, 'applied', written.text);
});

test('replace: an Areolas redo whose old group cannot be read is refused (LAYER_MASK_READ_FAILED), not treated as "no mask"', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    old.mask = { width: 400, height: 300, data: new Uint8Array(400 * 300).fill(255), bounds: { left: 0, top: 0, right: 400, bottom: 300 }, outside: 255 };
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    fake.state.failGetLayerIds.add(old.id);
    const before = support.snapshotLayerTree(fake.doc.layers);
    const steps = fake.state.historySteps.length;
    const refused = await applyJob(harness, taskId, jobId);
    assert.equal(refused.isError, true, refused.text);
    assert.equal(refused.json.apply.code, 'LAYER_MASK_READ_FAILED', refused.text);
    assert.equal(refused.json.apply.retryable, true);
    assert.match(refused.json.apply.message, /Could not read whether the group/);
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), before, 'nothing changed');
    assert.equal(fake.state.historySteps.length, steps);
    // Once Photoshop answers again the same job is written, with the mask.
    fake.state.failGetLayerIds.clear();
    const done = await applyJob(harness, taskId, jobId);
    assert.equal(done.json.phase, 'applied', done.text);
    assert.equal(done.json.apply.structure.mainGroup.hasUserMask, true, 'the mask was there; it was not mistaken for none');
});

/** A document with a Helper-named body part folder (with a mask) holding the stencil, inside another group or at the root. */
function documentWithChest({ chestName = 'Chest [skt-0123456789ab] seed 7', outer = null, outerMask = false } = {}) {
    const mask = { width: 400, height: 300, data: new Uint8Array(400 * 300).fill(255), bounds: { left: 0, top: 0, right: 400, bottom: 300 } };
    const folder = { name: chestName, kind: 'group', mask, children: [{ name: 'stencil in a folder', kind: 'pixel', pixels: paintShapes(FIRST_SIDES) }] };
    const tree = outer ? [{ name: outer, kind: 'group', ...(outerMask ? { mask: { ...mask, data: new Uint8Array(400 * 300).fill(200) } } : {}), children: [folder] }] : [folder];
    return sceneDocument({ layerTree: [...tree, { name: 'Background', kind: 'pixel', isBackgroundLayer: true }], activeLayerName: 'Background' });
}

const CHEST_RECT = { x: 60, y: 110, width: 280, height: 80 };

async function startChest(harness, taskId, stencil, extra = {}) {
    const start = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: requestId(), rect: CHEST_RECT, px_per_mm: 4,
        body_part: 'chest', areola_mask: { layer_id: stencil.id }, ...extra });
    assert.equal(start.isError, false, start.text);
    const ready = await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
    return { jobId: start.json.job_id, ready };
}

test('replace: a Chest folder at the root is replaced into a new common Skin, and the answer names the Skin it is in', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: documentWithChest() });
    const { fake } = harness;
    const stencil = fake.findLayerByName('stencil in a folder');
    const old = stencil.parent;
    const taskId = await harness.startTask();
    const guide = await harness.call('ps_skin_texture_body_parts', { task_id: taskId });
    assert.equal(guide.isError, false, guide.text);
    const { jobId, ready } = await startChest(harness, taskId, stencil);
    assert.equal(ready.replaces.group_id, old.id);
    assert.equal(ready.recipe_params.seed, 7);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    assert.notEqual(applied.json.apply.code, 'SEED_MISMATCH');
    const { structure } = applied.json.apply;
    const fresh = fake.findLayerById(structure.mainGroup.id);
    assert.equal(fresh.name, `Chest [${jobId}] seed 7`);
    // No default skin_group_id: the old folder had no common Skin, so a new Skin is made for the new folder.
    assert.equal(structure.skinGroup.created, true);
    assert.equal(fresh.parent.id, structure.skinGroup.id, 'the answer names the Skin the folder is really in');
    assert.equal(fresh.parent.name, 'Skin seed 7');
    assert.equal(fake.findLayerById(old.id), null, 'the old folder is deleted');
    assert.equal(structure.replaced.deleted, true);
    assert.equal(structure.replaced.placed, false, 'it could not take the old place: that was not in this Skin');
    assert.equal(fresh.layers[0], stencil);
    assert.ok(fresh.mask, 'with the old folder\'s mask');
});

test('replace: a Chest folder inside a masked group of the person\'s is not sent back there (no SKIN_GROUP_HAS_MASK)', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: documentWithChest({ outer: 'My masked group', outerMask: true }) });
    const { fake } = harness;
    const stencil = fake.findLayerByName('stencil in a folder');
    const old = stencil.parent;
    const outer = old.parent;
    assert.ok(outer.mask, 'the group of the person has a mask of its own');
    const taskId = await harness.startTask();
    await harness.call('ps_skin_texture_body_parts', { task_id: taskId });
    const { jobId } = await startChest(harness, taskId, stencil);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    assert.notEqual(applied.json.apply.code, 'SKIN_GROUP_HAS_MASK');
    const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    assert.equal(fresh.parent.name, 'Skin seed 7', 'a new common Skin');
    assert.notEqual(fresh.parent, outer);
    assert.equal(fake.findLayerById(old.id), null);
    assert.equal(fake.findLayerById(outer.id), outer, 'the person\'s group is untouched');
    assert.equal(outer.mask !== null, true);
});

test('replace: a Chest folder with seed 7 in "Skin seed 5" is redone with seed 7 without a SEED_MISMATCH; a seed the agent names is still checked', run, async t => {
    for (const given of [false, true]) {
        const harness = makeHarness(t, { limits: PATIENT, document: documentWithChest({ outer: 'Skin seed 5' }) });
        const { fake } = harness;
        const stencil = fake.findLayerByName('stencil in a folder');
        const old = stencil.parent;
        const skin = old.parent;
        const oldIndex = skin.layers.indexOf(old);
        const taskId = await harness.startTask();
        await harness.call('ps_skin_texture_body_parts', { task_id: taskId });
        const { jobId, ready } = await startChest(harness, taskId, stencil, given ? { params: { seed: 9 } } : {});
        assert.equal(ready.seed_source, given ? 'request' : 'kept from the group this job replaces');
        const applied = await applyJob(harness, taskId, jobId);
        if (!given) {
            assert.equal(applied.json.phase, 'applied', applied.text);
            const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
            assert.equal(fresh.name, `Chest [${jobId}] seed 7`, 'the folder keeps seed 7, though the Skin says 5');
            assert.equal(fresh.parent, skin);
            assert.equal(skin.layers.indexOf(fresh), oldIndex);
            assert.equal(applied.json.apply.structure.skinGroup.created, false);
            assert.equal(applied.json.apply.structure.replaced.placed, true);
            assert.equal(fake.findLayerById(old.id), null);
        } else {
            // The agent chose a seed that differs from the Skin's: the person's yes is still needed.
            assert.equal(applied.isError, true);
            assert.equal(applied.json.apply.code, 'SEED_MISMATCH', applied.text);
            assert.equal(applied.json.apply.retryable, true);
            assert.equal(fake.findLayerById(old.id), old, 'nothing changed');
        }
    }
});

test('replace: a stencil the person dragged out of the old group between start and apply: nothing is replaced', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId, ready } = await startReady(harness, taskId, stencil.id);
    assert.equal(ready.replaces.group_id, old.id);
    await stencil.move(fake.doc.layers[0], fake.constants.ElementPlacement.PLACEBEFORE);
    assert.equal(stencil.parent, null);
    const oldChildren = old.layers.map(layer => layer.id);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { structure } = applied.json.apply;
    assert.equal(structure.replaced.found, false);
    assert.equal(structure.replaced.reason, 'stencil_moved');
    assert.equal(structure.replaced.deleted, false);
    assert.equal(structure.replaced.placed, false);
    assert.equal(fake.findLayerById(old.id), old, 'the old group is untouched');
    assert.equal(old.visible, true);
    assert.deepEqual(old.layers.map(layer => layer.id), oldChildren);
    assert.equal(fake.findLayerById(structure.mainGroup.id).layers[0], stencil, 'the stencil still goes into the new group');
    assert.match(applied.json.next_step, /no longer held the stencil, so nothing was replaced/);
});

test('replace: a skin redo whose stencil left the old group is refused naming that, and nothing changes', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstSkinWrite(harness);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id, { recipe: undefined, rect: SKIN_RECT });
    await stencil.move(fake.doc.layers[0], fake.constants.ElementPlacement.PLACEBEFORE);
    const before = support.snapshotLayerTree(fake.doc.layers);
    const steps = fake.state.historySteps.length;
    const refused = await applyJob(harness, taskId, jobId);
    assert.equal(refused.isError, true);
    assert.equal(refused.json.apply.code, 'REPLACED_GROUP_MISSING', refused.text);
    assert.match(refused.json.apply.message, /no longer holds the stencil/);
    assert.equal(refused.json.apply.retryable, true);
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), before);
    assert.equal(fake.state.historySteps.length, steps);
    assert.equal(fake.findLayerById(old.id), old);
});

test('replace: the person\'s visibility for the outer group wins over the groups inside it', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    old.visible = false;
    old.opacity = 55;
    old.layers.filter(layer => layer.kind === 'group').forEach(group => { group.visible = true; });
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const fresh = fake.findLayerById(applied.json.apply.structure.mainGroup.id);
    assert.equal(fresh.visible, false, 'a hidden group stays hidden');
    assert.equal(fresh.opacity, 55);
    assert.ok(fresh.layers.filter(layer => layer.kind === 'group').every(group => group.visible === true));
});

test('replace: an areola redo keeps a linked user mask, the person\'s settings and an extra layer', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const [formula1, formula2] = old.layers.filter(layer => layer.kind === 'group');
    const nipple = formula1.layers.find(layer => layer.name === 'Nipple');
    const tubercles = formula1.layers.find(layer => layer.name === 'Areola Tubercles');
    // The rectangle of the texture will change with the corrected stencil. Photoshop 25.3.1
    // rejects that write while the user mask is linked, so the script has to unlink it for
    // the write and then put the original link back. The mask pixels themselves stay.
    const maskWidth = 20, maskHeight = 14;
    const maskData = new Uint8Array(maskWidth * maskHeight);
    for (let i = 0; i < maskData.length; i++) maskData[i] = (i * 17 + 3) % 256;
    const maskBounds = { left: 90, top: 40, right: 110, bottom: 54 };
    nipple.mask = { width: maskWidth, height: maskHeight, data: maskData.slice(), bounds: { ...maskBounds }, outside: 0 };
    nipple.userMaskLinked = true;
    nipple._userMaskEnabled = true;
    nipple.layerMaskDensity = 83;
    nipple.layerMaskFeather = 1.5;
    nipple.opacity = 27;
    nipple.fillOpacity = 63;
    nipple.blendMode = 'multiply';
    // An already unlinked mask must stay unlinked. The script must not force it back on.
    const tubercleMask = new Uint8Array(maskWidth * maskHeight);
    for (let i = 0; i < tubercleMask.length; i++) tubercleMask[i] = (i * 13 + 1) % 251;
    tubercles.mask = { width: maskWidth, height: maskHeight, data: tubercleMask.slice(), bounds: { left: 40, top: 70, right: 60, bottom: 84 }, outside: 255 };
    tubercles.userMaskLinked = false;
    tubercles.opacity = 44;
    formula1.visible = false;
    formula2.opacity = 40;
    old.opacity = 70;
    const minePixels = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const mine = await addStencil(fake, { name: 'My retouch', parent: formula1, pixels: { left: 5, top: 6, width: 2, height: 2, data: minePixels } });
    const order = support.snapshotLayerTree(fake.doc.layers);
    const pixelsBefore = checksum(nipple.pixels.data);
    const maskBefore = checksum(nipple.mask.data);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const stepsBefore = fake.state.historySteps.length;
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.json.phase, 'applied', applied.text);
    assert.equal(applied.json.apply.structure.mainGroup.id, old.id);
    assert.equal(applied.json.apply.structure.replaced.inPlace, true);
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), order, 'ids, order, visibility, opacity, blend and masks stay');
    assert.equal(nipple.opacity, 27);
    assert.equal(nipple.fillOpacity, 63);
    assert.equal(nipple.blendMode, 'multiply');
    assert.equal(nipple.userMaskLinked, true);
    assert.equal(nipple._userMaskEnabled, true);
    assert.equal(nipple.layerMaskDensity, 83);
    assert.equal(nipple.layerMaskFeather, 1.5);
    assert.deepEqual(nipple.mask.bounds, maskBounds);
    assert.equal(checksum(nipple.mask.data), maskBefore);
    assert.equal(new Set(nipple.mask.data).size > 1, true, 'the mask is not a flat fill');
    assert.equal(tubercles.userMaskLinked, false, 'an already unlinked mask is not forced back on');
    assert.equal(tubercles.opacity, 44);
    assert.equal(checksum(tubercles.mask.data), checksum(tubercleMask));
    assert.deepEqual(fake.state.userMaskLinkWrites, [
        { id: nipple.id, linked: false },
        { id: nipple.id, linked: true }
    ], 'only the linked mask is unlinked for the write, then linked again');
    const region = alphaBounds(stencil.pixels);
    const next = { left: region.x, top: region.y, right: region.x + region.width, bottom: region.y + region.height };
    assert.deepEqual(nipple.bounds, next);
    assert.equal(nipple.pixels.left, next.left);
    assert.equal(nipple.pixels.top, next.top);
    assert.equal(nipple.pixels.width, next.right - next.left);
    assert.equal(nipple.pixels.height, next.bottom - next.top);
    assert.equal(nipple.pixels.data.length, nipple.pixels.width * nipple.pixels.height * 4, 'the buffer is the new rectangle, not the union with the old one');
    assert.notEqual(checksum(nipple.pixels.data), pixelsBefore);
    assert.equal(checksum(mine.pixels.data), checksum(minePixels));
    assert.equal(mine.parent, formula1);
    assert.equal(fake.state.historySteps.length, stepsBefore + 1);
    assert.match(applied.json.next_step, /user masks on those layers were left as they were/);
    const linkWrites = fake.state.userMaskLinkWrites.length;
    const pixelSum = checksum(nipple.pixels.data);
    const again = await applyJob(harness, taskId, jobId);
    assert.equal(again.json.phase, 'applied');
    assert.equal(fake.state.historySteps.length, stepsBefore + 1, 'the same job is not written again');
    assert.equal(fake.state.userMaskLinkWrites.length, linkWrites);
    assert.equal(checksum(nipple.pixels.data), pixelSum);
    assert.equal(checksum(nipple.mask.data), maskBefore);
});

test('replace: a failure after some areola layers were overwritten restores the previous pixels and settings', run, async t => {
    // historyAvailable lets the script assign the history state it captured at the start.
    // A thrown error on its own does not roll the fake document back: the assertion that
    // the first layers' pixels match the pre-apply checksum is what shows the assignment
    // happened. The failure is the third putPixels of the redo, after two layers were
    // already replaced. A layer lock that never engaged is not this test.
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument({ historyAvailable: true }) });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const formula1 = old.layers.find(layer => layer.name === 'Areola Formula 1');
    const nipple = formula1.layers.find(layer => layer.name === 'Nipple');
    const tubercles = formula1.layers.find(layer => layer.name === 'Areola Tubercles');
    const maskData = new Uint8Array(12);
    for (let i = 0; i < maskData.length; i++) maskData[i] = 20 + i * 3;
    const maskBounds = { left: 30, top: 40, right: 34, bottom: 43 };
    nipple.mask = { width: 4, height: 3, data: maskData.slice(), bounds: { ...maskBounds }, outside: 0 };
    nipple.userMaskLinked = true;
    nipple._userMaskEnabled = true;
    nipple.layerMaskDensity = 83;
    nipple.layerMaskFeather = 1.5;
    nipple.opacity = 27;
    nipple.fillOpacity = 63;
    nipple.blendMode = 'multiply';
    formula1.opacity = 80;
    const minePixels = Uint8Array.from([8, 7, 6, 5, 4, 3, 2, 1, 1, 2, 3, 4, 5, 6, 7, 8]);
    const mine = await addStencil(fake, { name: 'My retouch', parent: formula1, pixels: { left: 2, top: 3, width: 2, height: 2, data: minePixels } });
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const corrected = alphaBounds(stencil.pixels);
    const correctedBounds = { left: corrected.x, top: corrected.y, right: corrected.x + corrected.width, bottom: corrected.y + corrected.height };
    const boundsBefore = { left: nipple.bounds.left, top: nipple.bounds.top, right: nipple.bounds.right, bottom: nipple.bounds.bottom };
    assert.notDeepEqual(boundsBefore, correctedBounds, 'the redo really does ask for a different rectangle');
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const tree = support.snapshotLayerTree(fake.doc.layers);
    const pixelsBefore = checksum(nipple.pixels.data);
    const tuberclePixels = checksum(tubercles.pixels.data);
    const stepsBefore = fake.state.historySteps.length;
    // The first generation already called putPixels once per formula layer. The redo writes
    // those six layers again, in formula order. Failing on the third call leaves two layers
    // overwritten and then requires the history restore.
    fake.state.failPutPixelsOnCall = fake.state.putPixelsCalls + 3;
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.isError, true, applied.text);
    assert.equal(applied.json.phase, 'failed');
    assert.match(applied.json.error.message, /The pixels and settings this write had changed were restored, so the document content is as before/);
    assert.doesNotMatch(applied.json.error.message, /deleted again/);
    assert.doesNotMatch(applied.json.error.message, /locked/);
    const script = fake.state.lastScriptValue;
    assert.equal(script.changed, 'rolled_back');
    assert.equal(script.historyRestored, true);
    assert.equal(script.existingScenePreserved, true);
    assert.equal(script.restoredExisting, true);
    assert.equal(script.createdLayerIds.length, 0);
    assert.equal(fake.state.putPixelsCalls, fake.state.failPutPixelsOnCall, 'two layers were written and the third call is the one that failed');
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), tree);
    assert.equal(fake.findLayerById(old.id), old);
    assert.equal(fake.findLayerById(nipple.id), nipple);
    assert.equal(fake.findLayerById(mine.id), mine);
    assert.deepEqual({ left: nipple.bounds.left, top: nipple.bounds.top, right: nipple.bounds.right, bottom: nipple.bounds.bottom }, boundsBefore);
    assert.equal(checksum(nipple.pixels.data), pixelsBefore, 'the nipple pixels are the first generation, not the redo');
    assert.equal(checksum(tubercles.pixels.data), tuberclePixels, 'the second overwritten layer is restored as well');
    assert.notDeepEqual({ left: nipple.bounds.left, top: nipple.bounds.top, right: nipple.bounds.right, bottom: nipple.bounds.bottom }, correctedBounds);
    assert.equal(checksum(nipple.mask.data), checksum(maskData));
    assert.deepEqual(nipple.mask.bounds, maskBounds);
    assert.equal(nipple.userMaskLinked, true);
    assert.equal(nipple._userMaskEnabled, true);
    assert.equal(nipple.layerMaskDensity, 83);
    assert.equal(nipple.layerMaskFeather, 1.5);
    assert.equal(nipple.opacity, 27);
    assert.equal(nipple.fillOpacity, 63);
    assert.equal(nipple.blendMode, 'multiply');
    assert.equal(formula1.opacity, 80);
    assert.equal(checksum(mine.pixels.data), checksum(minePixels));
    assert.equal(mine.parent, formula1);
    assert.equal(fake.state.historySteps.length, stepsBefore, 'the restored script does not keep a history step in this fake');
    assert.equal(fake.state.imageDataDisposed, fake.state.imageDataCreated, 'image data opened by the failed write is disposed');
});

test('replace: an areola redo with an explicit mask_source and no group mask is refused before any pixel write', run, async t => {
    // The folder from a standalone Areolas write has no mask. Asking this redo for a selection
    // must not paint the six layers and then call the answer inconsistent. The refusal is
    // retryable: the same job, without mask_source, writes those layers.
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    assert.equal(old.mask, null, 'a standalone Areolas group is written without a mask');
    const formula1 = old.layers.find(layer => layer.name === 'Areola Formula 1');
    const nipple = formula1.layers.find(layer => layer.name === 'Nipple');
    const pixelsBefore = checksum(nipple.pixels.data);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const before = support.snapshotLayerTree(fake.doc.layers);
    const steps = fake.state.historySteps.length;
    const writes = fake.state.putPixelsCalls;
    const refused = await applyJob(harness, taskId, jobId, { mask_source: { kind: 'selection' } });
    assert.equal(refused.isError, true, refused.text);
    assert.equal(refused.json.phase, 'ready', 'the same job can be applied again');
    assert.equal(refused.json.apply.code, 'AREOLA_MASK_UNCHANGED', refused.text);
    assert.equal(refused.json.apply.retryable, true);
    assert.match(refused.json.apply.message, /Leave mask_source out/);
    assert.match(refused.json.apply.message, /Nothing was changed/);
    assert.equal(fake.state.putPixelsCalls, writes, 'the refusal is before the pixel writes');
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), before);
    assert.equal(fake.state.historySteps.length, steps);
    assert.equal(checksum(nipple.pixels.data), pixelsBefore);
    assert.equal(old.mask, null);
    const written = await applyJob(harness, taskId, jobId);
    assert.equal(written.isError, false, written.text);
    assert.equal(written.json.phase, 'applied', written.text);
    assert.equal(written.json.apply.structure.mainGroup.id, old.id);
    assert.equal(written.json.apply.structure.mainGroup.hasUserMask, false);
    assert.equal(written.json.apply.structure.replaced.inPlace, true);
    assert.equal(old.mask, null, 'the successful redo still does not add a group mask');
    assert.notEqual(checksum(nipple.pixels.data), pixelsBefore);
    assert.doesNotMatch(written.json.next_step, /keeps the mask it already had/);
    assert.doesNotMatch(written.json.next_step, /mask from mask_source is on/);
});

test('replace: an areola redo that already has a group mask keeps it when mask_source is a selection', run, async t => {
    // Passing a selection is how a disabled mask is retried. A mask that is on is the same
    // case: the pixels are updated and the group mask is not rebuilt, so density, feather and
    // the mask bytes stay. The answer must not say a new mask_source mask was applied.
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const maskData = new Uint8Array(400 * 300);
    for (let i = 0; i < maskData.length; i++) maskData[i] = 40 + (i % 180);
    const maskBounds = { left: 0, top: 0, right: 400, bottom: 300 };
    old.mask = { width: 400, height: 300, data: maskData.slice(), bounds: { ...maskBounds }, outside: 255 };
    old.layerMaskDensity = 55;
    old.layerMaskFeather = 2;
    old._userMaskEnabled = true;
    const maskBefore = checksum(old.mask.data);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const applied = await applyJob(harness, taskId, jobId, { mask_source: { kind: 'selection' } });
    assert.equal(applied.isError, false, applied.text);
    assert.equal(applied.json.phase, 'applied', applied.text);
    assert.equal(applied.json.apply.structure.mainGroup.id, old.id);
    assert.equal(applied.json.apply.structure.mainGroup.hasUserMask, true);
    assert.equal(applied.json.apply.structure.replaced.inPlace, true);
    assert.equal(checksum(old.mask.data), maskBefore);
    assert.deepEqual(old.mask.bounds, maskBounds);
    assert.equal(old.layerMaskDensity, 55);
    assert.equal(old.layerMaskFeather, 2);
    assert.equal(old._userMaskEnabled, true);
    assert.equal(fake.findLayerById(old.id), old);
    assert.match(applied.json.next_step, /keeps the mask it already had/);
    assert.doesNotMatch(applied.json.next_step, /mask from mask_source is on/);
    assert.doesNotMatch(applied.json.next_step, /has the mask of the group it replaced/);
});

test('replace: skin_group_id on an areola redo names the parent it already has and refuses a different group', run, async t => {
    // The folder is not moved. The id of the group that already contains it is reported.
    // Any other group, even a valid empty one, is refused before pixels change, and the same
    // job can then be applied with the id left out.
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const taskId = await harness.startTask();
    const guide = await harness.call('ps_skin_texture_body_parts', { task_id: taskId });
    assert.equal(guide.isError, false, guide.text);
    const neck = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: requestId(), rect: { x: 150, y: 20, width: 80, height: 50 },
        px_per_mm: 4, body_part: 'neck', params: { seed: 3 } });
    assert.equal(neck.isError, false, neck.text);
    await harness.waitForPhase(taskId, neck.json.job_id, ['ready', 'failed']);
    const neckDone = await applyJob(harness, taskId, neck.json.job_id, { mask_source: { kind: 'selection' } });
    assert.equal(neckDone.json.phase, 'applied', neckDone.text);
    const skinId = neckDone.json.apply.structure.skinGroup.id;
    const skin = fake.findLayerById(skinId);

    const stencil = await addStencil(fake, { shapes: FIRST_SIDES });
    const first = await startReady(harness, taskId, stencil.id, { params: { seed: 3 } });
    const written = await applyJob(harness, taskId, first.jobId, { skin_group_id: skinId });
    assert.equal(written.json.phase, 'applied', written.text);
    const old = fake.findLayerById(written.json.apply.structure.mainGroup.id);
    assert.equal(old.parent, skin);
    const formula1 = old.layers.find(layer => layer.name === 'Areola Formula 1');
    const nipple = formula1.layers.find(layer => layer.name === 'Nipple');
    const pixelsBefore = checksum(nipple.pixels.data);
    const siblingsBefore = skin.layers.map(layer => layer.id);
    const oldIndex = skin.layers.indexOf(old);

    const other = await fake.doc.createLayerGroup({ name: 'Other folder' });
    if (other.parent) await other.move(fake.doc.layers[0], fake.constants.ElementPlacement.PLACEBEFORE);
    assert.equal(other.parent, null);
    assert.notEqual(other.id, skinId);
    stencil.pixels = paintShapes(CORRECTED_SIDES);
    const { jobId } = await startReady(harness, taskId, stencil.id);
    const before = support.snapshotLayerTree(fake.doc.layers);
    const steps = fake.state.historySteps.length;
    const writes = fake.state.putPixelsCalls;
    const refused = await applyJob(harness, taskId, jobId, { skin_group_id: other.id });
    assert.equal(refused.isError, true, refused.text);
    assert.equal(refused.json.phase, 'ready');
    assert.equal(refused.json.apply.code, 'AREOLA_STAYS_PUT', refused.text);
    assert.equal(refused.json.apply.retryable, true);
    assert.match(refused.json.apply.message, /stays where it is/);
    assert.match(refused.json.apply.message, /Nothing was changed/);
    assert.equal(fake.state.putPixelsCalls, writes);
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), before);
    assert.equal(fake.state.historySteps.length, steps);
    assert.equal(checksum(nipple.pixels.data), pixelsBefore);
    assert.equal(old.parent, skin);

    const plain = await applyJob(harness, taskId, jobId);
    assert.equal(plain.json.phase, 'applied', plain.text);
    assert.equal(plain.json.apply.structure.mainGroup.id, old.id);
    assert.equal(plain.json.apply.structure.skinGroup, undefined, 'leaving skin_group_id out keeps the old answer');
    assert.equal(plain.json.apply.structure.replaced.inPlace, true);
    assert.equal(old.parent, skin);
    assert.equal(skin.layers.indexOf(old), oldIndex);
    assert.notEqual(checksum(nipple.pixels.data), pixelsBefore);

    const again = await startReady(harness, taskId, stencil.id);
    const placed = await applyJob(harness, taskId, again.jobId, { skin_group_id: skinId });
    assert.equal(placed.isError, false, placed.text);
    assert.equal(placed.json.phase, 'applied', placed.text);
    assert.equal(placed.json.apply.structure.mainGroup.id, old.id);
    assert.equal(placed.json.apply.structure.skinGroup.id, skinId);
    assert.equal(placed.json.apply.structure.skinGroup.created, false);
    assert.equal(placed.json.apply.structure.replaced.inPlace, true);
    assert.equal(fake.findLayerById(old.id), old, 'the folder was not replaced');
    assert.equal(old.parent, skin, 'the folder was not moved');
    assert.equal(skin.layers.indexOf(old), oldIndex);
    assert.deepEqual(skin.layers.map(layer => layer.id), siblingsBefore);
});

test('replace: a same-rectangle areola failure with no history reports the pixels that were already replaced', run, async t => {
    // The scene snapshot stores no pixel bytes. With history unavailable the restore cannot
    // run, and the same rectangle still matches the snapshot, so the old answer said the
    // document was unchanged. The first two layers of this redo have the new seed. The third
    // putPixels is the one that fails, so Areola Skin is still the first generation.
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const { stencil, taskId, group: old } = await firstAreolaWrite(harness);
    const formula1 = old.layers.find(layer => layer.name === 'Areola Formula 1');
    const nipple = formula1.layers.find(layer => layer.name === 'Nipple');
    const tubercles = formula1.layers.find(layer => layer.name === 'Areola Tubercles');
    const areolaSkin = formula1.layers.find(layer => layer.name === 'Areola Skin');
    const nippleBefore = checksum(nipple.pixels.data);
    const tuberclesBefore = checksum(tubercles.pixels.data);
    const skinBefore = checksum(areolaSkin.pixels.data);
    const boundsBefore = { left: nipple.bounds.left, top: nipple.bounds.top, right: nipple.bounds.right, bottom: nipple.bounds.bottom };
    const { jobId } = await startReady(harness, taskId, stencil.id, { params: { seed: 9 } });
    fake.state.failPutPixelsOnCall = fake.state.putPixelsCalls + 3;
    const applied = await applyJob(harness, taskId, jobId);
    assert.equal(applied.isError, true, applied.text);
    assert.equal(applied.json.phase, 'apply_unknown');
    assert.equal(applied.json.apply.code, 'WRITE_FAILED');
    assert.match(applied.json.apply.message, /may still be the new ones/);
    assert.doesNotMatch(applied.json.apply.message, /document content is as before/);
    assert.match(applied.json.next_step, /Do not repeat the write/);
    const script = fake.state.lastScriptValue;
    assert.equal(script.changed, 'partial');
    assert.equal(script.historyRestored, false);
    assert.equal(script.restoredExisting, false);
    assert.equal(script.createdLayerIds.length, 0);
    assert.equal(fake.state.putPixelsCalls, fake.state.failPutPixelsOnCall, 'two layers were written and the third call is the one that failed');
    assert.notEqual(checksum(nipple.pixels.data), nippleBefore, 'the nipple already has the new seed');
    assert.notEqual(checksum(tubercles.pixels.data), tuberclesBefore, 'the tubercles already have the new seed');
    assert.equal(checksum(areolaSkin.pixels.data), skinBefore, 'the layer whose write failed is still the first generation');
    assert.deepEqual({ left: nipple.bounds.left, top: nipple.bounds.top, right: nipple.bounds.right, bottom: nipple.bounds.bottom }, boundsBefore);
    assert.equal(fake.findLayerById(old.id), old);
    assert.equal(fake.state.imageDataDisposed, fake.state.imageDataCreated, 'image data opened by the failed write is disposed');
});
