'use strict';

/**
 * Tool texts and schemas added by task20 (areolas). Proposed to the author on 20 November 2026
 * (task20-output/mcp-texts-proposal.md in the planning folder); the approved task15 texts in
 * recipe-tool-contract.js are extended, not rewritten: each addition is appended to its text.
 * Updated for task25 on 21 November 2026 so fields.face mentions both formulas.
 * Rewritten for task35 on 1 December 2026: areolas always follow the blue/yellow stencil, the
 * numbers are the agent's optional estimates, and the texts are hints rather than procedures.
 * fields text updated on 8 December 2026 so the face points no longer read as optional estimates.
 */

const { AREOLA_DEFINITIONS, groupNameOf } = require('./areola-definitions');
const { ALLOW_AGENT_FORMULA_COMPARISON } = require('./recipe-tool-contract');

// Group names and order come from the pins, including which group starts visible.
const ORDERED = Object.values(AREOLA_DEFINITIONS);
const VISIBLE_GROUP = groupNameOf(ORDERED.find(d => d.visible));

const APPLY_PREFIX = ` A job with skin and areolas also adds the areola groups and the general skin cut-out, which follows the stencil. For areola_v1, task_id and job_id write an "Areolas" group without a group mask. "${VISIBLE_GROUP}" starts visible. The stencil layer goes hidden into the new group in the same History step. When the stencil already lay in a Skin group or a body-part folder, a new job replaces that group in place, keeping its seed, mask and the visibility chosen there. When it lay in an Areolas group that already holds the two Areola Formula groups, apply updates the pixels of the existing Nipple, Areola Tubercles and Areola Skin layers instead. Those layer IDs stay, the groups are not moved or deleted, and a user mask on those layers keeps its position, density, feather, enabled state and link.`;
const APPLY_COMPARISON = Object.freeze({
    enabled: ' Compare areola variants by showing exactly one areola group.',
    disabled: ' Leave both areola groups at their initial visibility. The person can compare them.'
});

// task35: the stencil is always there. The text gives facts and options; the agent decides.
const ADDITIONS = Object.freeze({
    start: ' When visible areolas or nipples appear on bare skin in the picture, texture them too rather than only cutting them out and leaving them smooth: they have their own formulas and follow a blue/yellow stencil layer (blue where the areola is visible, yellow where the nipple is visible; a side may have only one colour). Pass that stencil as areola_mask.layer_id with the chest job (or separately with recipe "areola_v1"). The person may have painted it, or ps_skin_texture_areola_stencil prepares it and can draw the shapes you are sure of, leaving the rest to the person (or asking them to paint it if you are unsure). The paint is the person\'s decision: use it as it is; if something looks off, tell the person. While visible, the stencil covers the breast in ps_get_image.'
        + ' fields.areolas is optional, one record per painted side, matched by its point (areola.center or nipple), else left to right. Useful estimates for a side view: turn ([tx,ty] away from the camera, length = sine of the angle from frontal) and nippleProtrusionPx (sideways stick-out; nippleAxisDeg when there is no turn). A full oval, nipple and nippleRadiusPx help when the paint shows only part of the areola. Anything left out comes from the paint; without turn and stick-out the drawing is frontal.'
        + ' recipe "areola_v1" computes only the two areola groups, in "Areolas". rect must contain the paint. params.areolaStrength (0-20, default 1) sets their strength.',
    status: ' With areolas, "areolas" lists the records sent to the formulas and where their values came from, the stencil layer and any stray paint left out, and per variant its version, SHA-256, visibility, transition band and the stencil it received. On an areola_v1 redo, replaces.in_place and replaces.layers_kept mean the existing Nipple, Areola Tubercles and Areola Skin layers keep their IDs and only their pixels are updated; the old groups are not deleted.',
    apply: APPLY_PREFIX + (ALLOW_AGENT_FORMULA_COMPARISON ? APPLY_COMPARISON.enabled : APPLY_COMPARISON.disabled),
    params: ' areolaStrength (0-20, default 1, for jobs with areolas).',
    recipe: 'Optional recipe. Default "skin_v2" computes both skin formulas plus the areolas of a stencil. "areola_v1" computes the areola groups only.',
    fields: 'face: six facial landmarks used by both skin formulas; pass them whenever the rect covers facial skin. areolas: optional estimates per painted side. Document coordinates.'
});

/**
 * Apply the task20 additions to the rendered task15 descriptions.
 * Optional allowAgentComparison parameter exists for unit tests verifying both states.
 */
