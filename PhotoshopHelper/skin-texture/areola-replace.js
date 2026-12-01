'use strict';

/**
 * task35 addendum, 2 December 2026: redo the areolas in place after the person corrected the stencil.
 *
 * After a write the stencil lies hidden inside the group it produced. When a new job reads a
 * stencil that still lies inside such a Helper group of the same kind ("Areolas", the root
 * "Skin", or a body part folder such as "Chest"), the person has corrected that texture's stencil.
 * The new write then replaces that group in place, in the same History step:
 * - the job keeps the old group's seed unless the request named one, so only the stencil changes;
 * - the old group's mask, with its density and feather, is reused when the agent passes no mask_source;
 * - the visibility and opacity the person chose for the groups and their layers carry over;
 * - the new group takes the old group's place; the old group is deleted only when everything in
 *   it, at every depth, is Helper's own; otherwise it stays, hidden, because the rest is the person's.
 * The agent passes nothing new: the stencil's place in the Layers panel is the signal.
 */

/** Names of the groups this Helper writes: "<base> [<job id>]" with an optional " seed N". */
const HELPER_GROUP = /^(.+) \[skt-[0-9a-z]+\](?: seed (\d+))?$/;

/**
 * Added to the name of a replaced group that had to stay because it holds the person's layers.
 * The group then no longer matches HELPER_GROUP, so it is never taken for a group to replace.
 */
const KEPT_REMARK = '[not deleted: holds layers Helper did not write]';

/** The common Skin of body parts (task31): "Skin" with an optional " seed N". */
const COMMON_SKIN = /^Skin(?: seed \d+)?$/;

/** @returns {{ base: string, seed: number|null }|null} */
function parseHelperGroup(name) {
    const match = HELPER_GROUP.exec(typeof name === 'string' ? name : '');
    if (!match) return null;
    const seed = match[2] === undefined ? null : Number(match[2]);
    return { base: match[1], seed: Number.isSafeInteger(seed) && seed <= 0xffffffff ? seed : null };
}

/** The base name of the group a job writes: the body part folder, "Skin" or "Areolas". */
function groupBaseOf(job) {
    if (job.request.bodyPart) return job.request.bodyPart.name;
    return job.request.layout && job.request.layout.skin ? 'Skin' : 'Areolas';
}

/**
 * The group this job replaces, from the stencil's parent as the stencil read reported it.
 *
 * @param {object} job
 * @param {{id: number, name: string, parentId: number|null, parentName: string|null}|null} parent
 * @returns {{id: number, name: string, seed: number|null, parentId: number|null, inCommonSkin: boolean}|null}
 */
function findReplacement(job, parent) {
    if (!parent || !Number.isInteger(parent.id)) return null;
    const parsed = parseHelperGroup(parent.name);
    if (!parsed || parsed.base !== groupBaseOf(job)) return null;
    const parentId = Number.isInteger(parent.parentId) ? parent.parentId : null;
    return { id: parent.id, name: parent.name, seed: parsed.seed, parentId,
        inCommonSkin: parentId !== null && COMMON_SKIN.test(typeof parent.parentName === 'string' ? parent.parentName : '') };
}

/** Keep the replaced group's pattern: its seed, unless the request named a seed itself. */
function adoptSeed(job) {
    const seed = job.replaces && job.replaces.seed;
    if (seed === null || seed === undefined || job.request.seedGiven) return;
    job.request.params = { ...job.request.params, seed };
    job.request.seedFrom = 'replaced group';
}

/**
 * Apply arguments with the replacement's defaults: the old group's mask; for a body part folder
 * that lay in a common Skin, that Skin; and the seed the folder already had there.
 */
function applyDefaults(job, maskSource, skinGroupId, seedChangeConfirmed) {
    if (!job.replaces) return { maskSource, skinGroupId, seedChangeConfirmed };
    const noGroup = skinGroupId === undefined || skinGroupId === null;
    const group = noGroup && job.request.bodyPart && job.replaces.inCommonSkin ? job.replaces.parentId : skinGroupId;
    // The folder already carried this seed inside that Skin, so keeping it is no new decision.
    const sameSkin = job.request.seedFrom === 'replaced group' && group !== null && group !== undefined && group === job.replaces.parentId;
    return {
        maskSource: maskSource ?? { kind: 'layer_mask', layer_id: job.replaces.id, fromReplaced: true },
        skinGroupId: group,
        seedChangeConfirmed: seedChangeConfirmed ?? (sameSkin ? true : undefined)
    };
}

