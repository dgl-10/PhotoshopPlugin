'use strict';

/**
 * task35: the blue/yellow stencil layer in Photoshop (ps_skin_texture_areola_stencil).
 *
 * The script finds the layer the agent names (any pixel layer, anywhere in the panel), reuses
 * Helper's own root layer, or creates it. When the agent passes shapes, they are drawn only on
 * empty pixels: if the shapes' rectangle already holds paint, nothing is drawn. Paint already
 * on the layer belongs to the person, and the agent never repaints it. The layer is then shown
 * and selected with the Brush and the two colours, so the person can paint their part.
 */

const fs = require('node:fs');
const path = require('node:path');
const { SkinRequestError } = require('./core-adapter');
const paint = require('./areola-stencil-paint');

const STENCIL_LAYER_NAME = 'Areola stencil [blue / yellow]';
const PAINT_SOURCE_FILE = path.join(__dirname, 'areola-stencil-paint.js');
let paintSource = null;

/**
 * Validate the tool arguments before anything reaches Photoshop.
 *
 * @param {object} args - layer_id and shapes as the agent sent them.
 * @returns {{ layerId: number|null, shapes: object[]|null }}
 */
function normalizeStencilArgs(args) {
    const fail = message => { throw new SkinRequestError('INVALID_AREOLA_STENCIL', message); };
    let layerId = null;
    if (args.layer_id !== undefined) {
        if (!Number.isSafeInteger(args.layer_id) || args.layer_id < 1) fail('layer_id must be a positive integer.');
        layerId = args.layer_id;
    }
    let shapes = null;
    if (args.shapes !== undefined) {
        const checked = paint.checkShapes(args.shapes);
        if (checked.error) fail(checked.error);
        shapes = checked.shapes;
    }
    return { layerId, shapes };
}

/**
 * @param {object} expect
 * @param {number|null} expect.layerId - Layer the agent named, or null for Helper's own layer.
 * @param {object[]|null} expect.shapes - Canonical shapes to draw, or null.
 * @returns {string} UXP script for agent_execute_script.
 */
