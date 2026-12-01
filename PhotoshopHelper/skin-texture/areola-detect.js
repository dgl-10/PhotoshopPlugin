'use strict';

/**
 * Raster helpers of the areola stencil reader (areola-markup.js): connected pieces of paint and the
 * ellipse of a set of cells from its moments. Pure functions on typed arrays, no host dependencies.
 *
 * Coordinates: a grid maps to the document by
 *     docX = map.left + (x + 0.5) * map.scaleX,  docY = map.top + (y + 0.5) * map.scaleY.
 */

/**
 * Label 8-connected components of the cells where `inside(i)` is true.
 *
 * @returns {{ labels: Int32Array, sizes: number[] }} labels: -1 outside, component index inside.
 */
function labelComponents(width, height, inside, connectivity = 8) {
    const labels = new Int32Array(width * height).fill(-1);
    const sizes = [];
    const stack = new Int32Array(width * height);
    for (let start = 0; start < labels.length; start++) {
        if (labels[start] !== -1 || !inside(start)) continue;
        const id = sizes.length;
        let top = 0, size = 0;
        stack[top++] = start;
        labels[start] = id;
        while (top) {
            const i = stack[--top];
            size++;
            const x = i % width, y = (i - x) / width;
            for (let dy = -1; dy <= 1; dy++) {
                const ny = y + dy;
                if (ny < 0 || ny >= height) continue;
                for (let dx = -1; dx <= 1; dx++) {
                    if (!dx && !dy) continue;
                    if (connectivity === 4 && dx && dy) continue;
                    const nx = x + dx;
                    if (nx < 0 || nx >= width) continue;
                    const j = ny * width + nx;
                    if (labels[j] === -1 && inside(j)) { labels[j] = id; stack[top++] = j; }
                }
            }
        }
        sizes.push(size);
    }
    return { labels, sizes };
}

/**
 * Ellipse with the same area centroid and second moments as a set of grid cells, in document
 * pixels. A filled ellipse with half-axes a >= b has covariance eigenvalues a^2/4 and b^2/4; each
 * cell is a unit square, which adds 1/12 to the variance along both grid axes, removed here.
 *
 * @param {{n: number, sx: number, sy: number, sxx: number, syy: number, sxy: number}} m - Sums over cells.
 * @param {{left: number, top: number, scaleX: number, scaleY: number}} map
 * @returns {{ center: number[], radii: number[], angleDeg: number }}
 */
function ellipseFromMoments(m, map) {
    const mx = m.sx / m.n, my = m.sy / m.n;
    const cxx = (m.sxx / m.n - mx * mx + 1 / 12) * map.scaleX * map.scaleX;
    const cyy = (m.syy / m.n - my * my + 1 / 12) * map.scaleY * map.scaleY;
    const cxy = (m.sxy / m.n - mx * my) * map.scaleX * map.scaleY;
    const half = (cxx + cyy) / 2, diff = Math.sqrt(((cxx - cyy) / 2) ** 2 + cxy * cxy);
    const l1 = half + diff, l2 = Math.max(half - diff, 1e-9);
    // Eigenvector of the larger eigenvalue; for a circle any direction is right and 0 is reported.
    let angle = diff < 1e-9 ? 0 : 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    let angleDeg = angle * 180 / Math.PI;
    if (angleDeg <= -90) angleDeg += 180;
    if (angleDeg > 90) angleDeg -= 180;
    return {
        center: [map.left + (mx + 0.5) * map.scaleX, map.top + (my + 0.5) * map.scaleY],
        radii: [2 * Math.sqrt(l1), 2 * Math.sqrt(l2)],
        angleDeg
    };
}

/** Accumulate moment sums for the cells of one label (or of a predicate). */
function momentsOf(width, height, belongs) {
    const m = { n: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0 };
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (!belongs(y * width + x)) continue;
            m.n++; m.sx += x; m.sy += y; m.sxx += x * x; m.syy += y * y; m.sxy += x * y;
        }
    }
    return m;
}

module.exports = { labelComponents, ellipseFromMoments, momentsOf };