/** EXPECT.replaceGroup of the apply script: the old group and the only names Helper writes in it. */
function expectation(job, faceMapName) {
    if (!job.replaces) return null;
    const components = job.request.layout?.components || [];
    // Each formula group Helper writes holds exactly these layers, each once.
    const groupLayers = {};
    for (const component of components) (groupLayers[component.formulaName] ||= []).push(component.layerName);
    return {
        id: job.replaces.id, name: job.replaces.name, faceMap: faceMapName, keptRemark: KEPT_REMARK,
        helperGroups: Object.keys(groupLayers),
        helperLayers: [...new Set(components.map(component => component.layerName))],
        groupLayers
    };
}

/** Sentence for next_step of a ready job. */
function readyText(job) {
    if (!job.replaces) return '';
    return ` The stencil lies in "${job.replaces.name}", so apply replaces that group; its mask is reused when mask_source is left out.`;
}

const NOT_REPLACED = Object.freeze({
    missing: 'was no longer in the document',
    renamed: 'had been renamed',
    stencil_moved: 'no longer held the stencil'
});

/** Sentence after a successful write. */
function appliedText(job) {
    const replaced = job.apply?.structure?.replaced;
    if (!replaced) return '';
    if (!replaced.found) return `The group "${replaced.name}" ${NOT_REPLACED[replaced.reason] || 'was not found'}, so nothing was replaced.`;
    const where = replaced.placed ? ' in place' : '';
    const kept = replaced.deleted ? ' and deleted it'
        : replaced.hidden ? `; it was kept, hidden, because it also holds ${replaced.otherLayers?.length ? `layers Helper did not write (${replaced.otherLayers.join(', ')})` : 'layers it could not delete'}${replaced.renamed ? `, and renamed "${replaced.renamed}"` : ''}`
            : '; it could not be deleted or hidden';
    const seed = job.request.seedFrom === 'replaced group' ? ` with its seed ${job.request.params.seed}` : '';
    const carried = replaced.carried && !replaced.carried.error ? ' The visibility, opacity and mask settings chosen there carry over.'
        : replaced.carried?.error ? ` Carrying over the settings chosen there failed: ${replaced.carried.error}.` : '';
    return `This write replaced "${replaced.name}"${where}${seed}${kept}.${carried}`;
}

/** What the job status shows about the replacement. */
function describe(job) {
    if (!job.replaces) return null;
    return { group_id: job.replaces.id, group: job.replaces.name, seed_kept: job.request.seedFrom === 'replaced group' };
}

// Script text of the apply transaction (recipe-uxp-builder.js), in the order it runs.

/**
 * Before anything is created: the group to replace, if it is still there under its name and still
 * holds the stencil (the person may have moved the stencil out to keep that group).
 */
const REPLACE_RESOLVE = `
    // task35: the group this write replaces (the stencil lay inside it), if it is still there.
    let skinReplaced = null, skinReplacedReason = null, skinMaskCarry = null;
    if (EXPECT.replaceGroup) {
        const old = skinAllLayers(doc).find(layer => layer.id === EXPECT.replaceGroup.id);
        const stencilId = EXPECT.areolaStencil ? EXPECT.areolaStencil.id : null;
        if (!old || old.kind !== C.LayerKind.GROUP) skinReplacedReason = 'missing';
        else if (old.name !== EXPECT.replaceGroup.name) skinReplacedReason = 'renamed';
        else if (!Array.from(old.layers || []).some(layer => layer.id === stencilId)) skinReplacedReason = 'stencil_moved';
        else skinReplaced = old;
    }
`;

