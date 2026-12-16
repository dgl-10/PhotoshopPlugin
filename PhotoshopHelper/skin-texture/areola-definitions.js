'use strict';

/**
 * Public metadata for the two nipple and areola micro-relief variants (task20; one earlier variant was removed in task28).
 *
 * The compiled .wasm binaries ship in this repository and the installer under
 * LICENSE-SKIN-TEXTURE.txt while formula source code remains private. This module contains no
 * formula mathematics, only the pins and the presentation the Photoshop write has to reproduce:
 * - which SkinBench variant, version and SHA-256 each Photoshop group is computed by;
 * - the variant's own layer ids, names, blend mode and opacity (contract section 10), top first.
 *
 * The first trial uses the builds named in task19.01. A rebuilt variant gets a new pin here,
 * never a silent replacement: a different file on disk is refused by its SHA-256.
 *
 * Group names follow the face formulas, updated by the author's decision of 22 November 2026:
 * "Areola Formula 1/2" in the same order as Formula 1/2 of the skin recipe
 * (formula-definitions.js).
 * Variant, version and SHA-256 of each group are in the job result and the job log. Labels repeat the
 * group names.
 */

/** Recipe id of a job that computes areolas only, without the general skin formulas. */
const AREOLA_RECIPE = 'areola_v1';

/**
 * Generation of the areola groups in the product, independent of each variant's own version.
 * It plays the role formula_version plays for the skin formulas.
 */
const AREOLA_GENERATION = 1;

/** Parameters every variant receives besides the shared strength (the SkinBench page defaults). */
const FIXED_AREOLA_PARAMS = Object.freeze({ nippleStrength: 1, tubercleStrength: 1, skinStrength: 1, wrinkle: 1 });

const STANDARD_LAYERS = Object.freeze([
    Object.freeze({ output: 'nipple', sourceLayerId: 'areola_nipple', layerName: 'Nipple', blendMode: 'linear_light', opacity: 0.5 }),
    Object.freeze({ output: 'tubercles', sourceLayerId: 'areola_tubercles', layerName: 'Areola Tubercles', blendMode: 'linear_light', opacity: 0.5 }),
    Object.freeze({ output: 'skin', sourceLayerId: 'areola_skin', layerName: 'Areola Skin', blendMode: 'linear_light', opacity: 0.5 })
]);

// Order is the Photoshop panel order, top to bottom, and the order of computation.
// Author's decision of 3 December 2026: Areola Formula 1 starts visible;
// Areola Formula 2 stays hidden for comparison.
const AREOLA_DEFINITIONS = Object.freeze({
    areola_formula_1: Object.freeze({
        id: 'areola_formula_1', version: AREOLA_GENERATION, name: 'Areola Formula 1', label: 'Areola Formula 1', visible: true,
        variant: 'areola_formula_1', variantVersion: '2.0.0', fileName: 'areola_formula_1.wasm', areolaInput: 2,
        sha256: 'ebbf404fb63cc1154cbf92db0e7fc767582e1a47d58bcafc0b4861c21c7d999b',
        layers: STANDARD_LAYERS
    }),
    areola_formula_2: Object.freeze({
        id: 'areola_formula_2', version: AREOLA_GENERATION, name: 'Areola Formula 2', label: 'Areola Formula 2', visible: false,
        // Mirrors the SkinBench manifest. A successor uses the same host path by updating its
        // pin and declaring areolaInput: 2 in this definition.
        variant: 'areola_formula_2', variantVersion: '2.0.0', fileName: 'areola_formula_2.wasm', areolaInput: 2,
        sha256: '24110cee41632ce99b9feae66a89b850c868ce5af2ae6f463440e0192c794a93',
        layers: STANDARD_LAYERS
    })
});

/** Photoshop group name, the same pattern as the face formulas' "Formula 1/2". */
function groupNameOf(definition) {
    return definition.name;
}

// Same flat component shape as the skin recipe (formula-definitions.js), so validation,
// exchange encoding and the Photoshop hierarchy share one descriptor. formulaId names the
// Photoshop group; for an areola component it is the variant key, not a skin formula.
const AREOLA_COMPONENTS = Object.freeze(Object.values(AREOLA_DEFINITIONS).flatMap(definition =>
    definition.layers.map(layer => Object.freeze({
        ...layer, formulaId: definition.id, formulaName: groupNameOf(definition),
        formulaVersion: definition.version, componentKey: `${definition.id}_${layer.output}`,
        subfolder: groupNameOf(definition), visible: definition.visible, kind: 'areola'
    }))));

/** The exchange output that carries the soft cut-out of the general skin under the areolas. */
const CUTOUT_OUTPUT = 'areola_cutout';

module.exports = {
    AREOLA_RECIPE, AREOLA_GENERATION, FIXED_AREOLA_PARAMS, AREOLA_DEFINITIONS,
    AREOLA_COMPONENTS, CUTOUT_OUTPUT, groupNameOf
};
