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
 *
 * Areola-only jobs (recipe areola_v1, no skin formulas and no body part) are the exception.
 * When the old Areolas group already contains exactly one of each Areola Formula group and,
 * inside it, exactly one pixel layer for Nipple, Areola Tubercles and Areola Skin, the write
 * does not create those layers again and does not move or delete any group. It replaces the
 * pixels of those existing layers. Identification stays by those names; this module does not
 * store layer ids or ownership marks between jobs. A name that is missing or that matches
 * more than one pixel layer is not guessed: that job keeps the older create-and-delete
 * replacement. Skin formulas (Pores, Unevenness, Furrows), Face Map and body-part folders
 * are never overwritten this way.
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

/**
 * True only for an areola-only redo. A Skin group, a body-part folder, or a job that
 * also writes the general skin formulas keeps the create-and-delete replacement.
 *
 * @param {object} job
 * @returns {boolean}
 */
function areolaLayersInPlace(job) {
    if (!job || !job.replaces) return false;
    const request = job.request || {};
    if (request.bodyPart) return false;
    const layout = request.layout;
    if (!layout || layout.skin) return false;
    if (layout.areolas === false) return false;
    return true;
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
        groupLayers,
        // The script still resolves the layers by name at apply time. This flag only
        // chooses the areola pixel-overwrite path; it is not a stored layer id.
        inPlace: areolaLayersInPlace(job)
    };
}