function buildStencilScript({ layerId = null, shapes = null } = {}) {
    if (shapes && paintSource === null) paintSource = fs.readFileSync(PAINT_SOURCE_FILE, 'utf8');
    return `// Skin texture: prepare or show the areola stencil layer${shapes ? ' and draw shapes on its empty pixels' : ''}.
// Built by PhotoshopHelper/skin-texture/areola-stencil-layer.js. Do not edit or resend by hand.
const EXPECT = ${JSON.stringify({ name: STENCIL_LAYER_NAME, layerId, shapes })};
const PAINT_SOURCE = ${JSON.stringify(shapes ? paintSource : null)};
const C = require('photoshop').constants;
function allLayers(container, out) {
    for (const item of Array.from(container.layers || [])) {
        out.push(item);
        if (item.layers) allLayers(item, out);
    }
    return out;
}
const roots = Array.from(doc.layers);
let layer = null;
if (EXPECT.layerId !== null) {
    layer = allLayers(doc, []).find(item => item.id === EXPECT.layerId) || null;
    if (!layer) return { ok: false, code: 'AREOLA_STENCIL_MISSING', message: 'Layer ' + EXPECT.layerId + ' is not in the document.' };
    if (layer.kind !== C.LayerKind.NORMAL || layer.isBackgroundLayer) {
        return { ok: false, code: 'AREOLA_STENCIL_NOT_PIXELS', message: 'Layer "' + layer.name + '" is not a transparent pixel layer, so it cannot hold the stencil.' };
    }
} else {
    layer = roots.find(item => item.name === EXPECT.name && item.kind === C.LayerKind.NORMAL) || null;
}
const P = PAINT_SOURCE ? new Function('module', PAINT_SOURCE + '\\nreturn SkinStencilPaint;')(undefined) : null;
const area = P ? P.boundsOf(EXPECT.shapes, { width: doc.width, height: doc.height }) : null;
const sixteen = doc.bitsPerChannel === C.BitsPerChannelType.SIXTEEN;
if (P) {
    if (!area) return { ok: false, code: 'AREOLA_STENCIL_OUTSIDE', message: 'The shapes lie outside the canvas. Nothing was drawn.' };
    if (!sixteen && doc.bitsPerChannel !== C.BitsPerChannelType.EIGHT) {
        return { ok: false, code: 'UNSUPPORTED_DEPTH', message: 'Shapes can be drawn in 8 and 16 bit documents only. Nothing was drawn.' };
    }
}
const created = !layer;
const oldVisibility = layer ? layer.visible : false;
let drawn = null;
try {
    if (!layer) {
        layer = await doc.createPixelLayer({ name: EXPECT.name });
        if (roots.length && doc.layers[0].id !== layer.id) await layer.move(roots[0], C.ElementPlacement.PLACEBEFORE);
        if (!Array.from(doc.layers).some(item => item.id === layer.id)) throw new Error('The new stencil layer is not at the top of the layer hierarchy.');
    }
    if (P) {
        // Existing paint is the person's. The agent's shapes go only where the layer is empty.
        const b = layer.boundsNoEffects;
        const hit = b ? { left: Math.max(area.x, +b.left), top: Math.max(area.y, +b.top),
            right: Math.min(area.x + area.width, +b.right), bottom: Math.min(area.y + area.height, +b.bottom) } : null;
        if (!created && hit && hit.right > hit.left && hit.bottom > hit.top) {
            const read = await imaging.getPixels({ documentID: doc.id, layerID: layer.id, sourceBounds: hit, componentSize: 8,
                colorSpace: 'RGB', colorProfile: 'sRGB IEC61966-2.1', applyAlpha: false });
            let occupied = false;
            try {
                const data = await read.imageData.getData({ chunky: true });
                const { width, height, components } = read.imageData;
                const sb = read.sourceBounds;
                occupied = components !== 4;
                for (let y = 0; y < height && !occupied; y++) {
                    const docY = +sb.top + y;
                    if (docY < area.y || docY >= area.y + area.height) continue;
                    for (let x = 0; x < width; x++) {
                        const docX = +sb.left + x;
                        if (docX >= area.x && docX < area.x + area.width && data[(y * width + x) * 4 + 3]) { occupied = true; break; }
                    }
                }
            } finally {
                read.imageData.dispose();
            }
            if (occupied) {
                return { ok: false, code: 'AREOLA_STENCIL_OCCUPIED', layer_id: layer.id, rect: area,
                    message: 'Layer "' + layer.name + '" already has paint inside the shapes\\' rectangle ' + JSON.stringify(area)
                        + '. Helper draws only on empty parts of the stencil, and existing paint stays as it is. Nothing was drawn.' };
            }
        }
        const painted = P.paint(EXPECT.shapes, area);
        const pixels = sixteen ? Uint16Array.from(painted.rgba, v => Math.round(v * 32768 / 255)) : painted.rgba;
        const options = { width: area.width, height: area.height, components: 4, chunky: true,
            colorSpace: 'RGB', colorProfile: 'sRGB IEC61966-2.1' };
        if (sixteen) options.fullRange = false;
        const imageData = await imaging.createImageDataFromBuffer(pixels, options);
        try {
            // The rectangle is empty on this layer, so adding pixels changes nothing else.
            await imaging.putPixels({ documentID: doc.id, layerID: layer.id, imageData,
                targetBounds: { left: area.x, top: area.y }, replace: false });
        } finally {
            imageData.dispose();
        }
        drawn = { rect: area, areola_px: painted.areolaPx, nipple_px: painted.nipplePx };
    }
    // The brush and colours are a convenience for the person. Once shapes are drawn, a failure
    // here must not report the drawing as failed: the answer says the brush was not set.
    let brush = true;
    try {
        const selected = await action.batchPlay([
            { _obj: 'select', _target: [{ _ref: 'layer', _id: layer.id }], makeVisible: false },
            { _obj: 'select', _target: [{ _ref: 'paintbrushTool' }] }
        ], { synchronousExecution: true });
        const failure = (selected || []).find(item => item && item._obj === 'error');
        if (failure) throw new Error(failure.message);
        function rgb(r, g, b) {
            const color = new app.SolidColor();
            color.rgb.red = r;
            color.rgb.green = g;
            color.rgb.blue = b;
            return color;
        }
        app.foregroundColor = rgb(0, 102, 255);
        app.backgroundColor = rgb(255, 230, 0);
    } catch (brushError) {
        if (!drawn) throw brushError;
        brush = false;
    }
    layer.visible = true;
    return { ok: true, layer_id: layer.id, name: layer.name, created, drawn, brush_selected: brush,
        foreground: '#0066FF', background: '#FFE600' };
} catch (error) {
    if (layer) {
        if (created) await layer.delete();
        else layer.visible = oldVisibility;
    }
    throw error;
}
`;
}

module.exports = { STENCIL_LAYER_NAME, normalizeStencilArgs, buildStencilScript };
