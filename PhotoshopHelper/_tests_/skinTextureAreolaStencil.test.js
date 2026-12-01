'use strict';

/**
 * task35, "areolas: the stencil is always there": the blue/yellow stencil reader, the numbers
 * per painted side, the agent's own rasterizer, the stencil tool, and the start/apply path that
 * follows the stencil. All pixels are built here, synthetically; no photo is used.
 *
 * Reader, side and rasterizer tests need no private binary. The tool and job tests run the real
 * scripts on the fake Photoshop and, for the jobs, the real private areola binaries; they are
 * skipped with a reason in a checkout that lacks them.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { decodePaint, weightsOf } = require('../skin-texture/areola-markup');
const { recordsForSides, normalizeHints } = require('../skin-texture/areola-sides');
const stencilPaint = require('../skin-texture/areola-stencil-paint');
const { stencilCutout } = require('../skin-texture/areola-stencil');
const recipe = require('../skin-texture/recipe-request');
const { makeHarness } = require('./skinTextureFakes');
const support = require('./skinTextureAreolasSupport');

const { BLUE, YELLOW, paintShapes, alphaBounds, addStencil } = support;
const RED = [255, 0, 0];
const GREY = [128, 128, 128];
const MAGENTA = [220, 0, 220];

// ---- Helpers ---------------------------------------------------------------------------------

/** Read synthetic paint the way the stencil reader does: RGBA pixels of a window of the document. */
function decode(shapes) {
    const window = paintShapes(shapes);
    assert.ok(window.left >= 0 && window.top >= 0, 'the test paint lies on the canvas');
    const result = decodePaint(window.data, 4, { x: window.left, y: window.top, width: window.width, height: window.height });
    return { window, ...result };
}

/** Number of painted (alpha above zero) pixels of shapes painted alone. */
function paintedPixels(shapes) {
    const { data } = paintShapes(shapes);
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count++;
    return count;
}

/** The two weights of one document pixel from a decoded result. */
function weightsAt(result, x, y) {
    const { rect, weights } = result;
    if (x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height) return [0, 0];
    const at = ((y - rect.y) * rect.width + x - rect.x) * 2;
    return [weights[at], weights[at + 1]];
}

