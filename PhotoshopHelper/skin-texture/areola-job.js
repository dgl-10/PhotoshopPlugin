'use strict';

/**
 * What a job with areolas (task20) means for the job manager: which binaries must have computed
 * it, which components and masks the Photoshop write carries, how the write's answer is checked,
 * and how the job is described to the agent. Kept out of job-manager.js, which calls these at
 * a few fixed points; a job without areolas goes through exactly the task15 values.
 */

const { FORMULA_DEFINITIONS, RECIPE_COMPONENTS } = require('./formula-definitions');
const { AREOLA_DEFINITIONS, CUTOUT_OUTPUT, groupNameOf } = require('./areola-definitions');
const { CUTOUT_VERSION } = require('./areola-engine');
const { ALLOW_AGENT_FORMULA_COMPARISON } = require('./recipe-tool-contract');
const areolaReplace = require('./areola-replace');

const SKIN_LAYOUT = Object.freeze({ components: RECIPE_COMPONENTS, cutout: false, skin: true, areolas: false });

/** Layout of the job; a request built without one has the plain skin layout of task15. */
function layoutOf(job) {
    return job.request.layout || SKIN_LAYOUT;
}

/**
 * Job-specific visibility comes from the same descriptors used by the Photoshop write. After a
 * write that replaced a group (task35), the groups carry the person's visibility: use the answer.
 */
function showsVariant(layout, definition, job = null) {
    const written = job?.apply?.structure?.subgroups?.find(group => group.formulaId === definition.id);
    if (written && typeof written.visible === 'boolean') return written.visible;
    const component = layout.components?.find(item => item.formulaId === definition.id);
    return component?.visible ?? definition.visible;
}

/**
 * Identities the computation must report, in order: areola variants first, then skin formulas.
 *
 * @param {object} job
 * @param {object} formulasCore - Verified identities of the skin formulas (job manager start-up).
 * @returns {object[]}
 */
function expectedCores(job, formulasCore) {
    const layout = layoutOf(job);
    const out = [];
    if (layout.areolas) {
        for (const definition of Object.values(AREOLA_DEFINITIONS)) {
            out.push({ formulaId: definition.id, name: definition.variant, version: definition.variantVersion, sha256: definition.sha256 });
        }
    }
    if (layout.skin) out.push(...formulasCore.formulas);
    return out;
}

/** Pinned identity of the group a component belongs to, skin formula or areola variant. */
function pinOf(component) {
    const formula = FORMULA_DEFINITIONS[component.formulaId];
    if (formula) return { name: formula.variant, version: formula.variantVersion, sha256: formula.sha256 };
    const areola = AREOLA_DEFINITIONS[component.formulaId];
    return { name: areola.variant, version: areola.variantVersion, sha256: areola.sha256 };
}

/**
 * Exchange outputs in the order their files are written: layer components, then the cut-out.
 *
 * @returns {string[]}
 */
function fileOutputs(job) {
    const layout = layoutOf(job);
    const keys = layout.components.map(c => c.componentKey);
    if (layout.cutout) keys.push(CUTOUT_OUTPUT);
    return keys;
}

/**
 * The part of the apply script's EXPECT that depends on the layout.
 *
 * @param {object} job
 * @param {string} recipe
 * @param {Object<string,string>} fileByOutput - Exchange file name of each output.
 * @returns {{ components: object[], masks: object[], rootName: string }}
 */
function applyExpectation(job, recipe, fileByOutput) {
    const layout = layoutOf(job);
    const region = job.areola ? job.areola.region.rect : null;
    const components = layout.components.map(c => {
        const pin = pinOf(c);
        const out = { ...c, file: fileByOutput[c.componentKey], recipeId: recipe,
            coreName: pin.name, coreVersion: pin.version, coreSha256: pin.sha256 };
        // An areola layer covers the region around the areolas, not the whole job rect.
        if (c.kind === 'areola') out.rect = region;
        return out;
    });
    const masks = layout.cutout ? [{
        componentKey: CUTOUT_OUTPUT, kind: 'mask', file: fileByOutput[CUTOUT_OUTPUT], recipeId: recipe,
        formulaId: CUTOUT_OUTPUT, formulaVersion: CUTOUT_VERSION, rect: region,
        // The cut-out goes on every skin formula group, so it follows whichever one is shown.
        targets: Object.keys(FORMULA_DEFINITIONS)
    }] : [];
    return { components, masks, rootName: layout.skin ? 'Skin' : 'Areolas' };
}

