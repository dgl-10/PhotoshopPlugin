'use strict';

/**
 * Public recipe metadata for the second generation of skin formulas.
 * The compiled .wasm binaries ship in this repository and the installer under
 * LICENSE-SKIN-TEXTURE.txt while formula source code remains private; this module
 * contains no formula mathematics.
 * Component order is the Photoshop panel order, from top to bottom, and sourceLayerId
 * connects each product component to the unchanged SkinBench ABI response.
 */
const DEFAULT_RECIPE = 'skin_v2';
const FORMULA_DEFINITIONS = Object.freeze({
    formula_1: Object.freeze({
        id: 'formula_1', version: 2, name: 'Formula 1', visible: true,
        variant: 'skin_formula_1', variantVersion: '2.0.0', fileName: 'skin_formula_1.wasm',
        sha256: 'b1cb703eb7c097a32eb667a1f78690971ac20b9aceb18364797d25eb8bf814d5',
        fields: Object.freeze({ face: true }),
        layers: Object.freeze([
            Object.freeze({ output: 'pores', sourceLayerId: 'pores', layerName: 'Pores', blendMode: 'linear_light', opacity: 0.5 }),
            Object.freeze({ output: 'unevenness', sourceLayerId: 'unevenness', layerName: 'Unevenness', blendMode: 'linear_light', opacity: 0.5 })
        ])
    }),
    formula_2: Object.freeze({
        id: 'formula_2', version: 2, name: 'Formula 2', visible: false,
        // Author's decision of 10 December 2026 after live checks: Formula 2 was too strong at 100%.
        // groupOpacity is the formula group's opacity as a fraction; absent means 1 (100%).
        groupOpacity: 0.75,
        variant: 'skin_formula_2', variantVersion: '2.0.0', fileName: 'skin_formula_2.wasm',
        sha256: '82a137f1d15f44b950582ed02adc27d482111236eb72a179b63629d0da06d9eb',
        // task25: both face-aware v2 formulas receive the same six-point fields.face input.
        fields: Object.freeze({ face: true }),
        layers: Object.freeze([
            Object.freeze({ output: 'pores', sourceLayerId: 'pores', layerName: 'Pores', blendMode: 'linear_light', opacity: 0.5 }),
            Object.freeze({ output: 'furrows', sourceLayerId: 'furrows', layerName: 'Furrows', blendMode: 'linear_light', opacity: 0.5 })
        ])
    })
});

// Flatten once so validation, exchange encoding and Photoshop assembly share one contract.
const RECIPE_COMPONENTS = Object.freeze(Object.values(FORMULA_DEFINITIONS).flatMap(formula =>
    formula.layers.map(layer => Object.freeze({
        ...layer, formulaId: formula.id, formulaName: formula.name,
        formulaVersion: formula.version, componentKey: `${formula.id}_${layer.output}`,
        subfolder: formula.name, visible: formula.visible, groupOpacity: formula.groupOpacity
    }))));

module.exports = { DEFAULT_RECIPE, FORMULA_DEFINITIONS, RECIPE_COMPONENTS };