/** Sentence for next_step of a ready job. */
function readyText(job) {
    if (!job.replaces) return '';
    if (areolaLayersInPlace(job)) {
        return ` The stencil lies in "${job.replaces.name}", so apply updates the pixels of the existing Nipple, Areola Tubercles and Areola Skin layers in the two Areola Formula groups. Their layer IDs stay. Those groups are not moved or deleted. Masks and layer settings already on them are left as they are.`;
    }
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
    if (replaced.inPlace) {
        const seed = job.request.seedFrom === 'replaced group' ? ` The pattern keeps that group's seed ${job.request.params.seed}.` : '';
        return `Updated the pixels of the existing Nipple, Areola Tubercles and Areola Skin layers in "${replaced.name}". Their layer IDs are unchanged. The old groups were not deleted or moved. Layer settings, order and any user masks on those layers were left as they were.${seed}`;
    }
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
    const out = { group_id: job.replaces.id, group: job.replaces.name, seed_kept: job.request.seedFrom === 'replaced group' };
    // Told up front so the agent does not expect new layer ids or a deleted group.
    if (areolaLayersInPlace(job)) {
        out.in_place = true;
        out.layers_kept = true;
    }
    return out;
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
    // Areola in-place writes never copy settings onto new layers: the layers are the old ones.
    if (skinReplaced && !skinAreolaInPlace) {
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
        if (skinReplaced && skinAreolaInPlace) {
            // The Areolas group, both formula groups and every extra layer the person added
            // stay where they are. Nothing in this branch moves, renames, hides or deletes a group.
            skinReplacedInfo.placed = false;
            skinReplacedInfo.deleted = false;
            skinReplacedInfo.hidden = false;
            skinReplacedInfo.inPlace = true;
            skinReplacedInfo.layersKept = true;
            skinReplacedInfo.updatedLayerIds = skinAreolaInPlace.map(item => item.layer.id);
        } else if (skinReplaced) {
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

/**
 * After the old group has been resolved and the exchange files have been read.
 * Finds the existing areola formula layers by name. A miss or a duplicate leaves
 * skinAreolaInPlace null so the caller builds a new group the way it always has.
 * skinAreolaInPlace, skinTouchExisting, skinMasksRead and skinAreolaBoundsIgnored
 * are declared outside the try so the failure path can see them.
 */
const AREOLA_INPLACE_RESOLVE = `
    if (EXPECT.replaceGroup && EXPECT.replaceGroup.inPlace && skinReplaced) {
        const wanted = (EXPECT.components || []).filter(item => item.kind === 'areola');
        // A skin or face component must never be overwritten, even if a caller set the flag.
        let resolvable = wanted.length > 0 && wanted.length === (EXPECT.components || []).length;
        const groupsByName = new Map();
        const targets = [];
        if (resolvable) {
            for (const component of wanted) {
                let group = groupsByName.get(component.formulaName);
                if (!group) {
                    const foundGroups = Array.from(skinReplaced.layers || []).filter(layer => layer.layers && layer.name === component.formulaName);
                    // Two groups with the formula's name: which one is Helper's is unknown.
                    if (foundGroups.length !== 1) { resolvable = false; break; }
                    group = foundGroups[0];
                    groupsByName.set(component.formulaName, group);
                }
                const foundLayers = Array.from(group.layers || []).filter(layer => !layer.layers && layer.kind === C.LayerKind.NORMAL && layer.name === component.layerName);
                // A group that merely shares the layer name is ignored. Two pixel layers
                // with that name are ambiguous, so the whole in-place write is declined.
                if (foundLayers.length !== 1) { resolvable = false; break; }
                targets.push({ componentKey: component.componentKey, group: group, layer: foundLayers[0] });
            }
        }
        if (resolvable) skinAreolaInPlace = targets;
    }
`;

/**
 * skin_group_id on an areola redo. The folder is not moved. The id is accepted only
 * when it is already the folder's parent; any other id is refused before pixels change.
 */
const AREOLA_INPLACE_PLACEMENT = `
    if (skinAreolaInPlace && EXPECT.part && Number.isInteger(EXPECT.part.skinGroupId)) {
        // A root folder's parent is the document, which also has layers. Only a real
        // group parent can match skin_group_id. Anything else, including a different
        // valid group, is refused while the document is still untouched.
        const skinParent = skinReplaced.parent;
        const skinParentId = skinParent && skinParent.layers && Number.isInteger(skinParent.id) ? skinParent.id : null;
        if (skinParentId !== EXPECT.part.skinGroupId) {
            return skinRefuse('AREOLA_STAYS_PUT', 'The Areolas folder "' + skinReplaced.name
                + '" stays where it is. This redo does not move it into group ' + EXPECT.part.skinGroupId
                + '. Leave skin_group_id out, or pass the id of the group that already contains this folder. Nothing was changed.');
        }
    }
`;

/**
 * An explicit mask_source on an areola redo. The write does not build a group mask.
 * A folder that already has one keeps it, which is how a disabled mask is retried.
 * A folder with none is refused before the source is read and before any pixel write.
 */
const AREOLA_INPLACE_MASK = `
    if (skinAreolaInPlace && maskSrc && !maskSrc.fromReplaced) {
        let skinGroupMaskDesc = null;
        try {
            [skinGroupMaskDesc] = await action.batchPlay([{ _obj: 'get',
                _target: [{ _ref: 'layer', _id: skinReplaced.id }, { _ref: 'document', _id: doc.id }]
            }], { synchronousExecution: false });
        } catch (e) {
            return skinRefuse('LAYER_MASK_READ_FAILED', 'Could not read whether the group "' + skinReplaced.name
                + '" has a mask: ' + String((e && e.message) || e) + '. Nothing was changed.');
        }
        // batchPlay can report a failed get as { _obj: 'error' } and not throw. That is
        // not proof the group has no mask, so the write does not continue.
        if (!skinGroupMaskDesc || skinGroupMaskDesc._obj === 'error') {
            return skinRefuse('LAYER_MASK_READ_FAILED', 'Could not read whether the group "' + skinReplaced.name
                + '" has a mask. Nothing was changed.');
        }
        if (skinGroupMaskDesc.hasUserMask !== true) {
            return skinRefuse('AREOLA_MASK_UNCHANGED', 'An areola redo updates the pixels of the existing layers and does not add a mask to "'
                + skinReplaced.name + '". Leave mask_source out. Nothing was changed.');
        }
    }
`;

/**
 * Uses the existing Areolas group and the layers AREOLA_INPLACE_RESOLVE found.
 * Pixels are replaced. Blend mode, opacity, fill, visibility, order and the user
 * mask are not rewritten. A linked mask is unlinked only while the new rectangle
 * differs, then the link flag is put back to the value it had. Photoshop 25.3.1
 * returns -1 from putPixels(replace:true) on a linked mask when the rectangle changes.
 */
const AREOLA_INPLACE_APPLY = `
    skinGroup = skinReplaced;
    // The placement check already required this parent. Name it in the answer and
    // do not move the folder. A redo that passed no skin_group_id leaves partParent
    // null, which is the answer those writes have always returned.
    if (EXPECT.part && skinTargetGroup && skinReplaced.parent && skinReplaced.parent.id === skinTargetGroup.id) {
        partParent = skinTargetGroup;
    }
    formulaGroups = [];
    const skinSeenFormula = new Set();
    for (const target of skinAreolaInPlace) {
        const component = EXPECT.components.find(item => item.componentKey === target.componentKey);
        if (!skinSeenFormula.has(component.formulaId)) {
            skinSeenFormula.add(component.formulaId);
            formulaGroups.push({ formulaId: component.formulaId, group: target.group });
        }
    }

    async function skinLayerDescriptor(layer) {
        const [desc] = await action.batchPlay([{ _obj: 'get',
            _target: [{ _ref: 'layer', _id: layer.id }, { _ref: 'document', _id: doc.id }]
        }], { synchronousExecution: false });
        return desc || null;
    }
    async function skinReadMaskState(layer) {
        // Set before the read. A throw from the read, or a host side effect during it,
        // must still restore history on the failure path, which runs only after the read.
        skinMasksRead = true;
        const desc = await skinLayerDescriptor(layer);
        const state = {
            hasUserMask: Boolean(desc && desc.hasUserMask === true),
            userMaskLinked: desc ? desc.userMaskLinked : undefined,
            userMaskEnabled: desc ? desc.userMaskEnabled : undefined,
            density: layer.layerMaskDensity,
            feather: layer.layerMaskFeather,
            bounds: null,
            bytes: null
        };
        if (!state.hasUserMask) return state;
        const maskObj = await imaging.getLayerMask({ documentID: doc.id, layerID: layer.id, kind: 'user' });
        if (!maskObj || !maskObj.imageData) {
            throw new Error('LAYER_MASK_READ_FAILED: Could not read the user mask on "' + layer.name + '" before replacing its pixels. Nothing was changed.');
        }
        const sb = maskObj.sourceBounds;
        state.bounds = sb ? { left: +sb.left, top: +sb.top, right: +sb.right, bottom: +sb.bottom } : null;
        state.bytes = typeof maskObj.imageData.getData === 'function' ? await maskObj.imageData.getData() : maskObj.imageData.data;
        if (typeof maskObj.imageData.dispose === 'function') {
            try { maskObj.imageData.dispose(); } catch (e) {}
        }
        if (!state.bytes) throw new Error('LAYER_MASK_READ_FAILED: The user mask on "' + layer.name + '" returned no pixels. Nothing was changed.');
        return state;
    }
    function skinSameMaskState(before, after, name) {
        if (before.hasUserMask !== after.hasUserMask) {
            throw new Error('MASK_DATA_MISMATCH: the user mask on "' + name + '" appeared or disappeared while its pixels were replaced');
        }
        if (!before.hasUserMask) return;
        if ((before.userMaskLinked !== false) !== (after.userMaskLinked !== false)) {
            throw new Error('MASK_DATA_MISMATCH: the user mask link on "' + name + '" was not restored');
        }
        if ((before.userMaskEnabled !== false) !== (after.userMaskEnabled !== false)) {
            throw new Error('MASK_DATA_MISMATCH: the user mask enabled state on "' + name + '" changed');
        }
        if (before.density !== after.density || before.feather !== after.feather) {
            throw new Error('MASK_DATA_MISMATCH: the user mask density or feather on "' + name + '" changed');
        }
        const bb = before.bounds, ab = after.bounds;
        if (!bb || !ab || bb.left !== ab.left || bb.top !== ab.top || bb.right !== ab.right || bb.bottom !== ab.bottom) {
            throw new Error('MASK_DATA_MISMATCH: the user mask bounds on "' + name + '" changed');
        }
        if (!after.bytes || after.bytes.length !== before.bytes.length) {
            throw new Error('MASK_DATA_MISMATCH: the user mask on "' + name + '" changed length');
        }
        for (let i = 0; i < before.bytes.length; i++) {
            if (before.bytes[i] !== after.bytes[i]) throw new Error('MASK_DATA_MISMATCH: the user mask pixels on "' + name + '" changed');
        }
    }
    async function skinSetUserMaskLinked(layerId, linked) {
        const result = await action.batchPlay([{
            _obj: 'set',
            _target: [{ _ref: 'layer', _id: layerId }],
            to: { _obj: 'layer', userMaskLinked: linked }
        }], { synchronousExecution: true });
        const failed = (result || []).find(item => item && item._obj === 'error');
        if (failed) throw new Error('MASK_LINK_FAILED: ' + (failed.message || 'could not change userMaskLinked'));
    }

    const skinMaskBefore = [];
    for (const target of skinAreolaInPlace) skinMaskBefore.push(await skinReadMaskState(target.layer));
    // The reads above are allowed to look. They are not allowed to change the document.
    // This strict check runs before any pixel is replaced, and the catch checks again
    // after it has restored history.
    if (!skinOriginalScenePreserved()) {
        throw new Error('EXISTING_LAYERS_CHANGED: Reading an areola layer mask changed a pre-existing layer');
    }

    for (let index = 0; index < skinAreolaInPlace.length; index++) {
        const target = skinAreolaInPlace[index];
        const before = skinMaskBefore[index];
        const plane = planes[target.componentKey];
        if (!plane) throw new Error('MISSING_COMPONENT: component ' + target.componentKey + ' not prepared');
        const r = plane.item.rect || EXPECT.rect;
        const layer = target.layer;
        const layerTimings = {};
        let lt = clock();
        const rgba = sixteen ? X.grayToRgba16(plane.gray) : X.grayToRgba8(plane.gray);
        const options = { width: r.width, height: r.height, components: 4, chunky: true, colorSpace: 'RGB' };
        if (was.profileType !== 'none') options.colorProfile = was.profileName;
        if (sixteen) options.fullRange = false;
        const imgData = await imaging.createImageDataFromBuffer(rgba, options);
        layerTimings.imageDataMs = Math.round(clock() - lt);
        // From here a failure must restore pixels and settings. New layer ids are not required.
        skinTouchExisting = true;
        const current = layer.bounds;
        const geometryChanges = !current || +current.left !== r.x || +current.top !== r.y
            || +current.right !== r.x + r.width || +current.bottom !== r.y + r.height;
        // Same rectangle: putPixels works while the mask stays linked. A different rectangle
        // on a linked mask fails with Photoshop error -1 until the link is turned off.
        // An already unlinked mask is left unlinked. The mask pixels are never rewritten.
        const unlink = before.hasUserMask && before.userMaskLinked !== false && geometryChanges;
        if (unlink) await skinSetUserMaskLinked(layer.id, false);
        try {
            lt = clock();
            await imaging.putPixels({
                documentID: doc.id, layerID: layer.id, imageData: imgData,
                targetBounds: { left: r.x, top: r.y }, replace: true
            });
            layerTimings.putPixelsMs = Math.round(clock() - lt);
        } finally {
            imgData.dispose();
            if (unlink) await skinSetUserMaskLinked(layer.id, true);
        }
        const b = layer.bounds;
        const bounds = b ? { left: +b.left, top: +b.top, right: +b.right, bottom: +b.bottom } : null;
        if (!bounds || bounds.left !== r.x || bounds.top !== r.y || bounds.right !== r.x + r.width || bounds.bottom !== r.y + r.height) {
            throw new Error('BOUNDS_MISMATCH: the written layer covers ' + JSON.stringify(bounds) + ' instead of the rect');
        }
        const after = await skinReadMaskState(layer);
        skinSameMaskState(before, after, layer.name);
        written.push({
            formulaId: plane.item.formulaId,
            formulaVersion: plane.item.formulaVersion,
            componentKey: plane.item.componentKey,
            core: { name: plane.item.coreName, version: plane.item.coreVersion, sha256: plane.item.coreSha256 },
            output: plane.item.output,
            id: layer.id,
            name: layer.name,
            bounds,
            // The person's blend, opacity and fill stay. Report what is on the layer now.
            blendMode: String(layer.blendMode),
            opacity: layer.opacity,
            fillOpacity: layer.fillOpacity,
            timings: layerTimings
        });
    }
    const skinBoundsIgnored = [];
    for (const target of skinAreolaInPlace) {
        if (skinBoundsIgnored.indexOf(target.layer.id) < 0) skinBoundsIgnored.push(target.layer.id);
        if (skinBoundsIgnored.indexOf(target.group.id) < 0) skinBoundsIgnored.push(target.group.id);
    }
    // Parent groups change bounds because their children did. Their names, order and
    // settings are still checked. Sibling layers keep a strict bounds check.
    skinBoundsIgnored.push(skinReplaced.id);
    let skinAncestor = skinReplaced.parent;
    while (skinAncestor) {
        if (skinBoundsIgnored.indexOf(skinAncestor.id) < 0) skinBoundsIgnored.push(skinAncestor.id);
        skinAncestor = skinAncestor.parent;
    }
    skinAreolaBoundsIgnored = skinBoundsIgnored;
`;

module.exports = {
    parseHelperGroup, findReplacement, adoptSeed, applyDefaults, expectation, readyText, appliedText, describe,
    areolaLayersInPlace,
    REPLACE_RESOLVE, REPLACE_MASK, REPLACE_MASK_CHECKS, REPLACE_CARRY, REPLACE_FINISH,
    AREOLA_INPLACE_RESOLVE, AREOLA_INPLACE_PLACEMENT, AREOLA_INPLACE_MASK, AREOLA_INPLACE_APPLY
};
