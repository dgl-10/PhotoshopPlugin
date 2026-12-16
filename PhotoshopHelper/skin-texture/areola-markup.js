'use strict';

/**
 * Read the blue/yellow areola stencil (task34, reworked in task35).
 *
 * Any transparent pixel layer can be the stencil, wherever it lies in the Layers panel. Blue
 * marks the visible areola, yellow the visible nipple; either may be missing on a side. The
 * paint is the person's decision: Helper reads it as it is. Stray drops far from the painted
 * areas are left out instead of refusing the job, and a mix of blue and yellow at the base of
 * the nipple counts towards both parts, so the join has no hole.
 */

const path = require('node:path');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { resolveUnpackedPath } = require('./unpacked-path');
const { SkinRequestError } = require('./core-adapter');
const { ellipseFromMoments, labelComponents, momentsOf } = require('./areola-detect');
const { MAX_AREOLAS } = require('./areola-geometry');
const readScript = require('./areola-read-script');

/** Largest painted area Helper reads, the same pixel limit as a job rect. */
const MAX_STENCIL_PIXELS = 4096 * 4096;

/** Pieces closer than this share of the larger piece's radius belong to one painted side. */
const SIDE_GAP_SHARE = 0.5;

/**
 * A painted area smaller than this share of the largest one is dust. A small deliberate side,
 * such as a far nipple painted yellow beside a large areola, is far above it.
 */
const MIN_SIDE_SHARE = 0.002;

/** At least this share of the painted pixels must read as blue, yellow or their mix. */
const MIN_STENCIL_SHARE = 0.5;

/** At most this many boxes of left-out paint are reported. */
const MAX_REPORTED_DROPS = 4;

/** Weight from which a pixel counts as painted when fitting the oval and the nipple. */
const FIT_LEVEL = 128;

/** Pieces beyond this count (fine noise) are left out before grouping. */
const MAX_PIECES = 2000;

/** Read the stencil at native size. The exchange file is consumed locally even on a refusal. */
async function readMarkup(transport, { document, layerId, folder, nativeFolder, timeout, anchors = [], workerTimeoutMs = 60_000 }) {
    const fileName = readScript.newReadFileName();
    let data, stencilParent = null;
    try {
        const answer = await transport.run(readScript.buildReadScript({ fileName,
            layerId, maxPixels: MAX_STENCIL_PIXELS, document }), 'skin texture: read the areola stencil', timeout);
        const read = answer && answer.result;
        if (read?.ok !== true) throw new SkinRequestError(read?.code || 'READ_FAILED', read?.message || 'Photoshop could not read the areola stencil.');
        if (read.folder !== nativeFolder || read.file !== fileName) throw new SkinRequestError('READ_FAILED', 'Unexpected Photoshop stencil exchange file.');
        data = readScript.takeReadFile(folder, fileName);
        stencilParent = read.stencilParent || null;
    } finally {
        readScript.removeReadFile(folder, fileName);
    }
    const { header, samples } = data;
    const { width, height, sourceBounds: b, components, componentSize } = header;
    const crop = { x: b.left, y: b.top, width, height };
    if (header.kind !== 'markup' || ![3, 4].includes(components) || componentSize !== 8
        || ![crop.x, crop.y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1
        || b.right - b.left !== width || b.bottom - b.top !== height || crop.x < 0 || crop.y < 0
        || crop.x + width > document.width || crop.y + height > document.height) {
        throw new SkinRequestError('READ_FAILED', 'Photoshop returned unexpected areola stencil bounds or pixel format.');
    }
    // Classification and fitting may touch millions of pixels. Keep the MCP and bridge
    // responsive and return only the two weights and the painted sides, never the RGBA strokes.
    const wholeCanvas = crop.x === 0 && crop.y === 0 && width === document.width && height === document.height;
    const worker = new Worker(resolveUnpackedPath(path.join(__dirname, 'areola-markup.js')), {
        workerData: { samples, components, crop, anchors, wholeCanvas }, transferList: [samples.buffer]
    });
    let timer = null;
    try {
        return await new Promise((resolve, reject) => {
            let settled = false;
            const settle = fn => value => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            };
            const finishResolve = settle(resolve);
            const finishReject = settle(reject);
            if (Number.isFinite(workerTimeoutMs) && workerTimeoutMs > 0) {
                timer = setTimeout(() => {
                    worker.terminate().catch(() => {});
                    finishReject(new SkinRequestError('READ_TIMEOUT', 'Reading the areola stencil timed out.'));
                }, workerTimeoutMs);
            }
            worker.once('message', result => {
                if (result.error) finishReject(new SkinRequestError(result.error.code, result.error.message));
                else finishResolve({ ...result, stencilParent });
            });
            worker.once('error', finishReject);
            worker.once('exit', code => finishReject(new Error(`The areola stencil worker exited (${code}) without a result.`)));
        });
    } finally {
        clearTimeout(timer);
        await worker.terminate();
    }
}

