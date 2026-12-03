'use strict';

/**
 * Geometry of the areolas in a skin texture job (task20). Pure functions, no host dependencies,
 * so the same code is used by request validation, by the compute worker and by the tests.
 *
 * Contract section 11 (SkinBench variants/CONTRACT.md): an areola record describes the document,
 * not the patch. Its outline is an ellipse with centre, two half-axes and the turn of the first
 * half-axis from the x axis towards y (y points down), plus side-view pose fields (turn,
 * nippleProtrusionPx, nippleAxisDeg). Variants receive the painted blue/yellow stencil on its
 * bounding rectangle and promise that outside the painted stencil every byte of every layer is
 * exactly 128; Helper verifies that promise afterwards instead of trusting it.
 *
 * Coordinates: pixel (x, y) covers [x, x + 1) x [y, y + 1); its centre is (x + 0.5, y + 0.5).
 */

/** At most this many areolas per request: the tool contract accepts one or two records. */
const MAX_AREOLAS = 2;

/** Default nipple radius as a share of the long half-axis (the Fable variant's own default). */
const DEFAULT_NIPPLE_SHARE = 0.3;

/** A stable refusal code is separate from the explanation shown to the agent. */
class AreolaGeometryError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'AreolaGeometryError';
        this.code = code;
    }
}

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
const V2_FIELDS = ['turn', 'nippleProtrusionPx', 'nippleAxisDeg'];

/** Canonical section 11 fields. Omission, null and frontal defaults share a request key. */
function normalizeProjection(item, label, fail) {
    const turn = item.turn ?? [0, 0];
    if (!Array.isArray(turn) || turn.length !== 2 || !turn.every(isFiniteNumber) || Math.hypot(...turn) > 0.99) {
        fail(`${label}.turn must be [tx, ty] with a length from 0 to 0.99.`);
    }
    const protrusion = item.nippleProtrusionPx ?? 0;
    if (!isFiniteNumber(protrusion) || protrusion < 0 || protrusion > 1e6) {
        fail(`${label}.nippleProtrusionPx must be from 0 to 1000000.`);
    }
    const turned = turn.some(value => value !== 0);
    const axis = item.nippleAxisDeg ?? (turned ? Math.atan2(turn[1], turn[0]) * 180 / Math.PI : 0);
    if (!isFiniteNumber(axis) || Math.abs(axis) > 3600 || (!turned && protrusion && item.nippleAxisDeg == null)) {
        fail(`${label}.nippleAxisDeg must be from -3600 to 3600 and is required for positive protrusion with zero turn.`);
    }
    const projection = {};
    if (turned) projection.turn = [...turn];
    if (protrusion) projection.nippleProtrusionPx = protrusion;
    if (turned || protrusion || axis) projection.nippleAxisDeg = axis;
    return projection;
}

/** Only sideways geometry expands the area that may contain relief beyond an ellipse. */
function hasSideProjection(record) {
    return Boolean(record.turn?.some(value => value !== 0) || record.nippleProtrusionPx);
}

/**
 * Canonicalize the areola records of a request without moving or clipping them.
 * Missing optional members are filled with explicit values, so both variants receive the
 * same geometry: each variant has its own default nipple radius, and leaving it out would let
 * the two comparisons draw different nipples.
 *
 * @param {*} raw - Complete areola records (areola-sides.js builds them for every painted side).
 * @returns {{ areolas: object[], defaulted: object[] }} Canonical contract records, and per
 *   record which members Helper filled in.
 * @throws {AreolaGeometryError} INVALID_FIELDS with the member that is wrong.
 */