/**
 * Check a successful write's answer against the layout: one group per formula or variant, one
 * layer per component, each at its own rectangle, and the cut-out on every skin formula group.
 *
 * @returns {boolean}
 */
function writeIsConsistent(job, structure, layers) {
    const layout = layoutOf(job);
    const rectOf = component => (component.kind === 'areola' ? job.areola.region.rect : job.request.rect);
    const groups = new Set(layout.components.map(c => c.formulaId));
    const expectsMask = layout.skin || Boolean(job.apply?.maskSource);
    // The in-place flag lives on the structure argument, which is the script answer being
    // checked. job.apply.structure is assigned only after this function accepts that answer,
    // so reading it here was always empty and a finished pixel write was then called inconsistent.
    // An areola redo leaves the group mask where it is, so either presence is consistent.
    const inPlaceMask = Boolean(structure && structure.replaced && structure.replaced.inPlace);
    const optionalMask = inPlaceMask || (!layout.skin && Boolean(job.apply?.maskSource?.fromReplaced));
    if (!structure || (!optionalMask && structure.mainGroup?.hasUserMask !== expectsMask)) return false;
    if (!Array.isArray(structure.subgroups) || structure.subgroups.length !== groups.size) return false;
    if (layers.length !== layout.components.length) return false;
    const fits = layers.every(layer => {
        const component = layout.components.find(c => c.componentKey === layer.componentKey);
        if (!component || !Number.isInteger(layer.id) || !layer.bounds) return false;
        const r = rectOf(component);
        return layer.bounds.left === r.x && layer.bounds.top === r.y
            && layer.bounds.right === r.x + r.width && layer.bounds.bottom === r.y + r.height;
    });
    if (!fits) return false;
    if (layout.cutout) {
        const cut = structure.cutout;
        if (!cut || !Array.isArray(cut.groups) || cut.groups.length !== Object.keys(FORMULA_DEFINITIONS).length) return false;
    }
    return true;
}

/**
 * Sentence for the agent after a successful write: what is in the document now.
 * Optional allowAgentComparison parameter exists for unit tests verifying both states.
 */