/**
 * Section 11 weights of one RGB pixel with straight alpha: [w_areola, w_nipple].
 * Blue and cyan hues are areola, warm yellow is nipple. Hues between them are a mix of the two
 * strokes; t is the yellow share, and each part keeps its full weight up to an even mix, so the
 * larger weight stays high across the join.
 */
function weightsOf(r, g, b, alpha) {
    if (!alpha) return null;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), chroma = max - min;
    if (chroma < Math.max(10, max * 0.12)) return null;
    const hue = 60 * (max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma);
    let t;
    if (hue >= 27 && hue <= 80) t = 1;
    else if (hue >= 168 && hue <= 265) t = 0;
    else if (hue > 80 && hue < 168) t = (168 - hue) / 88;
    else return null;
    return [Math.round(alpha * Math.min(1, 2 * (1 - t))), Math.round(alpha * Math.min(1, 2 * t))];
}

/** Group paint pieces that lie close together; a broken stroke stays one side. */
function groupPieces(pieces) {
    const parent = pieces.map((_, i) => i);
    const root = i => (parent[i] === i ? i : (parent[i] = root(parent[i])));
    for (let i = 0; i < pieces.length; i++) {
        for (let j = i + 1; j < pieces.length; j++) {
            const a = pieces[i], b = pieces[j];
            const gap = Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));
            const reach = Math.max(2, SIDE_GAP_SHARE * Math.sqrt(Math.max(a.size, b.size) / Math.PI));
            if (gap <= reach) parent[root(j)] = root(i);
        }
    }
    return pieces.map((_, i) => root(i));
}

/**
 * Turn the painted pixels into section 11 weights and painted sides.
 *
 * @param {number[][]} [anchors] - Points the agent gave in fields.areolas. A painted area one of
 *   them points at is never left out as a drop.
 * @param {boolean} [wholeCanvas] - The read covers the whole document: an opaque layer of that
 *   size is a picture, not a stencil.
 * @returns {{ rect: object, weights: Uint8Array, sides: object[], ignoredPx: number, ignoredBoxes: object[] }}
 *   rect - the document pixels of the kept paint; sides - per painted area, left to right, the
 *   fitted blue oval and yellow nipple (either may be null) and the area's box in document pixels.
 */