const close = (actual, expected, tolerance, label) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not within ${tolerance} of ${expected}`);

/** A big blue oval with a yellow nipple on it. */
const side = (cx, cy) => [
    { color: BLUE, center: [cx, cy], radii: [40, 30] },
    { color: YELLOW, center: [cx + 2, cy + 1], radii: [8, 8] }
];

// ---- 1. The reader ---------------------------------------------------------------------------

test('reader: a small drop far from the painted sides is left out without a refusal, in the weights and the cut-out', () => {
    const drop = { color: BLUE, center: [160, 60], radii: [3, 3] };
    const result = decode([...side(60, 60), ...side(260, 60), drop]);
    assert.equal(result.sides.length, 2, 'the drop is no side');
    assert.equal(result.ignoredPx, paintedPixels([drop]), 'every pixel of the drop is counted as left out');
    // The drop lies between the two sides, inside the rectangle of the kept paint.
    const without = paintShapes([...side(60, 60), ...side(260, 60)]);
    assert.deepEqual(result.rect, alphaBounds(without));
    assert.ok(160 >= result.rect.x && 160 < result.rect.x + result.rect.width);
    assert.deepEqual(weightsAt(result, 160, 60), [0, 0], 'the drop has no weight');
    assert.deepEqual(weightsAt(result, 159, 61), [0, 0]);
    const cutout = stencilCutout(result.weights);
    assert.equal(cutout[(60 - result.rect.y) * result.rect.width + 160 - result.rect.x], 255, 'the general texture is kept under the drop');
    // Everything else is still painted: the two sides keep their weights.
    assert.deepEqual(weightsAt(result, 60, 50), [255, 0]);
    assert.deepEqual(weightsAt(result, 262, 61), [0, 255]);
});

test('reader: a dust-sized drop outside the kept paint does not widen the rectangle', () => {
    // Four pixels next to a side of about 3800: far below 0.2 % of the largest area.
    const drop = { color: YELLOW, center: [500, 300], radii: [1, 1] };
    const result = decode([...side(80, 70), drop]);
    assert.equal(result.sides.length, 1);
    assert.deepEqual(result.rect, alphaBounds(paintShapes(side(80, 70))));
    assert.equal(result.ignoredPx, paintedPixels([drop]));
    assert.equal(paintedPixels([drop]), 4);
});

test('reader: a broken stroke stays one painted side', () => {
    const window = paintShapes([{ color: BLUE, center: [100, 80], radii: [45, 30] }]);
    // Cut a three pixel wide gap through the middle: two separate pieces of paint.
    for (let y = 0; y < window.height; y++) {
        for (let x = 100 - 1 - window.left; x <= 100 + 1 - window.left; x++) window.data[(y * window.width + x) * 4 + 3] = 0;
    }
    const result = decodePaint(window.data, 4, { x: window.left, y: window.top, width: window.width, height: window.height });
    assert.equal(result.sides.length, 1, 'close pieces are one side');
    assert.equal(result.ignoredPx, 0);
    const [only] = result.sides;
    close(only.areola.center[0], 100, 1.5, 'centre x spans both pieces');
    close(only.areola.center[1], 80, 1, 'centre y');
    assert.ok(only.areola.radii[0] > 42, `the oval spans both pieces (${only.areola.radii})`);
    assert.equal(only.nipple, null);
});

test('reader: three large painted areas keep the two largest, the third is left out and counted', () => {
    const big = { color: BLUE, center: [80, 80], radii: [40, 30] };
    const second = { color: BLUE, center: [260, 80], radii: [38, 28] };
    const third = { color: BLUE, center: [170, 220], radii: [30, 20] };
    const result = decode([big, third, second]);
    assert.equal(result.sides.length, 2);
    assert.deepEqual(result.sides.map(item => Math.round(item.areola.center[0])), [80, 260], 'the two largest, left to right');
    assert.equal(result.ignoredPx, paintedPixels([third]));
    assert.deepEqual(weightsAt(result, 170, 220), [0, 0]);
    assert.ok(result.rect.y + result.rect.height <= 220, 'the rectangle is that of the kept paint only');
});

test('reader: soft yellow over opaque blue leaves no hole at the base of the nipple', () => {
    const blue = { color: BLUE, center: [100, 100], radii: [50, 40] };
    const nipple = { color: YELLOW, center: [100, 100], radii: [12, 12], fade: 6 };
    const result = decode([blue, nipple]);
    let mixed = 0, lowest = 255;
    for (let y = 100 - 12; y < 100 + 12; y++) {
        for (let x = 100 - 12; x < 100 + 12; x++) {
            if (Math.hypot(x + 0.5 - 100, y + 0.5 - 100) >= 12) continue;
            const [areola, nipplePart] = weightsAt(result, x, y);
            lowest = Math.min(lowest, Math.max(areola, nipplePart));
            if (areola > 0 && nipplePart > 0) mixed++;
        }
    }
    assert.ok(mixed > 20, `the soft edge produced blue/yellow mixes (${mixed})`);
    assert.ok(lowest >= 250, `the larger of the two weights stays high across the join (lowest ${lowest})`);
    // A mixed pixel counts for both parts at once.
    const [a, n] = weightsOf(127, 166, 127, 255);
    assert.ok(a > 200 && n > 200, `an even blue/yellow mix is both: ${a}, ${n}`);
});

test('reader: hues are split as the contract says, each pure hue gives one weight', () => {
    assert.deepEqual(weightsOf(0, 102, 255, 255), [255, 0], 'blue is areola');
    assert.deepEqual(weightsOf(0, 200, 230, 255), [255, 0], 'cyan is areola');
    assert.deepEqual(weightsOf(255, 230, 0, 255), [0, 255], 'warm yellow is nipple');
    assert.deepEqual(weightsOf(255, 140, 0, 255), [0, 255], 'orange is still nipple');
    assert.equal(weightsOf(255, 0, 0, 255), null, 'red is not stencil paint');
    assert.equal(weightsOf(128, 128, 128, 255), null, 'grey is not stencil paint');
    assert.equal(weightsOf(220, 0, 220, 255), null, 'magenta is not stencil paint');
    assert.equal(weightsOf(0, 102, 255, 0), null, 'a fully transparent pixel is not paint');
    // Alpha is the weight: half-transparent blue is half an areola.
    assert.deepEqual(weightsOf(0, 102, 255, 128), [128, 0]);
});

test('reader: a side painted only blue has an oval and no nipple', () => {
    const result = decode([{ color: BLUE, center: [90, 70], radii: [40, 28], angleDeg: 15 }]);
    assert.equal(result.sides.length, 1);
    const [only] = result.sides;
    assert.equal(only.nipple, null);
    close(only.areola.center[0], 90, 0.7, 'centre x');
    close(only.areola.center[1], 70, 0.7, 'centre y');
    close(Math.max(...only.areola.radii), 40, 1.5, 'long radius');
    close(Math.min(...only.areola.radii), 28, 1.5, 'short radius');
    for (let i = 1; i < result.weights.length; i += 2) assert.equal(result.weights[i], 0, 'no nipple weight anywhere');
});

test('reader: a side painted only yellow has a nipple and no oval', () => {
    const result = decode([{ color: YELLOW, center: [90, 70], radii: [9, 9] }]);
    assert.equal(result.sides.length, 1);
    const [only] = result.sides;
    assert.equal(only.areola, null);
    close(only.nipple.center[0], 90, 0.7, 'nipple x');
    close(only.nipple.center[1], 70, 0.7, 'nipple y');
    close(only.nipple.radius, 9, 1, 'nipple radius');
    for (let i = 0; i < result.weights.length; i += 2) assert.equal(result.weights[i], 0, 'no areola weight anywhere');
});

/** decodePaint over shapes painted into one window, with the reader's own arguments. */
function decodeRaw(shapes, anchors = [], wholeCanvas = false) {
    const window = paintShapes(shapes);
    return decodePaint(window.data, 4, { x: window.left, y: window.top, width: window.width, height: window.height }, anchors, wholeCanvas);
}

test('reader: foreign hues smaller than the blue and yellow paint are ignored', () => {
    const blue = { color: BLUE, center: [200, 180], radii: [50, 35] };
    const result = decode([
        { color: RED, center: [60, 60], radii: [20, 15] },
        { color: GREY, center: [200, 60], radii: [20, 15] },
        { color: MAGENTA, center: [330, 60], radii: [15, 15] },
        blue
    ]);
    assert.equal(result.sides.length, 1, 'only the blue oval is a side');
    assert.equal(result.ignoredPx, 0, 'foreign hues are not stray paint, they are not paint at all');
    assert.deepEqual(result.rect, alphaBounds(paintShapes([blue])));
    assert.deepEqual(weightsAt(result, 60, 60), [0, 0]);
    assert.deepEqual(weightsAt(result, 200, 60), [0, 0]);
});

test('reader: a layer that holds mostly other colours is not a stencil (AREOLA_STENCIL_NOT_STENCIL)', () => {
    // A little blue on a big red area: fewer than half of the painted pixels read as stencil paint.
    const shapes = [{ color: RED, center: [150, 120], radii: [100, 80] }, { color: BLUE, center: [150, 120], radii: [20, 15] }];
    assert.throws(() => decode(shapes), error => error.code === 'AREOLA_STENCIL_NOT_STENCIL' && /mostly colours other than blue and yellow/.test(error.message));
    // Just over half is still a stencil.
    const half = decode([{ color: RED, center: [60, 60], radii: [30, 30] }, { color: BLUE, center: [200, 60], radii: [40, 30] }]);
    assert.equal(half.sides.length, 1);
});

test('reader: a layer with only foreign hues is empty, not "not a stencil"', () => {
    const shapes = [{ color: RED, center: [60, 60], radii: [20, 20] }, { color: GREY, center: [140, 60], radii: [20, 20] }];
    assert.throws(() => decode(shapes), error => error.code === 'AREOLA_STENCIL_EMPTY');
});

test('reader: an opaque layer over the whole canvas is a picture, a small opaque shape is paint', () => {
    const width = 120, height = 90;
    const opaque = (r, g, b) => {
        const data = new Uint8Array(width * height * 4);
        for (let i = 0; i < width * height; i++) data.set([r, g, b, 255], i * 4);
        return data;
    };
    const crop = { x: 0, y: 0, width, height };
    // Every pixel opaque, and the read is the whole canvas: refused, even though every pixel is blue.
    assert.throws(() => decodePaint(opaque(0, 102, 255), 4, crop, [], true),
        error => error.code === 'AREOLA_STENCIL_NOT_STENCIL' && /no transparent pixels/.test(error.message));
    // The same pixels as a window that is not the whole canvas are a (large) opaque shape: paint.
    const shape = decodePaint(opaque(0, 102, 255), 4, crop, [], false);
    assert.equal(shape.sides.length, 1);
    assert.deepEqual(shape.rect, { x: 0, y: 0, width, height });
    // A whole-canvas read that has transparent pixels is a normal stencil.
    const data = opaque(0, 102, 255);
    data.fill(0, 0, 40 * 4);
    assert.equal(decodePaint(data, 4, crop, [], true).sides.length, 1);
    // A small opaque rectangle on a transparent canvas is paint.
    const small = new Uint8Array(width * height * 4);
    for (let y = 30; y < 60; y++) for (let x = 40; x < 90; x++) small.set([255, 230, 0, 255], (y * width + x) * 4);
    const result = decodePaint(small, 4, crop, [], true);
    assert.deepEqual(result.rect, { x: 40, y: 30, width: 50, height: 30 });
    assert.equal(result.sides.length, 1);
    assert.equal(result.sides[0].areola, null);
});

test('reader: a small deliberate side, a yellow-only nipple of about 20 x 12 pixels beside a large areola, is kept', () => {
    const areola = { color: BLUE, center: [150, 150], radii: [120, 100] };
    const nipple = { color: YELLOW, center: [560, 150], radii: [10, 6] };
    const result = decode([areola, nipple]);
    assert.equal(result.sides.length, 2, 'both are sides');
    assert.equal(result.ignoredPx, 0);
    assert.deepEqual(result.ignoredBoxes, []);
    const [big, small] = result.sides;
    assert.equal(big.nipple, null);
    assert.equal(small.areola, null);
    close(small.nipple.center[0], 560, 0.7, 'small side x');
    close(small.nipple.center[1], 150, 0.7, 'small side y');
    assert.ok(paintedPixels([nipple]) / paintedPixels([areola]) < 0.01, 'it is a small share of the large area, yet kept');
    assert.deepEqual(weightsAt(result, 560, 150), [0, 255]);
});

test('reader: an area the agent points at is kept even when tiny; one it does not point at is dust', () => {
    const big = { color: BLUE, center: [100, 100], radii: [45, 35] };
    const speck = { color: YELLOW, center: [400, 100], radii: [1, 1] };
    const speckBox = alphaBounds(paintShapes([speck]));
    assert.equal(decode([big, speck]).sides.length, 1, 'without an anchor the speck is dust');
    const pointed = decodeRaw([big, speck], [[400, 100]]);
    assert.equal(pointed.sides.length, 2, 'an anchor on the speck keeps it');
    assert.equal(pointed.ignoredPx, 0);
    assert.deepEqual(pointed.sides[1].box, speckBox, 'the side reports its box in document pixels');
    // An anchor just outside the speck, within the size of its box, still points at it.
    assert.equal(decodeRaw([big, speck], [[402, 100]]).sides.length, 2);
    // An anchor far from the speck, on the big side, points at the big side only.
    const far = decodeRaw([big, speck], [[100, 100]]);
    assert.equal(far.sides.length, 1);
    assert.equal(far.ignoredPx, 4);
    // Only two sides are ever kept: with three tiny areas and two anchors, the unpointed one goes.
    const third = { color: YELLOW, center: [300, 200], radii: [1, 1] };
    const three = decodeRaw([big, speck, third], [[400, 100], [300, 200]]);
    assert.equal(three.sides.length, 2);
    assert.equal(three.ignoredPx, paintedPixels([big]), 'the pointed specks outrank the large area when only two are kept');
});

test('reader: the left-out areas are reported as boxes in document pixels, at most four of them', () => {
    const big = { color: BLUE, center: [100, 100], radii: [45, 35] };
    const drops = [[300, 40], [330, 150], [360, 60], [390, 160], [420, 100], [450, 30]]
        .map(([x, y]) => ({ color: YELLOW, center: [x, y], radii: [1, 1] }));
    const result = decode([big, ...drops]);
    assert.equal(result.sides.length, 1);
    assert.equal(result.ignoredPx, 4 * drops.length, 'every left-out pixel is counted');
    assert.equal(result.ignoredBoxes.length, 4, 'but only four boxes are reported');
    const known = drops.map(drop => alphaBounds(paintShapes([drop])));
    for (const box of result.ignoredBoxes) {
        assert.ok(known.some(item => JSON.stringify(item) === JSON.stringify(box)), `unexpected box ${JSON.stringify(box)}`);
    }
    assert.equal(new Set(result.ignoredBoxes.map(box => JSON.stringify(box))).size, 4, 'four different areas');
    assert.deepEqual(decode([big]).ignoredBoxes, []);
});

// ---- 2. Numbers per painted side ---------------------------------------------------------------

const OVAL_L = { center: [100, 100], radii: [40, 30], angleDeg: 0 };
const OVAL_R = { center: [300, 100], radii: [38, 28], angleDeg: 0 };
const SIDES = [
    { areola: OVAL_L, nipple: { center: [102, 101], radius: 8 } },
    { areola: OVAL_R, nipple: { center: [298, 99], radius: 7 } }
];

test('sides: hints with a point go to the nearest painted side, whatever their order', () => {
    const { records, from } = recordsForSides([
        { nipple: [296, 100], turn: [0.5, 0], nippleProtrusionPx: 6 },
        { areola: { center: [104, 98], radii: [41, 29], angleDeg: 3 }, nippleRadiusPx: 5 }
    ], SIDES);
    assert.equal(records.length, 2);
    // Records come out left to right; the first (right-hand) hint landed on the right side.
    assert.deepEqual(records[0].areola, { center: [104, 98], radii: [41, 29], angleDeg: 3 }, 'the left side got the oval hint');
    assert.equal(records[0].nippleRadiusPx, 5);
    assert.equal(records[0].turn, undefined);
    assert.deepEqual(records[1].areola, OVAL_R, 'the right side keeps its painted oval');
    assert.deepEqual(records[1].turn, [0.5, 0]);
    assert.equal(records[1].nippleProtrusionPx, 6);
    assert.deepEqual(records[1].nipple, [296, 100], 'the nipple hint beats the painted nipple');
    assert.deepEqual(from, [
        { oval: 'agent', nipple: 'stencil', pose: 'frontal' },
        { oval: 'stencil', nipple: 'agent', pose: 'agent' }
    ]);
});

test('sides: hints without a point go left to right', () => {
    const { records, from } = recordsForSides([{ turn: [0.6, 0] }, { nippleRadiusPx: 3 }], SIDES);
    assert.deepEqual(records[0].turn, [0.6, 0]);
    assert.equal(records[0].nippleRadiusPx, 8, 'the painted radius where the hint is silent');
    assert.equal(records[1].turn, undefined);
    assert.equal(records[1].nippleRadiusPx, 3);
    assert.deepEqual(from.map(item => item.pose), ['agent', 'frontal']);
    // In a mixed list the record with a point is placed by distance first; the pointless one then
    // takes the side that is left (see the next test for the left-to-right case with a clear answer).
    const mixed = recordsForSides([{ nippleRadiusPx: 3 }, { nipple: [100, 100], nippleRadiusPx: 4 }], SIDES).records;
    assert.equal(mixed[0].nippleRadiusPx, 4, 'the left side took the record that points at it');
    assert.deepEqual(mixed[0].nipple, [100, 100]);
    assert.equal(mixed[1].nippleRadiusPx, 3, 'the remaining pointless record went to the remaining side');
});

/** Two painted sides with boxes, far apart: x about 200 and x about 800. */
const FAR_SIDES = [
    { areola: { center: [200, 200], radii: [50, 40], angleDeg: 0 }, nipple: { center: [203, 199], radius: 6 }, box: { x: 150, y: 160, width: 100, height: 80 } },
    { areola: { center: [800, 200], radii: [50, 40], angleDeg: 0 }, nipple: { center: [797, 201], radius: 6 }, box: { x: 750, y: 160, width: 100, height: 80 } }
];

test('sides: records with a point are placed by distance first, the rest go left to right onto the remaining sides', () => {
    // The record without a point is first in the list, yet the one with a point takes the left side.
    const { records, from } = recordsForSides([{ turn: [0.5, 0] }, { nipple: [205, 198] }], FAR_SIDES);
    assert.deepEqual(records[0].nipple, [205, 198], 'the nipple record is on the left side');
    assert.equal(records[0].turn, undefined);
    assert.deepEqual(records[1].turn, [0.5, 0], 'the turn record is on the remaining right side');
    assert.deepEqual(from.map(item => item.pose), ['frontal', 'agent']);
    // A pointed record on the right pushes the pointless one to the left.
    const other = recordsForSides([{ turn: [0.5, 0] }, { nipple: [795, 200] }], FAR_SIDES).records;
    assert.deepEqual(other[0].turn, [0.5, 0]);
    assert.deepEqual(other[1].nipple, [795, 200]);
    // Several pointless records with fewer sides left than records is not possible; with more sides left it is refused.
    assert.throws(() => recordsForSides([{ turn: [0.5, 0] }], FAR_SIDES),
        error => error.code === 'AREOLA_STENCIL_SIDES' && /remaining painted areas/.test(error.message));
    assert.throws(() => recordsForSides([{ turn: [0.5, 0] }, { nipple: [205, 198] }, { turn: [0.1, 0] }], FAR_SIDES),
        error => error.code === 'AREOLA_STENCIL_SIDES');
});

test('sides: every record with a point must lie near its painted area, also in a mixed list', () => {
    const far = { nipple: [500, 520] };
    assert.throws(() => recordsForSides([far], FAR_SIDES),
        error => error.code === 'AREOLA_STENCIL_SIDES' && /fields\.areolas\[0\].*far from the painted areas/.test(error.message));
    // The same point in a mixed list: the record with the point is still checked.
    assert.throws(() => recordsForSides([{ turn: [0.5, 0] }, far], FAR_SIDES),
        error => error.code === 'AREOLA_STENCIL_SIDES' && /fields\.areolas\[1\].*far from the painted areas/.test(error.message));
    assert.throws(() => recordsForSides([{ areola: { center: [5000, 5000], radii: [30, 20], angleDeg: 0 } }], FAR_SIDES),
        error => error.code === 'AREOLA_STENCIL_SIDES');
    // A mostly hidden areola may have its centre beside the visible crescent: its own radius is allowed for.
    const crescent = { areola: { center: [330, 200], radii: [100, 90], angleDeg: 0 } };
    assert.equal(recordsForSides([crescent], FAR_SIDES).records.length, 2);
    // Sides without a box (built by hand) are not checked.
    assert.equal(recordsForSides([far], SIDES).records.length, 2);
});

test('sides: fewer hints than sides is fine when every hint has a point; no hints at all is fine', () => {
    const one = recordsForSides([{ nipple: [296, 100], nippleRadiusPx: 4 }], SIDES);
    assert.equal(one.records.length, 2);
    assert.equal(one.records[0].nippleRadiusPx, 8, 'the left side is all paint');
    assert.equal(one.records[1].nippleRadiusPx, 4);
    const none = recordsForSides(undefined, SIDES);
    assert.equal(none.records.length, 2);
    assert.deepEqual(none.records.map(record => record.areola.center), [OVAL_L.center, OVAL_R.center]);
    assert.deepEqual(none.from, [
        { oval: 'stencil', nipple: 'stencil', pose: 'frontal' },
        { oval: 'stencil', nipple: 'stencil', pose: 'frontal' }
    ]);
    assert.equal(recordsForSides([], SIDES).records.length, 2);
});

test('sides: more hints than painted sides, or a pointless hint that cannot be placed, is refused', () => {
    assert.throws(() => recordsForSides([{ nipple: [1, 1] }, { nipple: [2, 2] }], [SIDES[0]]),
        error => error.code === 'AREOLA_STENCIL_SIDES' && /2 records/.test(error.message) && /1 painted area\b/.test(error.message));
    assert.throws(() => recordsForSides([{ turn: [0.2, 0] }, { turn: [0.2, 0] }, { turn: [0.2, 0] }], SIDES),
        error => error.code === 'AREOLA_STENCIL_SIDES');
    // One hint without a point and two painted sides: it cannot be told which side it describes.
    assert.throws(() => recordsForSides([{ turn: [0.4, 0] }], SIDES),
        error => error.code === 'AREOLA_STENCIL_SIDES' && /fields\.areolas\[0\]/.test(error.message));
    assert.throws(() => recordsForSides([{ nipple: [1, 1] }, { turn: [0.4, 0] }, {}], SIDES), error => error.code === 'AREOLA_STENCIL_SIDES');
});

test('sides: a record whose point lies far from every painted area is refused; a hidden oval beside the paint is not', () => {
    const { sides } = decode([...side(100, 100)]);
    assert.ok(sides[0].box, 'the reader reports the box of each painted area');
    for (const hint of [{ areola: { center: [5000, 5000], radii: [30, 20] } }, { nipple: [5000, 5000], nippleRadiusPx: 4 }]) {
        assert.throws(() => recordsForSides(normalizeHints([hint]), sides),
            error => error.code === 'AREOLA_STENCIL_SIDES' && /lies far from the painted areas/.test(error.message));
    }
    // A mostly hidden areola: the agent's full oval is centred beside the visible paint.
    const hidden = recordsForSides(normalizeHints([{ areola: { center: [200, 100], radii: [90, 70] } }]), sides);
    assert.deepEqual(hidden.records[0].areola.center, [200, 100]);
    assert.equal(hidden.from[0].oval, 'agent');
});

test('sides: no painted side is no stencil', () => {
    assert.throws(() => recordsForSides(undefined, []), error => error.code === 'AREOLA_STENCIL_EMPTY');
});

test('sides: a side painted only yellow gets a circle of nipple radius / 0.3, from paint or hint alike', () => {
    const fromPaint = recordsForSides(undefined, [{ areola: null, nipple: { center: [50, 40], radius: 6 } }]);
    assert.deepEqual(fromPaint.records[0].areola, { center: [50, 40], radii: [20, 20], angleDeg: 0 });
    assert.equal(fromPaint.records[0].nippleRadiusPx, 6);
    assert.deepEqual(fromPaint.records[0].nipple, [50, 40]);
    assert.deepEqual(fromPaint.from[0], { oval: 'circle around the nipple', nipple: 'stencil', pose: 'frontal' });

    // The same numbers given by the agent instead of the paint make the same record.
    const paintOnly = { areola: null, nipple: { center: [52, 40], radius: 9 } };
    const hinted = recordsForSides([{ nipple: [52, 40], nippleRadiusPx: 9 }], [{ areola: null, nipple: { center: [50, 40], radius: 6 } }]);
    const painted = recordsForSides(undefined, [paintOnly]);
    assert.deepEqual(hinted.records, painted.records);
    assert.deepEqual(hinted.records[0].areola.radii, [30, 30]);
    assert.deepEqual(hinted.from[0], { oval: 'circle around the nipple', nipple: 'agent', pose: 'frontal' });

    // A radius from the paint with the centre from the hint (and the other way round).
    const mixed = recordsForSides([{ nipple: [60, 41] }], [{ areola: null, nipple: { center: [50, 40], radius: 6 } }]);
    assert.deepEqual(mixed.records[0].areola, { center: [60, 41], radii: [20, 20], angleDeg: 0 });
    // A tiny nipple does not make a degenerate oval: the half axes never fall below one pixel.
    const tiny = recordsForSides(undefined, [{ areola: null, nipple: { center: [5, 5], radius: 0.25 } }]);
    assert.ok(tiny.records[0].areola.radii.every(r => r >= 1));
});

test('sides: the nipple radius never exceeds the oval, and never falls below a quarter pixel', () => {
    const oval = { center: [100, 100], radii: [10, 8], angleDeg: 0 };
    const big = recordsForSides(undefined, [{ areola: oval, nipple: { center: [100, 100], radius: 50 } }]);
    assert.equal(big.records[0].nippleRadiusPx, 10, 'clamped to the longer half axis');
    const hinted = recordsForSides([{ nippleRadiusPx: 40 }], [{ areola: oval, nipple: { center: [100, 100], radius: 3 } }]);
    assert.equal(hinted.records[0].nippleRadiusPx, 10);
    const small = recordsForSides([{ nippleRadiusPx: 0.25 }], [{ areola: oval, nipple: null }]);
    assert.equal(small.records[0].nippleRadiusPx, 0.25);
    // A side with an oval and no nipple anywhere: the nipple is the centre of the oval.
    assert.equal(small.records[0].nipple.join(), '100,100');
    assert.equal(small.from[0].nipple, 'centre of the oval');
});

test('sides: pose comes from the agent only; a hint without turn or protrusion stays frontal', () => {
    assert.equal(recordsForSides([{ nippleRadiusPx: 3 }], [SIDES[0]]).from[0].pose, 'frontal');
    assert.equal(recordsForSides([{ turn: [0.3, 0] }], [SIDES[0]]).from[0].pose, 'agent');
    assert.equal(recordsForSides([{ turn: [0, 0] }], [SIDES[0]]).from[0].pose, 'frontal', 'no turn at all is frontal');
    const { records } = recordsForSides([{ turn: [0.3, 0], nippleProtrusionPx: 5, nippleAxisDeg: 20 }], [SIDES[0]]);
    assert.deepEqual([records[0].turn, records[0].nippleProtrusionPx, records[0].nippleAxisDeg], [[0.3, 0], 5, 20]);
});

test('sides: the hints are validated and put into one order before the request key is built', () => {
    const [hint] = normalizeHints([{ nippleRadiusPx: 3, turn: [0.5, 0], nipple: [1, 2], areola: OVAL_L }]);
    assert.deepEqual(Object.keys(hint).slice(0, 3), ['areola', 'nipple', 'nippleRadiusPx']);
    assert.throws(() => normalizeHints([]), error => error.code === 'INVALID_FIELDS');
    assert.throws(() => normalizeHints([{}, {}, {}]), error => error.code === 'INVALID_FIELDS');
    assert.throws(() => normalizeHints([{ colour: 'red' }]), error => error.code === 'INVALID_FIELDS' && /unknown fields: colour/.test(error.message));
    // A given oval is not used to judge a nipple radius that came without one.
    assert.deepEqual(normalizeHints([{ nipple: [1, 1], nippleRadiusPx: 500 }])[0].nippleRadiusPx, 500);
});

// ---- 3. The agent's rasterizer ------------------------------------------------------------------

test('shapes: validation names the shape and the member that is wrong', () => {
    const bad = (shapes, pattern) => {
        const checked = stencilPaint.checkShapes(shapes);
        assert.ok(checked.error, `expected a message for ${JSON.stringify(shapes)}`);
        assert.match(checked.error, pattern);
        assert.equal(checked.shapes, undefined);
    };
    const ring = { part: 'areola', ellipse: { center: [50, 50], radii: [10, 8] } };
    bad('areola', /shapes must contain 1 to \d+ shapes/);
    bad([], /shapes must contain 1 to \d+ shapes/);
    // Nine shapes are one too many (the limit is eight).
    bad(Array.from({ length: 9 }, () => ring), /shapes must contain 1 to \d+ shapes/);
    bad([ring, 5], /shapes\[1\] must be an object/);
    bad([[]], /shapes\[0\] must be an object/);
    bad([{ ...ring, colour: 'red' }], /shapes\[0\] has unknown fields: colour/);
    bad([{ ...ring, part: 'lip' }], /shapes\[0\]\.part must be "areola" or "nipple"/);
    bad([{ ellipse: ring.ellipse }], /shapes\[0\]\.part must be/);
    bad([{ part: 'areola' }], /shapes\[0\] needs points or ellipse/);
    bad([{ part: 'areola', ellipse: ring.ellipse, points: [[0, 0], [1, 0], [0, 1]] }], /needs points or ellipse/);
    bad([{ part: 'areola', points: [[0, 0], [1, 0]] }], /shapes\[0\]\.points must be 3 to 64/);
    bad([{ part: 'areola', points: Array.from({ length: 65 }, (_, i) => [i, i % 3]) }], /points must be 3 to 64/);
    bad([{ part: 'areola', points: [[0, 0], [1, 0], [0, NaN]] }], /points must be 3 to 64/);
    bad([{ part: 'areola', points: [[0, 0], [1, 0], [0, 1, 2]] }], /points must be 3 to 64/);
    bad([{ part: 'areola', points: [[0, 0], [1, 0], ['0', 1]] }], /points must be 3 to 64/);
    bad([ring, { part: 'nipple', ellipse: { center: [1, 1], radii: [0.4, 5] } }], /shapes\[1\]\.ellipse must be/);
    bad([{ part: 'nipple', ellipse: { center: [1, 1], radii: [5] } }], /ellipse must be/);
    bad([{ part: 'nipple', ellipse: { radii: [5, 5] } }], /ellipse must be/);
    bad([{ part: 'nipple', ellipse: { center: [1, 1], radii: [5, 5], angleDeg: Infinity } }], /ellipse must be/);
    bad([{ part: 'nipple', ellipse: { center: [1, 1], radii: [5, 5], tilt: 3 } }], /ellipse must be/);
    bad([{ part: 'nipple', points: [[1e9, 0], [1, 0], [0, 1]] }], /points must be 3 to 64/);

    // A good list comes back in a canonical copy: the default angle is filled in.
    const good = stencilPaint.checkShapes([ring, { part: 'nipple', points: [[1, 1], [5, 1], [3, 4]] }]);
    assert.equal(good.error, undefined);
    assert.deepEqual(good.shapes, [{ part: 'areola', ellipse: { center: [50, 50], radii: [10, 8], angleDeg: 0 } },
        { part: 'nipple', points: [[1, 1], [5, 1], [3, 4]] }]);
});

test('shapes: the drawing rectangle is cut to the canvas, and null when the shapes are not on it', () => {
    const { shapes } = stencilPaint.checkShapes([{ part: 'areola', ellipse: { center: [10, 20], radii: [30, 10] } }]);
    assert.deepEqual(stencilPaint.boundsOf(shapes, { width: 400, height: 300 }), { x: 0, y: 10, width: 40, height: 20 });
    assert.equal(stencilPaint.boundsOf(shapes, { width: 5, height: 5 }), null, 'the shape starts beyond the canvas');
    const far = stencilPaint.checkShapes([{ part: 'nipple', points: [[900, 900], [910, 900], [905, 910]] }]).shapes;
    assert.equal(stencilPaint.boundsOf(far, { width: 400, height: 300 }), null);
});

/** Read the rasterizer's output back through the reader. */
function drawAndRead(rawShapes, document = { width: 400, height: 300 }) {
    const { shapes, error } = stencilPaint.checkShapes(rawShapes);
    assert.equal(error, undefined);
    const rect = stencilPaint.boundsOf(shapes, document);
    const painted = stencilPaint.paint(shapes, rect);
    const read = decodePaint(painted.rgba, 4, { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    return { rect, painted, read };
}

test('shapes: an ellipse areola and an ellipse nipple read back as about the same oval and nipple', () => {
    const { read, painted, rect } = drawAndRead([
        { part: 'areola', ellipse: { center: [150, 120], radii: [48, 34], angleDeg: 25 } },
        { part: 'nipple', ellipse: { center: [152, 121], radii: [9, 9] } }
    ]);
    assert.equal(read.sides.length, 1);
    const [one] = read.sides;
    close(one.areola.center[0], 150, 1.2, 'oval centre x');
    close(one.areola.center[1], 120, 1.2, 'oval centre y');
    // The areola fades inwards over a few per cent of its size, so the fitted oval is a little smaller.
    close(Math.max(...one.areola.radii), 48, 4, 'long radius');
    close(Math.min(...one.areola.radii), 34, 4, 'short radius');
    close(one.areola.angleDeg, 25, 8, 'angle');
    close(one.nipple.center[0], 152, 0.7, 'nipple x');
    close(one.nipple.center[1], 121, 0.7, 'nipple y');
    close(one.nipple.radius, 9, 1.2, 'nipple radius');
    assert.equal(read.ignoredPx, 0);
    assert.ok(painted.areolaPx > 3000 && painted.nipplePx > 200, `${painted.areolaPx} / ${painted.nipplePx}`);
    // The stencil colours are exact in the core of each part, and transparent outside.
    const at = (x, y) => Array.from(painted.rgba.subarray(((y - rect.y) * rect.width + x - rect.x) * 4, ((y - rect.y) * rect.width + x - rect.x) * 4 + 4));
    assert.deepEqual(at(152, 121), [...YELLOW, 255], 'yellow nipple core');
    assert.deepEqual(at(150, 100), [...BLUE, 255], 'blue areola core');
    assert.equal(at(rect.x, rect.y)[3], 0, 'the corner of the rectangle is transparent');
});

test('shapes: polygons are drawn too, and yellow lies over blue, not the other way round', () => {
    const { read, painted, rect } = drawAndRead([
        { part: 'nipple', points: [[196, 100], [214, 100], [214, 112], [196, 112]] },
        { part: 'areola', points: [[120, 60], [220, 60], [220, 140], [120, 140]] }
    ]);
    assert.equal(read.sides.length, 1);
    const [one] = read.sides;
    close(one.areola.center[0], 170, 2, 'polygon centre x');
    close(one.areola.center[1], 100, 2, 'polygon centre y');
    close(one.nipple.center[0], 205, 1, 'nipple x');
    close(one.nipple.center[1], 106, 1, 'nipple y');
    // The nipple was listed first, but yellow still covers the blue under it.
    const index = ((106 - rect.y) * rect.width + 205 - rect.x) * 4;
    assert.deepEqual(Array.from(painted.rgba.subarray(index, index + 4)), [...YELLOW, 255]);
});

test('shapes: two shapes of the same kind make two sides that read back left to right', () => {
    const { read } = drawAndRead([
        { part: 'areola', ellipse: { center: [300, 120], radii: [40, 30] } },
        { part: 'areola', ellipse: { center: [90, 120], radii: [40, 30] } },
        { part: 'nipple', ellipse: { center: [300, 120], radii: [7, 7] } },
        { part: 'nipple', ellipse: { center: [90, 120], radii: [7, 7] } }
    ]);
    assert.equal(read.sides.length, 2);
    close(read.sides[0].areola.center[0], 90, 1.2, 'left side');
    close(read.sides[1].areola.center[0], 300, 1.2, 'right side');
    assert.ok(read.sides.every(item => item.nipple));
});

// ---- Everything below runs the real scripts on the fake Photoshop -------------------------------

const missing = support.missingAllBinariesReason();
const run = { skip: missing };
const PATIENT = { responseBudgetMs: 120_000 };
const STENCIL_NAME = 'Areola stencil [blue / yellow]';
const TOOL = 'ps_skin_texture_areola_stencil';

/** A 400 x 300 document with a person's retouching group, the Background flagged as such. */
function sceneDocument(extra = {}) {
    return {
        width: 400, height: 300, hasSelection: false,
        activeLayerName: 'Skin photo',
        layerTree: [
            { name: 'Retouch', kind: 'group', children: [{ name: 'Skin photo', kind: 'pixel' }, { name: 'Dodge', kind: 'pixel' }] },
            { name: 'Notes', kind: 'text' },
            { name: 'Background', kind: 'pixel', isBackgroundLayer: true }
        ],
        ...extra
    };
}

/** The pixels of a fake layer as one plain object, for "nothing changed" comparisons. */
function pixelsOf(layer) {
    return layer.pixels ? { ...layer.pixels, data: Array.from(layer.pixels.data) } : null;
}

const ELLIPSES = [
    { part: 'areola', ellipse: { center: [100, 150], radii: [45, 32] } },
    { part: 'nipple', ellipse: { center: [101, 150], radii: [9, 9] } }
];

test('stencil tool: creates its layer at the top of the root, selects the brush and the two colours', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    const taskId = await harness.startTask();
    const answer = await harness.call(TOOL, { task_id: taskId });
    assert.equal(answer.isError, false, answer.text);
    assert.equal(answer.json.created, true);
    assert.equal(answer.json.brush_selected, true);
    assert.equal(answer.json.name, STENCIL_NAME);
    const layer = fake.doc.layers[0];
    assert.equal(layer.id, answer.json.layer_id, 'the new layer is the first of the root, though the active layer lies in a group');
    assert.equal(layer.name, STENCIL_NAME);
    assert.equal(layer.kind, 'pixel');
    assert.equal(layer.visible, true);
    assert.equal(layer.pixels, null, 'nothing is drawn');
    assert.equal(answer.json.drawn, null);
    assert.equal(fake.state.selectedLayerId, layer.id);
    assert.equal(fake.state.activeTool, 'paintbrushTool');
    assert.deepEqual(fake.state.foregroundColor, { red: 0, green: 102, blue: 255 });
    assert.deepEqual(fake.state.backgroundColor, { red: 255, green: 230, blue: 0 });
    assert.deepEqual(answer.json.foreground, '#0066FF');
    assert.deepEqual(answer.json.background, '#FFE600');
    assert.match(answer.json.next_step, new RegExp(`areola_mask: \\{ layer_id: ${layer.id} \\}`));
    assert.equal(fake.doc.layers.length, 4, 'one layer was added to the three that were there');
});

test('stencil tool: a second call reuses the layer and shows it again; a same-named layer inside a group is not reused', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    const taskId = await harness.startTask();
    const first = await harness.call(TOOL, { task_id: taskId });
    const layer = fake.doc.layers[0];
    layer.visible = false;
    const second = await harness.call(TOOL, { task_id: taskId });
    assert.equal(second.isError, false, second.text);
    assert.equal(second.json.layer_id, first.json.layer_id);
    assert.equal(second.json.created, false);
    assert.equal(layer.visible, true, 'a hidden stencil is shown again');
    assert.equal(fake.doc.layers.length, 4, 'no second layer');

    // Only a ROOT layer of that name is Helper's own: a person's layer of the same name in a group is left alone.
    const harness2 = makeHarness(t, { document: sceneDocument() });
    const inGroup = await addStencil(harness2.fake, { name: STENCIL_NAME, parent: harness2.fake.findLayerByName('Retouch') });
    const taskId2 = await harness2.startTask();
    const answer = await harness2.call(TOOL, { task_id: taskId2 });
    assert.equal(answer.json.created, true);
    assert.notEqual(answer.json.layer_id, inGroup.id);
    assert.equal(harness2.fake.doc.layers[0].id, answer.json.layer_id);
    assert.equal(inGroup.parent.name, 'Retouch');
});

test('stencil tool: layer_id names the person\'s own layer, in a group, with any name', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    const group = fake.findLayerByName('Retouch');
    const mine = await addStencil(fake, { name: 'my brush marks – breasts', parent: group, shapes: [{ color: BLUE, center: [100, 150], radii: [30, 20] }] });
    mine.visible = false;
    const before = pixelsOf(mine);
    const countBefore = support.flattenLayers(fake.doc.layers).length;
    const taskId = await harness.startTask();
    const answer = await harness.call(TOOL, { task_id: taskId, layer_id: mine.id });
    assert.equal(answer.isError, false, answer.text);
    assert.equal(answer.json.layer_id, mine.id);
    assert.equal(answer.json.created, false);
    assert.equal(answer.json.name, 'my brush marks – breasts', 'the name is not touched');
    assert.equal(mine.visible, true, 'shown so the person can paint on it');
    assert.equal(mine.parent, group, 'and left in its group');
    assert.equal(fake.state.selectedLayerId, mine.id);
    assert.equal(fake.state.activeTool, 'paintbrushTool');
    assert.deepEqual(pixelsOf(mine), before, 'without drawing, the paint is as it was');
    assert.equal(support.flattenLayers(fake.doc.layers).length, countBefore, 'no layer was created');
});

test('stencil tool: shapes are drawn on an empty layer with replace false, in the document\'s unit', run, async t => {
    for (const bits of [8, 16]) {
        const harness = makeHarness(t, { document: sceneDocument({ bits }) });
        const { fake } = harness;
        const taskId = await harness.startTask();
        const answer = await harness.call(TOOL, { task_id: taskId, shapes: ELLIPSES });
        assert.equal(answer.isError, false, `${bits}: ${answer.text}`);
        const layer = fake.doc.layers[0];
        assert.equal(layer.id, answer.json.layer_id);
        assert.ok(answer.json.drawn.areola_px > 3000 && answer.json.drawn.nipple_px > 200);
        assert.deepEqual(answer.json.drawn.rect, { x: 55, y: 118, width: 90, height: 64 });
        assert.equal(layer.pixels.replace, false, 'existing pixels would be kept');
        assert.equal(layer.pixels.data instanceof Uint16Array, bits === 16);
        assert.equal(layer.pixels.componentSize, bits);
        assert.deepEqual({ left: layer.pixels.left, top: layer.pixels.top, width: layer.pixels.width, height: layer.pixels.height },
            { left: 55, top: 118, width: 90, height: 64 });
        const at = (x, y) => {
            const i = ((y - 118) * 90 + x - 55) * 4;
            return Array.from(layer.pixels.data.subarray(i, i + 4), v => (bits === 16 ? Math.round(v * 255 / 32768) : v));
        };
        assert.deepEqual(at(101, 150), [...YELLOW, 255], `${bits}: nipple core`);
        assert.deepEqual(at(100, 130), [...BLUE, 255], `${bits}: areola core`);
        assert.equal(at(55, 118)[3], 0, `${bits}: transparent corner`);
        assert.ok(fake.state.historySteps.some(name => /draw on the areola stencil/.test(name)));
        // The reader sees the same oval and nipple.
        const window = { left: 55, top: 118, width: 90, height: 64, data: Uint8Array.from({ length: 90 * 64 * 4 }, (_, i) => {
            const v = layer.pixels.data[i];
            return bits === 16 ? Math.round(v * 255 / 32768) : v;
        }) };
        const decoded = decodePaint(window.data, 4, { x: 55, y: 118, width: 90, height: 64 });
        assert.equal(decoded.sides.length, 1);
        close(decoded.sides[0].areola.center[0], 100, 1.2, `${bits}: oval x`);
        close(decoded.sides[0].nipple.center[0], 101, 0.7, `${bits}: nipple x`);
    }
});

test('stencil tool: shapes are refused in a 32-bit document and nothing is drawn or created', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument({ bits: 32 }) });
    const { fake } = harness;
    const taskId = await harness.startTask();
    const count = support.flattenLayers(fake.doc.layers).length;
    const answer = await harness.call(TOOL, { task_id: taskId, shapes: ELLIPSES });
    assert.equal(answer.isError, true);
    assert.equal(answer.json.error.code, 'UNSUPPORTED_DEPTH');
    assert.equal(support.flattenLayers(fake.doc.layers).length, count, 'no layer was created');
    assert.equal(fake.state.putPixelsCalls, 0);
    assert.equal(fake.state.activeTool, undefined);
});

test('stencil tool: shapes entirely off the canvas are refused, and bad arguments never reach Photoshop', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    const taskId = await harness.startTask();
    const count = support.flattenLayers(fake.doc.layers).length;
    const off = await harness.call(TOOL, { task_id: taskId, shapes: [{ part: 'areola', ellipse: { center: [900, 900], radii: [20, 20] } }] });
    assert.equal(off.json.error.code, 'AREOLA_STENCIL_OUTSIDE');
    assert.equal(support.flattenLayers(fake.doc.layers).length, count);
    const scripts = fake.state.scripts.length;
    for (const args of [{ layer_id: 0 }, { layer_id: 1.5 }, { layer_id: '7' }, { shapes: [] }, { shapes: [{ part: 'lip' }] }]) {
        const bad = await harness.call(TOOL, { task_id: taskId, ...args });
        assert.equal(bad.isError, true, JSON.stringify(args));
        assert.equal(bad.json.error.code, 'INVALID_AREOLA_STENCIL', JSON.stringify(args));
    }
    assert.equal(fake.state.scripts.length, scripts, 'no script was sent for a refused request');
});

test('stencil tool: shapes over existing paint are refused with AREOLA_STENCIL_OCCUPIED and not one pixel changes', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    const mine = await addStencil(fake, { name: 'mine', shapes: [{ color: BLUE, center: [110, 150], radii: [30, 20] }] });
    mine.visible = false;
    const before = pixelsOf(mine);
    const layersBefore = support.snapshotLayerTree(fake.doc.layers);
    const taskId = await harness.startTask();
    const steps = fake.state.historySteps.length;
    const answer = await harness.call(TOOL, { task_id: taskId, layer_id: mine.id, shapes: ELLIPSES });
    assert.equal(answer.isError, true, answer.text);
    assert.equal(answer.json.error.code, 'AREOLA_STENCIL_OCCUPIED');
    assert.equal(answer.json.error.details.layer_id, mine.id);
    assert.deepEqual(answer.json.error.details.rect, { x: 55, y: 118, width: 90, height: 64 });
    assert.deepEqual(pixelsOf(mine), before, 'every pixel of the layer is as it was');
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), layersBefore, 'no layer was created, moved or shown');
    assert.equal(mine.visible, false, 'the layer is not even shown');
    assert.equal(fake.state.putPixelsCalls, 0);
    assert.equal(fake.state.historySteps.length, steps, 'no History step');
    assert.equal(fake.state.activeTool, undefined, 'the brush was not selected');
});

test('stencil tool: the rectangle of the shapes is what counts, and a one-in-255 alpha is paint', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    // A speck of almost transparent blue in a corner of the rectangle, not under the ellipse itself.
    const speck = { left: 56, top: 119, width: 1, height: 1, data: Uint8Array.from([...BLUE, 1]) };
    const mine = await addStencil(fake, { name: 'speck', pixels: speck });
    const taskId = await harness.startTask();
    const answer = await harness.call(TOOL, { task_id: taskId, layer_id: mine.id, shapes: ELLIPSES });
    assert.equal(answer.json.error.code, 'AREOLA_STENCIL_OCCUPIED');
    assert.deepEqual(pixelsOf(mine), pixelsOf({ pixels: { ...speck, data: speck.data } }));
});

test('stencil tool: draws beside the person\'s paint on the same layer without touching it', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    // The person painted one breast on their own layer; the agent adds the other.
    const personShapes = [{ color: BLUE, center: [300, 150], radii: [40, 28], fade: 5 }, { color: YELLOW, center: [300, 150], radii: [8, 8] }];
    const mine = await addStencil(fake, { name: 'person paint', shapes: personShapes });
    const personWindow = pixelsOf(mine);
    const taskId = await harness.startTask();
    const answer = await harness.call(TOOL, { task_id: taskId, layer_id: mine.id, shapes: ELLIPSES });
    assert.equal(answer.isError, false, answer.text);
    assert.equal(answer.json.layer_id, mine.id);
    assert.equal(answer.json.created, false);
    const merged = mine.pixels;
    assert.equal(merged.left, 55, 'the layer now spans both breasts');
    assert.equal(merged.left + merged.width, personWindow.left + personWindow.width);
    // Every pixel of the person's paint is the same as before.
    for (let y = 0; y < personWindow.height; y++) {
        for (let x = 0; x < personWindow.width; x++) {
            const from = (y * personWindow.width + x) * 4;
            const to = ((personWindow.top + y - merged.top) * merged.width + personWindow.left + x - merged.left) * 4;
            if (personWindow.data[from + 3] === 0) continue;
            for (let c = 0; c < 4; c++) assert.equal(merged.data[to + c], personWindow.data[from + c], `person pixel ${x},${y} channel ${c}`);
        }
    }
    // The agent's side is there too, and the reader sees two sides.
    const decoded = decodePaint(merged.data, 4, { x: merged.left, y: merged.top, width: merged.width, height: merged.height });
    assert.equal(decoded.sides.length, 2);
    close(decoded.sides[0].areola.center[0], 100, 1.2, 'agent side');
    close(decoded.sides[1].areola.center[0], 300, 1.2, 'person side');
});

test('stencil tool: paint whose bounding box, but not rectangle content, meets the shapes does not block them', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    // Two spots far apart: the layer\'s bounds span the whole width, with nothing in the middle.
    const spots = paintShapes([{ color: BLUE, center: [20, 150], radii: [10, 10] }, { color: BLUE, center: [380, 150], radii: [10, 10] }]);
    const mine = await addStencil(fake, { name: 'two spots', pixels: spots });
    const spotsBefore = pixelsOf(mine);
    const taskId = await harness.startTask();
    const answer = await harness.call(TOOL, { task_id: taskId, layer_id: mine.id, shapes: ELLIPSES });
    assert.equal(answer.isError, false, answer.text);
    const after = mine.pixels;
    for (let y = 0; y < spotsBefore.height; y++) {
        for (let x = 0; x < spotsBefore.width; x++) {
            const from = (y * spotsBefore.width + x) * 4;
            const to = ((spotsBefore.top + y - after.top) * after.width + spotsBefore.left + x - after.left) * 4;
            if (spotsBefore.data[from + 3] === 0) continue;
            assert.deepEqual(Array.from(after.data.subarray(to, to + 4)), spotsBefore.data.slice(from, from + 4));
        }
    }
});

test('stencil tool: a missing layer, the Background and a layer that is not a pixel layer are refused', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    const taskId = await harness.startTask();
    const layersBefore = support.snapshotLayerTree(fake.doc.layers);
    const cases = [
        ['a layer id that is not in the document', 987654, 'AREOLA_STENCIL_MISSING'],
        ['the Background', fake.findLayerByName('Background').id, 'AREOLA_STENCIL_NOT_PIXELS'],
        ['a text layer', fake.findLayerByName('Notes').id, 'AREOLA_STENCIL_NOT_PIXELS'],
        ['a group', fake.findLayerByName('Retouch').id, 'AREOLA_STENCIL_NOT_PIXELS']
    ];
    for (const [label, id, code] of cases) {
        for (const extra of [{}, { shapes: ELLIPSES }]) {
            const answer = await harness.call(TOOL, { task_id: taskId, layer_id: id, ...extra });
            assert.equal(answer.isError, true, label);
            assert.equal(answer.json.error.code, code, label);
        }
    }
    assert.deepEqual(support.snapshotLayerTree(fake.doc.layers), layersBefore, 'nothing changed');
    assert.equal(fake.state.putPixelsCalls, 0);
    assert.equal(fake.state.activeTool, undefined);
});

// ---- 5. Start and apply with the stencil ------------------------------------------------------------

const RECT = { x: 20, y: 60, width: 360, height: 180 };
const PERSON_SIDES = [
    { color: BLUE, center: [100, 150], radii: [45, 32], angleDeg: 6, fade: 5 },
    { color: YELLOW, center: [102, 151], radii: [9, 9] },
    { color: BLUE, center: [290, 150], radii: [42, 30], angleDeg: -6, fade: 5 },
    { color: YELLOW, center: [288, 151], radii: [8, 8] }
];

/** Start an areola_v1 job on a stencil layer and wait for the ready status. */
async function startAndWait(harness, taskId, layerId, extra = {}) {
    const start = await harness.call('ps_skin_texture_start', {
        task_id: taskId, request_id: `job-${Math.random().toString(16).slice(2)}`, recipe: 'areola_v1', rect: RECT, px_per_mm: 4,
        areola_mask: { layer_id: layerId }, ...extra
    });
    assert.equal(start.isError, false, start.text);
    const ready = await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
    return { jobId: start.json.job_id, ready };
}

/** Apply a ready areola_v1 job and check the common results of the four ways to get a stencil. */
async function applyAndCheck(harness, taskId, jobId, stencil, { moved = true } = {}) {
    const { fake } = harness;
    const applied = await harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: jobId });
    assert.equal(applied.isError, false, applied.text);
    assert.equal(applied.json.phase, 'applied', applied.text);
    const { structure } = applied.json.apply;
    // The texture is there: both areola groups with three layers each, Gemini visible and Fable hidden.
    const root = fake.findLayerByName(`Areolas [${jobId}] seed 1`);
    assert.ok(root, 'the Areolas group was written');
    const groups = root.layers.filter(layer => layer.kind === 'group');
    assert.deepEqual(groups.map(group => group.name), ['Areola Formula 1', 'Areola Formula 2']);
    assert.deepEqual(groups.map(group => group.visible), [false, true]);
    assert.ok(groups.every(group => group.layers.length === 3));
    assert.equal(applied.json.apply.layers.length, 6);
    if (moved) {
        assert.equal(root.layers[0], stencil, 'the stencil is the first child of the new group');
        assert.equal(stencil.visible, false);
        // Inside the group the stencil carries the system name (author's decision, 3 December 2026).
        assert.equal(stencil.name, STENCIL_NAME);
        const { previousName, ...placed } = structure.stencil;
        assert.deepEqual(placed, { id: stencil.id, name: STENCIL_NAME, inGroup: root.id, visible: false });
        assert.notEqual(previousName, STENCIL_NAME);
    }
    return { applied, root, structure };
}

test('four ways to a stencil: the person prepared a layer with their own name, inside a group', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const group = harness.fake.findLayerByName('Retouch');
    const stencil = await addStencil(harness.fake, { name: 'nipple marks v2 (copy)', parent: group, shapes: PERSON_SIDES });
    const taskId = await harness.startTask();
    const { jobId, ready } = await startAndWait(harness, taskId, stencil.id);
    assert.deepEqual(ready.areolas.from, [{ oval: 'stencil', nipple: 'stencil', pose: 'frontal' }, { oval: 'stencil', nipple: 'stencil', pose: 'frontal' }]);
    assert.deepEqual(ready.areolas.stencil, { layer_id: stencil.id });
    const { root, structure, applied } = await applyAndCheck(harness, taskId, jobId, stencil);
    assert.equal(group.layers.includes(stencil), false, 'the stencil left the person\'s group');
    assert.equal(root.parent, null);
    assert.equal(structure.stencil.previousName, 'nipple marks v2 (copy)', 'the answer keeps the person\'s name');
    assert.match(applied.json.next_step, /"nipple marks v2 \(copy\)", renamed "Areola stencil \[blue \/ yellow\]"/);
});

test('four ways to a stencil: the agent drew all of it with shapes', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const taskId = await harness.startTask();
    const drawn = await harness.call(TOOL, { task_id: taskId, shapes: [
        { part: 'areola', ellipse: { center: [100, 150], radii: [45, 32], angleDeg: 6 } },
        { part: 'nipple', ellipse: { center: [102, 151], radii: [9, 9] } },
        { part: 'areola', points: [[250, 125], [335, 130], [330, 172], [252, 175]] },
        { part: 'nipple', ellipse: { center: [290, 151], radii: [8, 8] } }
    ] });
    assert.equal(drawn.isError, false, drawn.text);
    const stencil = harness.fake.findLayerById(drawn.json.layer_id);
    const { jobId, ready } = await startAndWait(harness, taskId, stencil.id);
    assert.equal(ready.areolas.records.length, 2);
    assert.ok(ready.areolas.records.every(record => record.nipple));
    close(ready.areolas.records[0].areola.center[0], 100, 1.5, 'left oval');
    close(ready.areolas.records[1].areola.center[0], 292.5, 3, 'right polygon');
    await applyAndCheck(harness, taskId, jobId, stencil);
});

/** Add a pixel window to a layer that does not overlap what the layer already holds (the person's brush). */
function paintOnto(layer, shapes) {
    const added = paintShapes(shapes);
    const old = layer.pixels;
    const left = Math.min(old.left, added.left), top = Math.min(old.top, added.top);
    const right = Math.max(old.left + old.width, added.left + added.width), bottom = Math.max(old.top + old.height, added.top + added.height);
    const width = right - left, height = bottom - top;
    const data = new Uint8Array(width * height * 4);
    for (const part of [old, added]) {
        for (let y = 0; y < part.height; y++) {
            for (let x = 0; x < part.width; x++) {
                const from = (y * part.width + x) * 4;
                if (part.data[from + 3] === 0) continue;
                data.set(part.data.subarray(from, from + 4), ((part.top + y - top) * width + part.left + x - left) * 4);
            }
        }
    }
    layer.pixels = { left, top, width, height, data };
}

test('four ways to a stencil: the agent drew one side and the person painted the other', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const taskId = await harness.startTask();
    const drawn = await harness.call(TOOL, { task_id: taskId, shapes: [
        { part: 'areola', ellipse: { center: [100, 150], radii: [45, 32] } },
        { part: 'nipple', ellipse: { center: [102, 151], radii: [9, 9] } }
    ] });
    assert.equal(drawn.isError, false, drawn.text);
    const stencil = harness.fake.findLayerById(drawn.json.layer_id);
    paintOnto(stencil, PERSON_SIDES.slice(2));
    const { jobId, ready } = await startAndWait(harness, taskId, stencil.id);
    assert.equal(ready.areolas.records.length, 2);
    close(ready.areolas.records[0].areola.center[0], 100, 1.5, 'the agent\'s side');
    close(ready.areolas.records[1].areola.center[0], 290, 1.5, 'the person\'s side');
    await applyAndCheck(harness, taskId, jobId, stencil);
});

test('four ways to a stencil: the tool prepared the layer and the person painted all of it', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const taskId = await harness.startTask();
    const prepared = await harness.call(TOOL, { task_id: taskId });
    const stencil = harness.fake.findLayerById(prepared.json.layer_id);
    // Painting an empty layer: the first stroke gives it its pixels.
    stencil.pixels = paintShapes(PERSON_SIDES);
    const { jobId } = await startAndWait(harness, taskId, stencil.id);
    await applyAndCheck(harness, taskId, jobId, stencil);
});

test('stencil sides: one side painted only blue and the other only yellow, on one layer', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const stencil = await addStencil(harness.fake, { shapes: [
        { color: BLUE, center: [100, 150], radii: [45, 32], fade: 5 },
        { color: YELLOW, center: [290, 150], radii: [9, 9] }
    ] });
    const taskId = await harness.startTask();
    const { jobId, ready } = await startAndWait(harness, taskId, stencil.id);
    const [left, right] = ready.areolas.records;
    assert.deepEqual(ready.areolas.from, [
        { oval: 'stencil', nipple: 'centre of the oval', pose: 'frontal' },
        { oval: 'circle around the nipple', nipple: 'stencil', pose: 'frontal' }
    ]);
    assert.deepEqual(left.nipple, left.areola.center);
    assert.deepEqual(right.areola.radii, [right.nippleRadiusPx / 0.3, right.nippleRadiusPx / 0.3]);
    assert.deepEqual(right.nipple, right.areola.center);
    await applyAndCheck(harness, taskId, jobId, stencil);
});

test('stencil hints: turn and stick-out reach Gemini only; without hints every record is frontal', () => {
    const painted = decode(PERSON_SIDES.slice(0, 2));
    const check = fields => recipe.checkRequestShape({ recipe: 'areola_v1', rect: RECT, px_per_mm: 4, areola_mask: { layer_id: 4 }, ...(fields ? { fields } : {}) });
    const requests = request => recipe.normalizeForDocument(request, { width: 400, height: 300 }, painted).areola;

    const hinted = requests(check({ areolas: [{ turn: [0.7, 0], nippleProtrusionPx: 12 }] }));
    const [geminiRecord] = hinted.requests.areola_gemini.fields.areolas;
    const [fableRecord] = hinted.requests.areola_fable.fields.areolas;
    assert.deepEqual(geminiRecord.turn, [0.7, 0]);
    assert.equal(geminiRecord.nippleProtrusionPx, 12);
    assert.equal(geminiRecord.nippleAxisDeg, 0);
    assert.equal(fableRecord.turn, undefined);
    assert.equal(fableRecord.nippleProtrusionPx, undefined);
    assert.equal(fableRecord.nippleAxisDeg, undefined);
    // Fable still gets section 10: the oval, the nipple and its radius, which came from the paint.
    assert.deepEqual(Object.keys(fableRecord).sort(), ['areola', 'nipple', 'nippleRadiusPx']);
    assert.deepEqual(fableRecord.areola, geminiRecord.areola);
    assert.deepEqual(hinted.from[0], { oval: 'stencil', nipple: 'stencil', pose: 'agent' });

    const frontal = requests(check());
    const [plain] = frontal.requests.areola_gemini.fields.areolas;
    assert.equal(plain.turn, undefined);
    assert.equal(plain.nippleProtrusionPx, undefined);
    assert.equal(plain.nippleAxisDeg, undefined);
    assert.deepEqual(frontal.requests.areola_fable.fields.areolas, [plain]);
    assert.deepEqual(frontal.from[0].pose, 'frontal');
    assert.deepEqual(frontal.records, [plain]);
});

test('stencil hints: the turn and stick-out are in the job status, and Gemini is the visible group', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const stencil = await addStencil(harness.fake, { shapes: PERSON_SIDES.slice(0, 2) });
    const taskId = await harness.startTask();
    const { jobId, ready } = await startAndWait(harness, taskId, stencil.id, { fields: { areolas: [{ turn: [0.6, 0], nippleProtrusionPx: 9 }] } });
    assert.deepEqual(ready.areolas.records[0].turn, [0.6, 0]);
    assert.equal(ready.areolas.records[0].nippleProtrusionPx, 9);
    assert.deepEqual(ready.areolas.from[0], { oval: 'stencil', nipple: 'stencil', pose: 'agent' });
    assert.deepEqual(ready.areolas.variants.map(variant => [variant.label, variant.visible]), [['Fable', false], ['Gemini', true]]);
    await applyAndCheck(harness, taskId, jobId, stencil);
});

test('stencil move: into "Areolas" for an areola_v1 job, into "Skin" for the default recipe, into the "Chest" folder for a body part', run, async t => {
    // areola_v1 is checked in every test above. The default recipe and the body part follow here.
    const rect = { x: 30, y: 100, width: 330, height: 100 };
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument({ hasSelection: true, selection: { x: 20, y: 60, width: 360, height: 180 } }) });
    const { fake } = harness;
    const stencil = await addStencil(fake, { shapes: PERSON_SIDES });
    const taskId = await harness.startTask();
    const start = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: 'skin-and-areolas', rect, px_per_mm: 4, areola_mask: { layer_id: stencil.id } });
    assert.equal(start.isError, false, start.text);
    await harness.waitForPhase(taskId, start.json.job_id, ['ready', 'failed']);
    const applied = await harness.call('ps_skin_texture_apply', { task_id: taskId, job_id: start.json.job_id, mask_source: { kind: 'selection' } });
    assert.equal(applied.json.phase, 'applied', applied.text);
    const skin = fake.findLayerByName(`Skin [${start.json.job_id}] seed 1`);
    assert.equal(skin.layers[0], stencil, 'the stencil is the first child of Skin');
    assert.equal(stencil.visible, false);
    assert.deepEqual(skin.layers.slice(1).map(layer => layer.name), ['Areola Formula 1', 'Areola Formula 2', 'Formula 1', 'Formula 2']);
    assert.deepEqual(skin.layers.slice(1, 3).map(layer => layer.visible), [false, true]);
    assert.equal(applied.json.apply.structure.stencil.inGroup, skin.id);

    // A body part: the stencil goes into the Chest folder inside the common Skin group.
    const harness2 = makeHarness(t, { limits: PATIENT, document: sceneDocument({ hasSelection: true, selection: { x: 40, y: 100, width: 320, height: 100 } }) });
    const stencil2 = await addStencil(harness2.fake, { shapes: PERSON_SIDES });
    const taskId2 = await harness2.startTask();
    const guide = await harness2.call('ps_skin_texture_body_parts', { task_id: taskId2 });
    assert.equal(guide.isError, false, guide.text);
    const chest = await harness2.call('ps_skin_texture_start', { task_id: taskId2, request_id: 'chest', rect: { x: 60, y: 110, width: 280, height: 80 },
        px_per_mm: 4, body_part: 'chest', areola_mask: { layer_id: stencil2.id } });
    assert.equal(chest.isError, false, chest.text);
    const ready = await harness2.waitForPhase(taskId2, chest.json.job_id, ['ready', 'failed']);
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
    const done = await harness2.call('ps_skin_texture_apply', { task_id: taskId2, job_id: chest.json.job_id, mask_source: { kind: 'selection' } });
    assert.equal(done.json.phase, 'applied', done.text);
    const folder = harness2.fake.findLayerById(done.json.apply.structure.mainGroup.id);
    assert.match(folder.name, /^Chest \[/);
    assert.equal(folder.layers[0], stencil2);
    assert.equal(stencil2.visible, false);
    assert.equal(done.json.apply.structure.stencil.inGroup, folder.id);
    assert.equal(folder.parent.name.startsWith('Skin seed'), true, 'the Chest folder is inside the common Skin');
});

test('stencil move: a layer that cannot be moved is hidden where it is, and the texture is still written', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const group = fake.findLayerByName('Retouch');
    const stencil = await addStencil(fake, { name: 'locked marks', parent: group, shapes: PERSON_SIDES });
    fake.state.failMoveLayerIds.add(stencil.id);
    const taskId = await harness.startTask();
    const { jobId } = await startAndWait(harness, taskId, stencil.id);
    const { applied, root, structure } = await applyAndCheck(harness, taskId, jobId, stencil, { moved: false });
    assert.deepEqual(structure.stencil, { id: stencil.id, name: 'locked marks', inGroup: null, visible: false });
    assert.equal(stencil.parent, group, 'it is still in the person\'s group');
    assert.equal(stencil.visible, false);
    assert.equal(root.layers.includes(stencil), false);
    assert.match(applied.json.next_step, /could not be moved/);
    assert.equal(fake.state.historySteps.length, 1, 'still one History step');
});

test('stencil job: a stray drop is left out, reported in the status, and does not have to lie inside rect', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    // A dust-sized drop: four pixels beside a side of about 4500.
    const drop = { color: YELLOW, center: [370, 70], radii: [1, 1] };
    const stencil = await addStencil(harness.fake, { shapes: [...PERSON_SIDES.slice(0, 2), drop] });
    const taskId = await harness.startTask();
    // This rect holds the two painted sides but not the drop at (370, 70).
    const rect = { x: 40, y: 100, width: 300, height: 100 };
    const { jobId, ready } = await startAndWait(harness, taskId, stencil.id, { rect });
    const leftOut = paintedPixels([drop]);
    assert.equal(leftOut, 4);
    assert.deepEqual(ready.areolas.stencil, { layer_id: stencil.id, stray_paint_px_left_out: leftOut,
        stray_paint_boxes: [alphaBounds(paintShapes([drop]))] });
    assert.equal(ready.areolas.records.length, 1, 'the drop is no side');
    const rectOfPaint = alphaBounds(paintShapes(PERSON_SIDES.slice(0, 2)));
    assert.deepEqual(ready.areolas.region, rectOfPaint, 'the region is that of the kept paint');
    await applyAndCheck(harness, taskId, jobId, stencil);
});

test('stencil job: kept paint outside rect is refused with a rect that holds it; the check is made after the stray drops are gone', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const stencil = await addStencil(harness.fake, { shapes: PERSON_SIDES });
    const taskId = await harness.startTask();
    const start = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: 'tight', recipe: 'areola_v1',
        rect: { x: 40, y: 100, width: 150, height: 100 }, px_per_mm: 4, areola_mask: { layer_id: stencil.id } });
    assert.equal(start.isError, true);
    assert.equal(start.json.error.code, 'AREOLA_OUTSIDE_RECT');
    assert.match(start.json.error.message, /A rect that contains it: \{/);
});

// ---- 6. Refusals ------------------------------------------------------------------------------------

test('refusals: fields.areolas without a stencil, and the recipe areola_v1 without a stencil', () => {
    const base = { rect: { x: 0, y: 0, width: 100, height: 100 }, px_per_mm: 4 };
    const hints = [{ nipple: [10, 10], nippleRadiusPx: 3 }];
    assert.throws(() => recipe.checkRequestShape({ ...base, fields: { areolas: hints } }),
        error => error.code === 'AREOLA_STENCIL_REQUIRED' && /areola_mask/.test(error.message));
    assert.throws(() => recipe.checkRequestShape({ ...base, recipe: 'areola_v1' }), error => error.code === 'AREOLA_STENCIL_REQUIRED');
    assert.throws(() => recipe.checkRequestShape({ ...base, recipe: 'areola_v1', fields: { areolas: hints } }),
        error => error.code === 'AREOLA_STENCIL_REQUIRED');
    // A face alone is not an areola job.
    const face = { eyes: [[10, 10], [30, 10]], noseTip: [20, 20], mouth: [[15, 30], [25, 30]], chin: [20, 40] };
    assert.equal(recipe.checkRequestShape({ ...base, fields: { face } }).layout.areolas, false);
});

test('refusals: the polygon form of areola_mask and every other malformed mask are INVALID_AREOLA_MASK', () => {
    const base = { rect: { x: 0, y: 0, width: 100, height: 100 }, px_per_mm: 4 };
    const polygons = [{ kind: 'areola', points: [[1, 1], [9, 1], [5, 9]] }];
    const masks = [
        { polygons },
        { layer_id: 4, polygons },
        {},
        { layer_id: 0 },
        { layer_id: -3 },
        { layer_id: 2.5 },
        { layer_id: '4' },
        { layer_id: 4, soft: true },
        [4],
        4,
        null
    ];
    for (const mask of masks) {
        assert.throws(() => recipe.checkRequestShape({ ...base, areola_mask: mask }), error => error.code === 'INVALID_AREOLA_MASK', JSON.stringify(mask));
    }
    assert.deepEqual(recipe.checkRequestShape({ ...base, areola_mask: { layer_id: 4 } }).areolaMask, { layer_id: 4 });
});

test('refusals through the tool: no polygon path, and a stencil layer that cannot be read', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    const taskId = await harness.startTask();
    let counter = 0;
    const start = id => harness.call('ps_skin_texture_start', { task_id: taskId, request_id: `refused-${++counter}`, recipe: 'areola_v1', rect: RECT, px_per_mm: 4,
        areola_mask: typeof id === 'number' ? { layer_id: id } : id });
    const scripts = fake.state.scripts.length;
    const polygons = await start({ polygons: [{ kind: 'areola', points: [[1, 1], [9, 1], [5, 9]] }] });
    assert.equal(polygons.json.error.code, 'INVALID_AREOLA_MASK');
    assert.equal(fake.state.scripts.length, scripts, 'nothing reached Photoshop');

    const empty = await addStencil(fake, { name: 'nothing yet' });
    const none = await addStencil(fake, { name: 'only red', shapes: [{ color: RED, center: [100, 150], radii: [30, 20] }] });
    const bigDoc = makeHarness(t, { limits: PATIENT, document: sceneDocument({ width: 4200, height: 4200 }) });
    const bigLayer = await addStencil(bigDoc.fake, { name: 'huge', pixels: { left: 0, top: 0, width: 4200, height: 4200, data: new Uint8Array(0) } });
    const cases = [
        ['a layer id that is not there', 987654, 'AREOLA_STENCIL_MISSING'],
        ['the Background', fake.findLayerByName('Background').id, 'AREOLA_STENCIL_NOT_PIXELS'],
        ['a text layer', fake.findLayerByName('Notes').id, 'AREOLA_STENCIL_NOT_PIXELS'],
        ['a layer without paint', empty.id, 'AREOLA_STENCIL_EMPTY'],
        ['a layer with foreign hues only', none.id, 'AREOLA_STENCIL_EMPTY']
    ];
    for (const [label, id, code] of cases) {
        const answer = await start(id);
        assert.equal(answer.isError, true, label);
        assert.equal(answer.json.error.code, code, `${label}: ${answer.text}`);
    }
    const bigTask = await bigDoc.startTask();
    const tooLarge = await bigDoc.call('ps_skin_texture_start', { task_id: bigTask, request_id: 'large', recipe: 'areola_v1',
        rect: { x: 0, y: 0, width: 4000, height: 4000 }, px_per_mm: 4, areola_mask: { layer_id: bigLayer.id } });
    assert.equal(tooLarge.json.error.code, 'AREOLA_STENCIL_TOO_LARGE', tooLarge.text);
    assert.equal(fake.state.historySteps.length, 0, 'reading the stencil changes nothing');
});

// ---- 7. Rules added after the review ------------------------------------------------------------------

test('stencil tool: if the brush step fails after shapes were drawn, the call still succeeds and says so', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    fake.state.failPaintbrushSelect = true;
    const taskId = await harness.startTask();
    const answer = await harness.call(TOOL, { task_id: taskId, shapes: ELLIPSES });
    assert.equal(answer.isError, false, answer.text);
    assert.equal(answer.json.brush_selected, false);
    assert.ok(answer.json.drawn.areola_px > 3000, 'the drawing is reported');
    const layer = fake.findLayerById(answer.json.layer_id);
    assert.equal(fake.doc.layers[0], layer);
    assert.equal(layer.visible, true);
    assert.equal(layer.pixels.replace, false, 'the shapes are on the layer');
    assert.equal(fake.state.activeTool, undefined, 'the brush was not selected');
    // The same on a layer that already exists: the drawing stays.
    const again = await harness.call(TOOL, { task_id: taskId, layer_id: layer.id, shapes: [
        { part: 'areola', ellipse: { center: [300, 150], radii: [40, 28] } }] });
    assert.equal(again.isError, false, again.text);
    assert.equal(again.json.brush_selected, false);
    assert.equal(layer.pixels.left + layer.pixels.width >= 340, true, 'the second breast was added');
});

test('stencil tool: without drawn shapes the same brush failure is an error and nothing is left behind', run, async t => {
    const harness = makeHarness(t, { document: sceneDocument() });
    const { fake } = harness;
    fake.state.failPaintbrushSelect = true;
    const taskId = await harness.startTask();
    const count = support.flattenLayers(fake.doc.layers).length;
    const created = await harness.call(TOOL, { task_id: taskId });
    assert.equal(created.isError, true, created.text);
    assert.match(created.text, /select paintbrushTool failed/);
    assert.equal(support.flattenLayers(fake.doc.layers).length, count, 'the layer made for this call is removed again');
    // On a person's layer, the visibility they had is restored.
    const mine = await addStencil(fake, { name: 'mine', shapes: [{ color: BLUE, center: [100, 150], radii: [30, 20] }] });
    mine.visible = false;
    const answer = await harness.call(TOOL, { task_id: taskId, layer_id: mine.id });
    assert.equal(answer.isError, true, answer.text);
    assert.equal(mine.visible, false);
    // With the failure gone the same call succeeds and says the brush is set.
    fake.state.failPaintbrushSelect = false;
    const fine = await harness.call(TOOL, { task_id: taskId, layer_id: mine.id });
    assert.equal(fine.isError, false, fine.text);
    assert.equal(fine.json.brush_selected, true);
    assert.equal(mine.visible, true);
});

test('stencil job: a canvas-sized opaque layer is refused as not a stencil, a small opaque rectangle is accepted', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const { fake } = harness;
    // A picture the size of the canvas, every pixel opaque, passed by mistake.
    const picture = new Uint8Array(400 * 300 * 4);
    for (let i = 0; i < 400 * 300; i++) picture.set([0, 102, 255, 255], i * 4);
    const wrong = await addStencil(fake, { name: 'a photo layer', pixels: { left: 0, top: 0, width: 400, height: 300, data: picture } });
    const taskId = await harness.startTask();
    const history = fake.state.historySteps.length;
    const refused = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: 'photo', recipe: 'areola_v1',
        rect: { x: 0, y: 0, width: 400, height: 300 }, px_per_mm: 4, areola_mask: { layer_id: wrong.id } });
    assert.equal(refused.isError, true);
    assert.equal(refused.json.error.code, 'AREOLA_STENCIL_NOT_STENCIL', refused.text);
    assert.equal(wrong.parent, null, 'the layer was not touched');
    assert.equal(fake.state.historySteps.length, history);
    // Mostly other colours, with a little blue, is refused the same way.
    const grey = paintShapes([{ color: GREY, center: [200, 150], radii: [150, 100] }, { color: BLUE, center: [100, 150], radii: [20, 15] }]);
    const mostly = await addStencil(fake, { name: 'mostly grey', pixels: grey });
    const second = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: 'grey', recipe: 'areola_v1',
        rect: RECT, px_per_mm: 4, areola_mask: { layer_id: mostly.id } });
    assert.equal(second.json.error.code, 'AREOLA_STENCIL_NOT_STENCIL', second.text);
    // A small opaque rectangle (not the canvas) is paint.
    const rectangle = new Uint8Array(100 * 60 * 4);
    for (let i = 0; i < 100 * 60; i++) rectangle.set([255, 230, 0, 255], i * 4);
    const small = await addStencil(fake, { name: 'a drawn rectangle', pixels: { left: 120, top: 120, width: 100, height: 60, data: rectangle } });
    const started = await harness.call('ps_skin_texture_start', { task_id: taskId, request_id: 'rectangle', recipe: 'areola_v1',
        rect: RECT, px_per_mm: 4, areola_mask: { layer_id: small.id } });
    assert.equal(started.isError, false, started.text);
    const ready = await harness.waitForPhase(taskId, started.json.job_id, ['ready', 'failed']);
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.error));
    assert.deepEqual(ready.areolas.region, { x: 120, y: 120, width: 100, height: 60 });
});

test('stencil job: an area the agent points at is kept as a side even when it is dust-sized', run, async t => {
    const harness = makeHarness(t, { limits: PATIENT, document: sceneDocument() });
    const speck = { color: YELLOW, center: [370, 70], radii: [1, 1] };
    const stencil = await addStencil(harness.fake, { shapes: [...PERSON_SIDES.slice(0, 2), speck] });
    const taskId = await harness.startTask();
    const { ready } = await startAndWait(harness, taskId, stencil.id, { fields: { areolas: [{ nipple: [370, 70], nippleRadiusPx: 1 }] } });
    assert.equal(ready.areolas.records.length, 2, 'the pointed speck is a side');
    assert.deepEqual(ready.areolas.stencil, { layer_id: stencil.id });
    assert.deepEqual(ready.areolas.region, alphaBounds(paintShapes([...PERSON_SIDES.slice(0, 2), speck])));
});