function appliedText(job, allowAgentComparison = ALLOW_AGENT_FORMULA_COMPARISON) {
    const layout = layoutOf(job);
    const parts = [];
    if (layout.areolas) {
        const ordered = Object.values(AREOLA_DEFINITIONS);
        const shown = ordered.find(d => showsVariant(layout, d, job)) || ordered.find(d => showsVariant(layout, d));
        const visibleGroup = groupNameOf(shown);
        const names = ordered.map(d => `"${groupNameOf(d)}" (${showsVariant(layout, d, job) ? 'visible' : 'hidden'})`);
        const replaced = Boolean(job.apply?.structure?.replaced?.found);
        const areolaAction = allowAgentComparison
            ? 'Compare them by showing exactly one areola group.'
            : replaced ? 'Their visibility is what the person had chosen; leave it as it is.'
                : `Leave "${visibleGroup}" visible and the other areola group hidden; do not toggle or compare areola variants yourself — let the person compare them.`;
        parts.push(`${layout.skin ? 'Skin' : 'Areolas'} contains the areola groups ${names.join(', ')}, each with the variant's own Nipple, Tubercles and Skin layers at the variant's opacity. ${areolaAction}`);
    }
    if (layout.skin && job.apply?.structure?.replaced?.found) {
        // task35: after a redo the formula groups carry the person's visibility and opacity.
        const groups = (job.apply.structure.subgroups || []).filter(group => FORMULA_DEFINITIONS[group.formulaId]);
        const skinAction = allowAgentComparison ? 'Compare by showing exactly one formula group.' : 'Leave them as they are.';
        parts.push(`Skin contains ${groups.map(group => `"${group.name}" (${group.visible ? 'visible' : 'hidden'})`).join(', ')}, as the person had them. ${skinAction}`);
    } else if (layout.skin) {
        const skinAction = allowAgentComparison
            ? 'Compare by showing exactly one formula group.'
            : 'Leave Formula 1 visible and Formula 2 hidden; do not toggle or compare formula variants yourself — let the person compare them.';
        parts.push(`Skin contains visible Formula 1 (Pores, Unevenness) and hidden Formula 2 (Pores, Furrows). All four layers use Linear Light at 50% opacity. The Formula 2 group starts at 75% opacity. ${skinAction}`);
    }
    if (layout.cutout) parts.push('The general skin cut-out follows the areola stencil weights.');
    const stencil = job.apply?.structure?.stencil;
    if (stencil) {
        const inPlace = Boolean(job.apply?.structure?.replaced?.inPlace);
        parts.push(stencil.inGroup
            ? (inPlace
                ? `The stencil layer "${stencil.name}" stays inside the same group${stencil.visible ? '' : ', hidden'}; showing it shows where the areola texture lies.`
                : `The stencil layer ${stencil.previousName ? `"${stencil.previousName}", renamed "${stencil.name}",` : `"${stencil.name}"`} now lies hidden inside the new group; showing it shows where the areola texture lies.`)
            : `The stencil layer "${stencil.name}" could not be moved and is ${stencil.visible ? 'still visible' : 'hidden'} where it was.`);
    }
    const tailAction = allowAgentComparison
        ? 'Adjust strength with layer opacity using the returned IDs.'
        : 'Do not switch variants or tune opacity yourself unless the person explicitly asked.';
    // In-place writing never builds a group mask, even when mask_source was passed to get
    // past a disabled mask. Say the existing mask was kept, and do not claim a new one.
    if (job.apply?.structure?.replaced?.inPlace) {
        if (job.apply?.structure?.mainGroup?.hasUserMask) parts.push('The outer group keeps the mask it already had.');
    } else if (job.apply?.maskSource?.fromReplaced) {
        if (job.apply?.structure?.mainGroup?.hasUserMask) parts.push('The outer group has the mask of the group it replaced.');
    } else if (layout.skin || job.apply?.maskSource) {
        parts.push('One common mask from mask_source is on the outer group.');
    }
    const replacedText = areolaReplace.appliedText(job);
    if (replacedText) parts.push(replacedText);
    parts.push(`One Undo removes the complete History step. Repeated apply never writes again. ${tailAction}`);
    return parts.join(' ');
}

/**
 * The areola part of a job description: variants and versions, what geometry went in (and which
 * members Helper filled), where it was computed and the bands each variant reported.
 */
function describeAreolas(job) {
    const layout = layoutOf(job);
    if (!layout.areolas) return null;
    const out = {
        strength: job.request.areolaStrength,
        records: job.areola?.records ?? null,
        // task35: per record, whether the oval, the nipple and the pose came from the agent or the stencil.
        from: job.areola?.from ?? null,
        variants: Object.values(AREOLA_DEFINITIONS).map(d => {
            const core = job.computedCores && job.computedCores[d.id];
            const stats = job.stats && job.stats[d.id];
            const entries = stats && stats.diagnostics && Array.isArray(stats.diagnostics.areolas) ? stats.diagnostics.areolas : null;
            return {
                id: d.id, label: d.label, group: groupNameOf(d), visible: showsVariant(layout, d, job),
                variant: d.variant, variant_version: d.variantVersion, sha256: d.sha256,
                areola_input: d.areolaInput,
                areola_mask: stats?.areolaMask ?? null,
                computed_sha256: core ? core.sha256 : null,
                layers: d.layers.map(l => l.layerName),
                transition: entries ? entries.map(e => e && e.transition) : null,
                understood: entries ? entries.map(e => e && {
                    diameterMm: e.diameterMm, diameterUsedMm: e.diameterUsedMm, pxPerMmUsed: e.pxPerMmUsed,
                    nippleMoved: e.nippleMoved, tubercles: e.tubercles }) : null
            };
        }),
        general_skin_cut_out: layout.cutout
    };
    if (job.areola) out.region = job.areola.region.rect;
    if (job.request.areolaMask) {
        out.stencil = { layer_id: job.request.areolaMask.layer_id };
        if (job.areola?.ignoredPaintPx) {
            out.stencil.stray_paint_px_left_out = job.areola.ignoredPaintPx;
            out.stencil.stray_paint_boxes = job.areola.ignoredPaintBoxes;
        }
    }
    return out;
}

module.exports = { expectedCores, fileOutputs, applyExpectation, writeIsConsistent, appliedText, describeAreolas };