function decodePaint(samples, components, crop, anchors = [], wholeCanvas = false) {
    const { width, height } = crop;
    const weights = new Uint8Array(width * height * 2);
    let paintedPx = 0, readPx = 0, transparentPx = 0;
    for (let i = 0, at = 0; at < weights.length; i += components, at += 2) {
        const alpha = components === 4 ? samples[i + 3] : 255;
        if (!alpha) { transparentPx++; continue; }
        paintedPx++;
        const w = weightsOf(samples[i], samples[i + 1], samples[i + 2], alpha);
        if (w) { weights[at] = w[0]; weights[at + 1] = w[1]; readPx++; }
    }
    if (!readPx) throw new SkinRequestError('AREOLA_STENCIL_EMPTY', 'The stencil layer has no blue or yellow paint.');
    // A photo layer passed by mistake is not read as paint: the stencil would be its skin
    // tones, and apply would move that layer into the new group. A small opaque shape, such as
    // a rectangle the agent drew, is still paint.
    if ((wholeCanvas && !transparentPx) || readPx < MIN_STENCIL_SHARE * paintedPx) {
        throw new SkinRequestError('AREOLA_STENCIL_NOT_STENCIL', transparentPx
            ? 'The layer holds mostly colours other than blue and yellow, so it does not read as a blue/yellow stencil.'
            : 'The layer has no transparent pixels, so it does not read as a blue/yellow stencil.');
    }

    const painted = i => weights[2 * i] > 0 || weights[2 * i + 1] > 0;
    const { labels, sizes } = labelComponents(width, height, painted);
    const boxes = sizes.map((size, id) => ({ id, size, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }));
    for (let i = 0; i < labels.length; i++) {
        const box = boxes[labels[i]];
        if (!box) continue;
        const x = i % width, y = (i - x) / width;
        if (x < box.x0) box.x0 = x;
        if (y < box.y0) box.y0 = y;
        if (x + 1 > box.x1) box.x1 = x + 1;
        if (y + 1 > box.y1) box.y1 = y + 1;
    }
    const pieces = boxes.slice().sort((a, b) => b.size - a.size).slice(0, MAX_PIECES);
    const groupOfPiece = groupPieces(pieces);
    const groups = new Map();
    pieces.forEach((piece, i) => {
        const key = groupOfPiece[i];
        const group = groups.get(key) || { pieces: new Set(), size: 0, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        group.pieces.add(piece.id);
        group.size += piece.size;
        group.x0 = Math.min(group.x0, piece.x0); group.y0 = Math.min(group.y0, piece.y0);
        group.x1 = Math.max(group.x1, piece.x1); group.y1 = Math.max(group.y1, piece.y1);
        groups.set(key, group);
    });
    // An area the agent points at is kept first; then the largest ones, leaving out only dust.
    const pointedAt = group => anchors.some(([ax, ay]) => {
        const reach = Math.max(group.x1 - group.x0, group.y1 - group.y0);
        const dx = Math.max(crop.x + group.x0 - ax, 0, ax - (crop.x + group.x1));
        const dy = Math.max(crop.y + group.y0 - ay, 0, ay - (crop.y + group.y1));
        return Math.hypot(dx, dy) <= reach;
    });
    const ordered = [...groups.values()].sort((a, b) => (pointedAt(b) - pointedAt(a)) || (b.size - a.size));
    const largest = Math.max(...ordered.map(group => group.size));
    const kept = ordered.filter(group => pointedAt(group) || group.size >= MIN_SIDE_SHARE * largest).slice(0, MAX_AREOLAS);
    const ignoredBoxes = ordered.filter(group => !kept.includes(group)).slice(0, MAX_REPORTED_DROPS)
        .map(group => ({ x: crop.x + group.x0, y: crop.y + group.y0, width: group.x1 - group.x0, height: group.y1 - group.y0 }));

    // Paint outside the kept sides is a stray drop. It is left out of the stencil, so it
    // neither draws texture nor cuts a hole into the general skin texture.
    const sideOf = new Int32Array(labels.length).fill(-1);
    let ignoredPx = 0;
    for (let i = 0; i < labels.length; i++) {
        if (labels[i] < 0) continue;
        const side = kept.findIndex(group => group.pieces.has(labels[i]));
        if (side < 0) {
            weights[2 * i] = 0;
            weights[2 * i + 1] = 0;
            ignoredPx++;
        } else {
            sideOf[i] = side;
        }
    }

    const x0 = Math.min(...kept.map(g => g.x0)), y0 = Math.min(...kept.map(g => g.y0));
    const x1 = Math.max(...kept.map(g => g.x1)), y1 = Math.max(...kept.map(g => g.y1));
    const map = { left: crop.x, top: crop.y, scaleX: 1, scaleY: 1 };
    const fit = (side, channel) => {
        let belongs = i => sideOf[i] === side && weights[2 * i + channel] >= FIT_LEVEL;
        let m = momentsOf(width, height, belongs);
        if (m.n < 3) {
            belongs = i => sideOf[i] === side && weights[2 * i + channel] > 0;
            m = momentsOf(width, height, belongs);
        }
        return m.n < 3 ? null : { oval: ellipseFromMoments(m, map), belongs };
    };
    const sides = kept.map((group, side) => {
        const blue = fit(side, 0), yellow = fit(side, 1);
        let oval = blue && blue.oval;
        if (blue && yellow) {
            // The nipple sits inside the areola in front of the camera: include the yellow
            // inside the blue oval, so the hole left by the nipple does not widen the fit.
            const e = oval, t = e.angleDeg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
            const inside = i => {
                const dx = crop.x + i % width + 0.5 - e.center[0], dy = crop.y + Math.floor(i / width) + 0.5 - e.center[1];
                const u = (dx * c + dy * s) / e.radii[0], v = (-dx * s + dy * c) / e.radii[1];
                return u * u + v * v <= 1;
            };
            const m = momentsOf(width, height, i => blue.belongs(i) || (yellow.belongs(i) && inside(i)));
            oval = ellipseFromMoments(m, map);
        }
        const nipple = yellow ? { center: yellow.oval.center, radius: Math.max(0.25, yellow.oval.radii[1]) } : null;
        const box = { x: crop.x + group.x0, y: crop.y + group.y0, width: group.x1 - group.x0, height: group.y1 - group.y0 };
        return { areola: oval, nipple, box };
    }).sort((a, b) => (a.areola || a.nipple).center[0] - (b.areola || b.nipple).center[0]);

    const rect = { x: crop.x + x0, y: crop.y + y0, width: x1 - x0, height: y1 - y0 };
    const cropped = new Uint8Array(rect.width * rect.height * 2);
    for (let y = 0; y < rect.height; y++) {
        const from = ((y + y0) * width + x0) * 2;
        cropped.set(weights.subarray(from, from + rect.width * 2), y * rect.width * 2);
    }
    return { rect, weights: cropped, sides, ignoredPx, ignoredBoxes };
}

if (!isMainThread && require.main === module) {
    try {
        const { samples, components, crop, anchors, wholeCanvas } = workerData;
        const result = decodePaint(samples, components, crop, anchors, wholeCanvas);
        parentPort.postMessage(result, [result.weights.buffer]);
    } catch (error) {
        parentPort.postMessage({ error: { code: error.code || 'READ_FAILED', message: String(error.message || error) } });
    }
}

module.exports = {
    decodePaint, readMarkup,
    // Exported for testing only.
    weightsOf
};