/** Mask source: the replaced group's mask is optional for an Areolas folder, required for skin. */
const REPLACE_MASK = `
    if (maskSrc && maskSrc.fromReplaced) {
        if (!skinReplaced) {
            if (EXPECT.recipe === 'areola_v1') maskSrc = null;
            else return skinRefuse('REPLACED_GROUP_MISSING', 'The group "' + EXPECT.replaceGroup.name + '" that held the stencil '
                + ({ missing: 'is no longer in the document', renamed: 'was renamed', stencil_moved: 'no longer holds the stencil' }[skinReplacedReason] || 'was not found')
                + ', so it is not replaced and its mask is not reused. Pass mask_source. Nothing was changed.');
        } else if (EXPECT.recipe === 'areola_v1') {
            let replacedDesc = null;
            try {
                [replacedDesc] = await action.batchPlay([{ _obj: 'get',
                    _target: [{ _ref: 'layer', _id: skinReplaced.id }, { _ref: 'document', _id: doc.id }] }], { synchronousExecution: false });
            } catch (e) {
                return skinRefuse('LAYER_MASK_READ_FAILED', 'Could not read whether the group "' + skinReplaced.name + '" has a mask: ' + String((e && e.message) || e) + '. Nothing was changed.');
            }
            if (!replacedDesc || replacedDesc.hasUserMask !== true) maskSrc = null;
        }
    }
`;

/**
 * Checks of the mask source when it is the replaced group (embedded in the layer_mask branch).
 * Its density and feather are the person's settings and carry over instead of refusing.
 */
const REPLACE_MASK_CHECKS = `
        if (maskSrc.fromReplaced) {
            if (!layerDesc || layerDesc.hasUserMask !== true) {
                return skinRefuse('REPLACED_GROUP_NO_MASK', 'The group "' + EXPECT.replaceGroup.name + '" that this write replaces has no mask to reuse. Pass mask_source. Nothing was changed.');
            }
            if (layerDesc.userMaskEnabled === false) {
                return skinRefuse('REPLACED_GROUP_MASK_OFF', 'The mask of the group "' + EXPECT.replaceGroup.name + '" that this write replaces is turned off, and Helper cannot carry that state over. Pass mask_source. Nothing was changed.');
            }
            skinMaskCarry = { density: sourceLayer.layerMaskDensity, feather: sourceLayer.layerMaskFeather };
        }
`;

/** After the new groups exist: the person's visibility, opacity and mask settings carry over. */
const REPLACE_CARRY = `
    let skinCarried = null;
    if (skinReplaced) {
        skinCarried = { groups: 0, layers: 0, mask: false };
        // Settings carry over by name. When a name occurs more than once (the person added a layer
        // with Helper's name), which one is Helper's is unknown, so nothing is taken from it.
        const onlyOne = (list, name, isGroup) => {
            const found = list.filter(item => item.name === name && Boolean(item.layers) === isGroup);
            return found.length === 1 ? found[0] : null;
        };
        try {
            for (const { group } of formulaGroups) {
                const before = onlyOne(Array.from(skinReplaced.layers || []), group.name, true);
                if (!before) continue;
                for (const layer of Array.from(group.layers || [])) {
                    const old = onlyOne(Array.from(before.layers || []), layer.name, false);
                    if (!old) continue;
                    layer.visible = old.visible;
                    layer.opacity = old.opacity;
                    skinCarried.layers++;
                }
                group.visible = before.visible;
                group.opacity = before.opacity;
                skinCarried.groups++;
            }
            if (skinMaskCarry && hasVerifiedMask) {
                if (Number.isFinite(skinMaskCarry.density)) skinGroup.layerMaskDensity = skinMaskCarry.density;
                if (Number.isFinite(skinMaskCarry.feather)) skinGroup.layerMaskFeather = skinMaskCarry.feather;
                skinCarried.mask = true;
            }
            // The outer group last, so showing a child cannot undo the person's choice for it.
            skinGroup.opacity = skinReplaced.opacity;
            skinGroup.visible = skinReplaced.visible;
        } catch (carryError) {
            skinCarried.error = String((carryError && carryError.message) || carryError);
        }
    }
`;

