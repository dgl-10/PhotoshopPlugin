'use strict';

/**
 * task35: areola numbers when the stencil is always there.
 *
 * The blue/yellow stencil says where the texture goes. The formulas still need the numbers of
 * contract sections 10 and 11 for each painted side: the full oval, the nipple point and radius,
 * and for a side view the turn and the nipple's stick-out. The agent may give any of them in
 * fields.areolas as estimates; whatever it leaves out comes from the paint, and without a turn
 * or a stick-out the drawing is frontal. A side painted only yellow gets the same oval in every
 * case: a circle around the nipple whose radius is the nipple radius / DEFAULT_NIPPLE_SHARE.
 */

const geometry = require('./areola-geometry');

const HINT_KEYS = Object.freeze(['areola', 'nipple', 'nippleRadiusPx', 'turn', 'nippleProtrusionPx', 'nippleAxisDeg']);

const fail = (code, message) => { throw new geometry.AreolaGeometryError(code, message); };

/**
 * Validate the agent's optional numbers and give them a fixed member order for the request key.
 *
 * @param {*} raw - fields.areolas as sent.
 * @returns {object[]} Canonical hints; only the members the agent supplied.
 * @throws {AreolaGeometryError} INVALID_FIELDS.
 */
function normalizeHints(raw) {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > geometry.MAX_AREOLAS) {
        fail('INVALID_FIELDS', `fields.areolas must be an array of 1 to ${geometry.MAX_AREOLAS} records.`);
    }
    raw.forEach((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) fail('INVALID_FIELDS', `fields.areolas[${index}] must be an object.`);
        const unknown = Object.keys(item).filter(key => !HINT_KEYS.includes(key));
        if (unknown.length) fail('INVALID_FIELDS', `fields.areolas[${index}] has unknown fields: ${unknown.join(', ')}.`);
    });
    // The section 10/11 checks run on a probe record; a missing oval is replaced by a large
    // placeholder only for the check, so a given nipple radius is never compared with it.
    const probes = raw.map(item => ({ ...item, areola: item.areola ?? { center: [0, 0], radii: [1e6, 1e6] } }));
    const checked = geometry.normalizeAreolas(probes).areolas;
    return raw.map((item, index) => {
        const record = checked[index];
        const hint = {};
        if (item.areola !== undefined) hint.areola = record.areola;
        if (item.nipple !== undefined) hint.nipple = record.nipple;
        if (item.nippleRadiusPx !== undefined) hint.nippleRadiusPx = record.nippleRadiusPx;
        for (const key of ['turn', 'nippleProtrusionPx', 'nippleAxisDeg']) if (record[key] !== undefined) hint[key] = record[key];
        return hint;
    });
}

/** The point the agent gave for a record, used to find its painted side. */
function anchorOf(hint) {
    return hint.areola ? hint.areola.center : hint.nipple || null;
}

/**
 * A record describes a painted side, so its point must lie near that paint: within the size of the
 * painted area, plus the record's own oval when it gives one (a mostly hidden areola may have
 * its centre beside the visible crescent). Sides without a box (built by hand) are not checked.
 */
function checkNear(hint, side, index) {
    if (!side.box) return;
    const [x, y] = anchorOf(hint), b = side.box;
    const dx = Math.max(b.x - x, 0, x - (b.x + b.width)), dy = Math.max(b.y - y, 0, y - (b.y + b.height));
    const reach = Math.max(b.width, b.height) + (hint.areola ? Math.max(...hint.areola.radii) : 0);
    if (Math.hypot(dx, dy) > reach) {
        fail('AREOLA_STENCIL_SIDES', `fields.areolas[${index}] at [${Math.round(x)}, ${Math.round(y)}] lies far from the painted areas of the stencil; the area it was matched to covers ${JSON.stringify(b)}.`);
    }
}