function normalizeAreolas(raw) {
    const fail = message => { throw new AreolaGeometryError('INVALID_FIELDS', message); };
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_AREOLAS) {
        fail(`fields.areolas must be an array of 1 to ${MAX_AREOLAS} areola records.`);
    }
    const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    const point = (value, label) => {
        if (!Array.isArray(value) || value.length !== 2 || !value.every(n => isFiniteNumber(n) && Math.abs(n) <= 1e7)) {
            fail(`${label} must be [x, y]: finite document pixel coordinates.`);
        }
        return [value[0], value[1]];
    };
    const areolas = [], defaulted = [];
    raw.forEach((item, index) => {
        const label = `fields.areolas[${index}]`;
        if (!isObject(item)) fail(`${label} must be an object.`);
        const unknown = Object.keys(item).filter(key => !['areola', 'nipple', 'nippleRadiusPx', ...V2_FIELDS].includes(key));
        if (unknown.length) fail(`${label} has unknown fields: ${unknown.join(', ')}.`);
        const filled = {};
        const outline = item.areola;
        if (!isObject(outline)) fail(`${label}.areola is required: { center, radii, angleDeg }.`);
        const unknownOutline = Object.keys(outline).filter(key => !['center', 'radii', 'angleDeg'].includes(key));
        if (unknownOutline.length) fail(`${label}.areola has unknown fields: ${unknownOutline.join(', ')}.`);
        const center = point(outline.center, `${label}.areola.center`);
        const radii = outline.radii;
        if (!Array.isArray(radii) || radii.length !== 2 || !radii.every(r => isFiniteNumber(r) && r >= 1 && r <= 1e6)) {
            fail(`${label}.areola.radii must be [rx, ry]: half-axes in pixels, each from 1 to 1000000.`);
        }
        let angleDeg = 0;
        if (outline.angleDeg !== undefined) {
            if (!isFiniteNumber(outline.angleDeg) || Math.abs(outline.angleDeg) > 3600) fail(`${label}.areola.angleDeg must be finite degrees.`);
            angleDeg = outline.angleDeg;
        }
        let nipple = center.slice();
        if (item.nipple !== undefined) nipple = point(item.nipple, `${label}.nipple`);
        else filled.nipple = 'centre of the areola';
        const longest = Math.max(radii[0], radii[1]);
        let nippleRadiusPx = Math.round(DEFAULT_NIPPLE_SHARE * longest * 100) / 100;
        if (item.nippleRadiusPx !== undefined) {
            if (!isFiniteNumber(item.nippleRadiusPx) || item.nippleRadiusPx < 0.25 || item.nippleRadiusPx > longest) {
                fail(`${label}.nippleRadiusPx must be from 0.25 pixels up to the longer half-axis (${longest}).`);
            }
            nippleRadiusPx = item.nippleRadiusPx;
        } else {
            filled.nippleRadiusPx = `${DEFAULT_NIPPLE_SHARE} of the longer half-axis`;
        }
        // Fixed member order keeps request keys independent of the agent's JSON order.
        areolas.push({ areola: { center, radii: [radii[0], radii[1]], angleDeg }, nipple, nippleRadiusPx,
            ...normalizeProjection(item, label, fail) });
        defaulted.push(filled);
    });
    return { areolas, defaulted };
}

/**
 * Check one variant's reported transition bands before anything is built from them.
 *
 * @param {*} transitions - Per areola, { innerScale, outerScale } as the variant reported them.
 * @param {number} count - Number of areolas in the request.
 * @param {string} who - Variant name for the message.
 * @returns {{innerScale: number, outerScale: number}[]}
 */
function checkTransitions(transitions, count, who) {
    if (!Array.isArray(transitions) || transitions.length !== count) {
        throw new Error(`${who}: diagnostics.areola.areolas must report one transition per areola (contract section 10).`);
    }
    return transitions.map((item, index) => {
        const inner = item && item.innerScale, outer = item && item.outerScale;
        if (!isFiniteNumber(inner) || !isFiniteNumber(outer) || inner <= 0 || outer <= inner) {
            throw new Error(`${who}: areola ${index} reported an invalid transition band ${JSON.stringify(item)}.`);
        }
        return { innerScale: inner, outerScale: outer };
    });
}

module.exports = {
    MAX_AREOLAS, DEFAULT_NIPPLE_SHARE, AreolaGeometryError,
    normalizeAreolas, hasSideProjection, checkTransitions
};
