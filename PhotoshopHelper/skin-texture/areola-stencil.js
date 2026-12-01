'use strict';

/** Validate areola_mask before it becomes part of a job's idempotency key: the stencil layer. */
function normalizeStencil(raw, fail) {
    if (raw === undefined) return null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 1 || !Object.hasOwn(raw, 'layer_id')
        || !Number.isSafeInteger(raw.layer_id) || raw.layer_id < 1) {
        fail('INVALID_AREOLA_MASK', 'areola_mask must be { layer_id } with the ID of the blue/yellow stencil layer.');
    }
    return { layer_id: raw.layer_id };
}

/** Merge two non-empty pixel rectangles. */
function unionRect(a, b) {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

function containsRect(outer, inner) {
    return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width
        && inner.y + inner.height <= outer.y + outer.height;
}

/** Place the cropped painted pixels in the shared formula patch without resizing them. */
function placeWeights(source, rect) {
    const weights = new Uint8Array(rect.width * rect.height * 2);
    const from = source.rect;
    for (let y = 0; y < from.height; y++) {
        const start = y * from.width * 2;
        const dest = ((from.y + y - rect.y) * rect.width + from.x - rect.x) * 2;
        weights.set(source.weights.subarray(start, start + from.width * 2), dest);
    }
    return weights;
}

/** Keep 100% of the general texture where both section 11 stencil weights are zero. */
function stencilCutout(weights) {
    const out = new Uint8Array(weights.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = 255 - Math.max(weights[i * 2], weights[i * 2 + 1]);
    return out;
}

function findStencilViolation(gray, rect, weights) {
    for (let i = 0; i < gray.length; i++) {
        if (gray[i] !== 128 && !weights[i * 2] && !weights[i * 2 + 1]) {
            return `byte ${gray[i]} at document pixel ${rect.x + i % rect.width},${rect.y + Math.floor(i / rect.width)}, outside the stencil`;
        }
    }
    return null;
}

module.exports = { containsRect, findStencilViolation, normalizeStencil, placeWeights, stencilCutout, unionRect };