/** Which painted side each hint describes: records with a point by distance, the rest left to right. */
function assignHints(hints, sides) {
    if (hints.length > sides.length) {
        fail('AREOLA_STENCIL_SIDES', `fields.areolas has ${hints.length} records, but the stencil has ${sides.length} painted area${sides.length === 1 ? '' : 's'}.`);
    }
    const sideOf = new Array(hints.length).fill(-1);
    const taken = new Set();
    const pointed = hints.flatMap((hint, h) => (anchorOf(hint) ? [h] : []));
    const pairs = pointed.flatMap(h => sides.map((side, s) => {
        const a = anchorOf(hints[h]), c = (side.areola || side.nipple).center;
        return { h, s, distance: Math.hypot(a[0] - c[0], a[1] - c[1]) };
    })).sort((a, b) => a.distance - b.distance);
    for (const { h, s } of pairs) {
        if (sideOf[h] >= 0 || taken.has(s)) continue;
        sideOf[h] = s;
        taken.add(s);
    }
    pointed.forEach(h => checkNear(hints[h], sides[sideOf[h]], h));
    const rest = hints.flatMap((_, h) => (sideOf[h] < 0 ? [h] : []));
    if (rest.length) {
        const free = sides.flatMap((_, s) => (taken.has(s) ? [] : [s]));
        if (rest.length !== free.length) {
            fail('AREOLA_STENCIL_SIDES', `fields.areolas[${rest[0]}] has neither areola nor nipple, so it cannot be matched to one of the ${free.length} remaining painted areas.`);
        }
        rest.forEach((h, i) => { sideOf[h] = free[i]; });
    }
    return sideOf;
}

/**
 * One contract record per painted side, left to right.
 *
 * @param {object[]|undefined} hints - Canonical hints (normalizeHints) or nothing.
 * @param {object[]} sides - From the stencil reader: { areola: oval|null, nipple: {center, radius}|null }.
 * @returns {{ records: object[], from: object[] }} Canonical records and, per record, where
 *   the oval, the nipple and the pose came from.
 */
function recordsForSides(hints, sides) {
    if (!sides.length) fail('AREOLA_STENCIL_EMPTY', 'The stencil layer has no blue or yellow paint.');
    const given = hints || [];
    const sideOf = assignHints(given, sides);
    const raw = [], from = [];
    sides.forEach((side, s) => {
        const hint = given[sideOf.indexOf(s)] || {};
        let nippleRadius = hint.nippleRadiusPx ?? side.nipple?.radius;
        const nipple = hint.nipple ?? side.nipple?.center;
        let areola = hint.areola ?? side.areola;
        let oval = hint.areola ? 'agent' : side.areola ? 'stencil' : null;
        if (!areola) {
            // Nipple-only side: both formulas still need an oval for scale and local coordinates.
            // The empty blue channel keeps the areola out of the picture.
            const halfAxis = Math.max(1, Math.min(1e6, nippleRadius / geometry.DEFAULT_NIPPLE_SHARE));
            areola = { center: nipple, radii: [halfAxis, halfAxis], angleDeg: 0 };
            oval = 'circle around the nipple';
        }
        const longest = Math.max(...areola.radii);
        if (nippleRadius !== undefined) nippleRadius = Math.min(longest, Math.max(0.25, nippleRadius));
        const record = { areola: { center: areola.center, radii: areola.radii.map(r => Math.max(1, r)), angleDeg: areola.angleDeg ?? 0 } };
        if (nipple) record.nipple = nipple;
        if (nippleRadius !== undefined) record.nippleRadiusPx = nippleRadius;
        for (const key of ['turn', 'nippleProtrusionPx', 'nippleAxisDeg']) if (hint[key] !== undefined) record[key] = hint[key];
        raw.push(record);
        from.push({
            oval,
            nipple: hint.nipple ? 'agent' : side.nipple ? 'stencil' : 'centre of the oval',
            pose: geometry.hasSideProjection(record) ? 'agent' : 'frontal'
        });
    });
    return { records: geometry.normalizeAreolas(raw).areolas, from };
}

module.exports = { normalizeHints, recordsForSides };