function extendDescriptions(descriptions, allowAgentComparison = ALLOW_AGENT_FORMULA_COMPARISON) {
    return {
        ...descriptions,
        start: descriptions.start + ADDITIONS.start,
        status: descriptions.status + ADDITIONS.status,
        apply: descriptions.apply + APPLY_PREFIX + (allowAgentComparison ? APPLY_COMPARISON.enabled : APPLY_COMPARISON.disabled),
        params: descriptions.params + ADDITIONS.params,
        recipe: ADDITIONS.recipe,
        fields: ADDITIONS.fields
    };
}

const point = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 };

/** fields with the task15 face and the task20 areolas; at least one of them. */
function buildFieldsSchema(descriptions, faceSchema) {
    return {
        type: 'object', description: descriptions.fields,
        properties: {
            face: faceSchema.properties.face,
            areolas: {
                type: 'array', minItems: 1, maxItems: 2,
                description: 'Optional estimates per painted side in document pixels (contract sections 10 and 11). Missing values come from the stencil.',
                items: {
                    type: 'object',
                    properties: {
                        areola: {
                            type: 'object',
                            properties: {
                                center: point,
                                radii: { type: 'array', items: { type: 'number', minimum: 1 }, minItems: 2, maxItems: 2, description: 'Half-axes in pixels.' },
                                angleDeg: { type: 'number', description: 'Clockwise from +x (y down).' }
                            },
                            required: ['center', 'radii'], additionalProperties: false
                        },
                        nipple: point,
                        nippleRadiusPx: { type: 'number', minimum: 0.25 },
                        turn: { anyOf: [{ ...point, items: { type: 'number', minimum: -0.99, maximum: 0.99 } }, { type: 'null' }] },
                        nippleProtrusionPx: { type: ['number', 'null'], minimum: 0, maximum: 1000000 },
                        nippleAxisDeg: { type: ['number', 'null'], minimum: -3600, maximum: 3600, description: 'Clockwise from +x (y down).' }
                    },
                    additionalProperties: false
                }
            }
        },
        additionalProperties: false
    };
}

/** task35: the stencil layer that every areola job follows. */
const AREOLA_MASK_SCHEMA = {
    type: 'object',
    description: 'The blue/yellow stencil layer the areolas follow.',
    properties: { layer_id: { type: 'integer', minimum: 1 } },
    required: ['layer_id'], additionalProperties: false
};

const SHAPE_SCHEMA = {
    type: 'object',
    properties: {
        part: { type: 'string', enum: ['areola', 'nipple'] },
        points: { type: 'array', minItems: 3, maxItems: 64, items: point, description: 'Polygon in document pixels.' },
        ellipse: { type: 'object', properties: {
            center: point,
            radii: { type: 'array', items: { type: 'number', minimum: 0.5 }, minItems: 2, maxItems: 2 },
            angleDeg: { type: 'number' }
        }, required: ['center', 'radii'], additionalProperties: false }
    },
    required: ['part'], additionalProperties: false
};

function buildStencilTool() {
    return {
        name: 'ps_skin_texture_areola_stencil',
        description: 'Prepare or show the blue/yellow areola stencil layer and select the Brush: blue (#0066FF) for the visible areola, yellow (#FFE600) for the visible nipple, X swaps them. Without layer_id Helper reuses or creates its top layer "Areola stencil [blue / yellow]"; layer_id names another transparent pixel layer, such as one the person painted. shapes draws areas you are sure of (polygons or ellipses in document pixels) only where their rectangle on the layer is still empty; otherwise nothing is drawn. One call can hold the areola and nipple of a side. The person can paint the rest. Part of the experimental skin texture feature; see ps_skin_texture_start for its current testing scope.',
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'string' },
                layer_id: { type: 'integer', minimum: 1 },
                shapes: { type: 'array', minItems: 1, maxItems: 8, items: SHAPE_SCHEMA }
            },
            required: ['task_id'], additionalProperties: false
        }
    };
}

const SOURCE_ENTRY = {
    type: 'object',
    properties: { kind: { type: 'string', enum: ['measured', 'given', 'estimated', 'default'] }, note: { type: 'string', maxLength: 300 } },
    required: ['kind'], additionalProperties: false
};

const SOURCES_SCHEMA = {
    type: 'object',
    description: 'Where each parameter came from; repeated in the job result.',
    properties: { geometry: SOURCE_ENTRY, nipple: SOURCE_ENTRY, scale: SOURCE_ENTRY, light: SOURCE_ENTRY },
    additionalProperties: false
};

module.exports = { extendDescriptions, buildFieldsSchema, AREOLA_MASK_SCHEMA, SOURCES_SCHEMA, buildStencilTool };
