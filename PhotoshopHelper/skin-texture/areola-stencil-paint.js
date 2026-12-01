'use strict';

/**
 * task35: the agent's own part of the blue/yellow areola stencil, as pixels.
 *
 * The same text runs in two places: Helper requires it (validation and tests), and the stencil
 * script embeds it to rasterize inside Photoshop, so only small shape JSON crosses the bridge.
 * It therefore uses no Node or UXP API.
 *
 * Shapes are in document pixels. An areola shape fades inwards over a few per cent of its size,
 * which is close to the 1-5 mm soft edge of contract section 11 without knowing the scale; a
 * nipple shape has a one-pixel edge. Yellow is composed over blue the way a brush stroke would
 * be, so the stencil reader sees the same colours a person paints.
 */
var SkinStencilPaint = (function () {
    const BLUE = [0, 102, 255];
    const YELLOW = [255, 230, 0];
    const MAX_SHAPES = 8;
    const MAX_POINTS = 64;
    const AREOLA_FADE_SHARE = 0.08;

    /** Check one agent shape and return it in a canonical form, or a message. */
    function checkShape(shape, label) {
        const finite = n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e7;
        const isPoint = p => Array.isArray(p) && p.length === 2 && p.every(finite);
        if (!shape || typeof shape !== 'object' || Array.isArray(shape)) return { error: `${label} must be an object.` };
        const unknown = Object.keys(shape).filter(key => !['part', 'points', 'ellipse'].includes(key));
        if (unknown.length) return { error: `${label} has unknown fields: ${unknown.join(', ')}.` };
        if (shape.part !== 'areola' && shape.part !== 'nipple') return { error: `${label}.part must be "areola" or "nipple".` };
        if ((shape.points === undefined) === (shape.ellipse === undefined)) return { error: `${label} needs points or ellipse.` };
        if (shape.points !== undefined) {
            if (!Array.isArray(shape.points) || shape.points.length < 3 || shape.points.length > MAX_POINTS || !shape.points.every(isPoint)) {
                return { error: `${label}.points must be 3 to ${MAX_POINTS} [x, y] document pixel points.` };
            }
            return { shape: { part: shape.part, points: shape.points.map(p => [p[0], p[1]]) } };
        }
        const e = shape.ellipse;
        if (!e || typeof e !== 'object' || !isPoint(e.center) || !Array.isArray(e.radii) || e.radii.length !== 2
            || !e.radii.every(r => finite(r) && r >= 0.5) || (e.angleDeg !== undefined && !finite(e.angleDeg))
            || Object.keys(e).some(key => !['center', 'radii', 'angleDeg'].includes(key))) {
            return { error: `${label}.ellipse must be { center: [x, y], radii: [rx, ry] (at least 0.5), angleDeg }.` };
        }
        return { shape: { part: shape.part, ellipse: { center: [e.center[0], e.center[1]], radii: [e.radii[0], e.radii[1]], angleDeg: e.angleDeg || 0 } } };
    }

    /** Validate the whole list; returns { shapes } or { error }. */
    function checkShapes(raw) {
        if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_SHAPES) return { error: `shapes must contain 1 to ${MAX_SHAPES} shapes.` };
        const shapes = [];
        for (let i = 0; i < raw.length; i++) {
            const checked = checkShape(raw[i], `shapes[${i}]`);
            if (checked.error) return checked;
            shapes.push(checked.shape);
        }
        return { shapes };
    }

    function extentOf(shape) {
        if (shape.points) {
            const xs = shape.points.map(p => p[0]), ys = shape.points.map(p => p[1]);
            return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        }
        const { center, radii, angleDeg } = shape.ellipse;
        const t = angleDeg * Math.PI / 180;
        const hx = Math.hypot(radii[0] * Math.cos(t), radii[1] * Math.sin(t));
        const hy = Math.hypot(radii[0] * Math.sin(t), radii[1] * Math.cos(t));
        return [center[0] - hx, center[1] - hy, center[0] + hx, center[1] + hy];
    }

    /** Integer pixel rectangle of all shapes inside the document, or null when none is on it. */
    function boundsOf(shapes, document) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const shape of shapes) {
            const e = extentOf(shape);
            x0 = Math.min(x0, e[0]); y0 = Math.min(y0, e[1]); x1 = Math.max(x1, e[2]); y1 = Math.max(y1, e[3]);
        }
        const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0));
        const right = Math.min(document.width, Math.ceil(x1)), bottom = Math.min(document.height, Math.ceil(y1));
        return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
    }

    function areaOf(shape) {
        if (shape.ellipse) return Math.PI * shape.ellipse.radii[0] * shape.ellipse.radii[1];
        let sum = 0;
        const p = shape.points;
        for (let i = 0; i < p.length; i++) {
            const a = p[i], b = p[(i + 1) % p.length];
            sum += a[0] * b[1] - b[0] * a[1];
        }
        return Math.abs(sum) / 2;
    }

    function smooth(t) {
        if (t <= 0) return 0;
        if (t >= 1) return 1;
        return t * t * (3 - 2 * t);
    }

    /** Distance from a point to the segment a-b. */
    function segmentDistance(x, y, a, b) {
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const length2 = dx * dx + dy * dy;
        const t = length2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length2)) : 0;
        return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
    }

    /** Coverage 0..1 of one shape at pixel centres of rect, with the inward fade. */
    function coverageOf(shape, rect, out) {
        const fade = shape.part === 'areola' ? Math.max(1, AREOLA_FADE_SHARE * Math.sqrt(areaOf(shape) / Math.PI)) : 1;
        if (shape.ellipse) {
            const { center, radii, angleDeg } = shape.ellipse;
            const t = angleDeg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
            const small = Math.min(radii[0], radii[1]);
            for (let y = 0; y < rect.height; y++) {
                for (let x = 0; x < rect.width; x++) {
                    const dx = rect.x + x + 0.5 - center[0], dy = rect.y + y + 0.5 - center[1];
                    const u = (dx * c + dy * s) / radii[0], v = (-dx * s + dy * c) / radii[1];
                    const q = Math.sqrt(u * u + v * v);
                    if (q >= 1) continue;
                    const i = y * rect.width + x;
                    out[i] = Math.max(out[i], smooth((1 - q) * small / fade));
                }
            }
            return;
        }
        const points = shape.points;
        const edges = points.map((p, i) => [p, points[(i + 1) % points.length]]);
        for (let y = 0; y < rect.height; y++) {
            const cy = rect.y + y + 0.5;
            const hits = [];
            for (const [a, b] of edges) {
                if ((a[1] > cy) !== (b[1] > cy)) hits.push(a[0] + (cy - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
            }
            hits.sort((p, q) => p - q);
            for (let k = 0; k + 1 < hits.length; k += 2) {
                const left = Math.max(rect.x, Math.ceil(hits[k] - 0.5));
                const right = Math.min(rect.x + rect.width, Math.ceil(hits[k + 1] - 0.5));
                for (let px = left; px < right; px++) {
                    let distance = fade;
                    for (const [a, b] of edges) {
                        distance = Math.min(distance, segmentDistance(px + 0.5, cy, a, b));
                        if (distance <= 0) break;
                    }
                    const i = y * rect.width + px - rect.x;
                    out[i] = Math.max(out[i], smooth(distance / fade));
                }
            }
        }
    }

    /**
     * 8-bit straight-alpha sRGB pixels of the shapes over rect: blue areola, yellow nipple on top.
     *
     * @returns {{ rgba: Uint8Array, areolaPx: number, nipplePx: number }}
     */
    function paint(shapes, rect) {
        const count = rect.width * rect.height;
        const areola = new Float32Array(count), nipple = new Float32Array(count);
        for (const shape of shapes) coverageOf(shape, rect, shape.part === 'nipple' ? nipple : areola);
        const rgba = new Uint8Array(count * 4);
        let areolaPx = 0, nipplePx = 0;
        for (let i = 0; i < count; i++) {
            const n = nipple[i], a = areola[i] * (1 - n);
            const alpha = n + a;
            if (alpha <= 0) continue;
            if (areola[i] > 0) areolaPx++;
            if (n > 0) nipplePx++;
            for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round((YELLOW[c] * n + BLUE[c] * a) / alpha);
            rgba[i * 4 + 3] = Math.round(alpha * 255);
        }
        return { rgba, areolaPx, nipplePx };
    }

    return { checkShapes, boundsOf, paint };
})();

if (typeof module !== 'undefined') module.exports = SkinStencilPaint;