/**
 * Last step, after the stencil moved into the new group. The new group takes the old one's place
 * unless a body part folder was placed into a different common Skin (then it stays where the
 * placement put it). The old group goes only when everything in it, at every depth, is Helper's
 * own: its formula groups holding only its layers, and Face Map. Anything else is the person's,
 * as is the stencil if it could not move: the old group then stays, hidden. Nothing here may
 * fail the verified write.
 */
const REPLACE_FINISH = `
    let skinReplacedInfo = null;
    if (EXPECT.replaceGroup) {
        skinReplacedInfo = { id: EXPECT.replaceGroup.id, name: EXPECT.replaceGroup.name, found: Boolean(skinReplaced),
            reason: skinReplacedReason, placed: false, deleted: false, hidden: false, carried: skinCarried };
        if (skinReplaced) {
            const parentId = layer => (layer.parent ? layer.parent.id : null);
            if (!EXPECT.part || parentId(skinGroup) === parentId(skinReplaced)) {
                try {
                    await skinGroup.move(skinReplaced, C.ElementPlacement.PLACEBEFORE);
                } catch (placeError) {}
                skinReplacedInfo.placed = parentId(skinGroup) === parentId(skinReplaced);
            }
            const helper = EXPECT.replaceGroup;
            const stencilId = EXPECT.areolaStencil ? EXPECT.areolaStencil.id : null;
            // Helper's own content is exact: each formula group once, holding exactly its layers,
            // each once, and at most one Face Map. A second layer with a Helper name is the person's.
            const others = [];
            const seenGroups = new Set();
            let faceMaps = 0;
            for (const child of Array.from(skinReplaced.layers || [])) {
                if (child.id === stencilId) { others.push(child.name); continue; }
                if (child.layers) {
                    const expected = helper.groupLayers[child.name];
                    if (!expected || seenGroups.has(child.name)) { others.push(child.name); continue; }
                    seenGroups.add(child.name);
                    const left = expected.slice();
                    for (const inner of Array.from(child.layers || [])) {
                        const at = left.indexOf(inner.name);
                        if (inner.layers || inner.kind !== C.LayerKind.NORMAL || at < 0) others.push(child.name + ' / ' + inner.name);
                        else left.splice(at, 1);
                    }
                } else if (child.name !== helper.faceMap || child.kind !== C.LayerKind.NORMAL || faceMaps++ > 0) {
                    others.push(child.name);
                }
            }
            if (others.length) {
                skinReplacedInfo.otherLayers = others.slice(0, 8);
                // Author's decision of 3 December 2026: the kept group says in its name why it stayed.
                try {
                    skinReplaced.name = EXPECT.replaceGroup.name + ' ' + EXPECT.replaceGroup.keptRemark;
                    skinReplacedInfo.renamed = skinReplaced.name;
                } catch (renameError) {}
            } else {
                // Photoshop deletes a group's container only and leaves its children in its place
                // (seen on the live run, 3 December 2026). Everything inside was checked as Helper's,
                // so the contents go first, deepest first, and then the empty group.
                const oldIds = [skinReplaced.id].concat(skinAllLayers(skinReplaced).map(layer => layer.id));
                async function skinDeleteTree(group) {
                    for (const child of Array.from(group.layers || []).reverse()) {
                        if (child.layers) await skinDeleteTree(child);
                        else await child.delete();
                    }
                    await group.delete();
                }
                try {
                    await skinDeleteTree(skinReplaced);
                } catch (deleteError) {}
                skinReplacedInfo.deleted = !skinAllLayers(doc).some(layer => oldIds.includes(layer.id));
            }
            if (!skinReplacedInfo.deleted) {
                try {
                    skinReplaced.visible = false;
                    skinReplacedInfo.hidden = true;
                } catch (hideError) {}
            }
        }
    }
`;

module.exports = {
    parseHelperGroup, findReplacement, adoptSeed, applyDefaults, expectation, readyText, appliedText, describe,
    REPLACE_RESOLVE, REPLACE_MASK, REPLACE_MASK_CHECKS, REPLACE_CARRY, REPLACE_FINISH
};
