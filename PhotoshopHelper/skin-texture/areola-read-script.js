'use strict';

/**
 * Read-only Photoshop script: hand Helper the pixels of the blue/yellow areola stencil layer through
 * a file in the plugin's data folder (the same folder the texture exchange files use, in the other
 * direction). The agent receives Helper's numbers, never these pixels.
 *
 * The stencil can be any transparent pixel layer, wherever it lies in the Layers panel (task35). Its
 * pixels are read at full size in 8-bit sRGB with straight alpha; the layer's own opacity, fill and
 * visibility are display settings and do not change them.
 *
 * File layout: "SKAR0001", uint32 little-endian header length H, H bytes of ASCII JSON header
 * { kind, width, height, components, componentSize, sourceBounds }, then the samples, row-major,
 * chunky, 8 bits per sample.
 *
 * The script changes nothing in the document. Helper deletes the file after reading it.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAGIC = 'SKAR0001';
const FILE_PREFIX = 'skin-areola-read-';

/** A fresh file name for one read; Helper owns and removes it. */
function newReadFileName() {
    return `${FILE_PREFIX}${crypto.randomBytes(6).toString('hex')}.bin`;
}

/**
 * @param {object} expect
 * @param {string} expect.fileName - From newReadFileName.
 * @param {number} expect.layerId - The stencil layer.
 * @param {number} expect.maxPixels - Largest stencil area read.
 * @param {{id: number, width: number, height: number}} [expect.document] - The document the job checked.
 * @returns {string} UXP script for agent_execute_script.
 */
function buildReadScript(expect) {
    return `// Skin texture: read the areola stencil layer for local measurement.
// Built by PhotoshopHelper/skin-texture/areola-read-script.js. Read-only. Do not edit or resend by hand.
const EXPECT = ${JSON.stringify(expect)};
const uxp = require('uxp');
const folder = await uxp.storage.localFileSystem.getDataFolder();
const facts = { id: doc.id, width: doc.width, height: doc.height };
if (EXPECT.document && (facts.id !== EXPECT.document.id || facts.width !== EXPECT.document.width || facts.height !== EXPECT.document.height)) {
    return { ok: false, code: 'STALE_DOCUMENT', message: 'The document changed before the areola stencil could be read.' };
}
const all = [];
(function collect(container) {
    for (const item of Array.from(container.layers || [])) {
        all.push(item);
        if (item.layers) collect(item);
    }
})(doc);
const layer = all.find(item => item.id === EXPECT.layerId);
if (!layer) return { ok: false, code: 'AREOLA_STENCIL_MISSING', message: 'Layer ' + EXPECT.layerId + ' is not in the document.' };
if (layer.kind !== require('photoshop').constants.LayerKind.NORMAL || layer.isBackgroundLayer) {
    return { ok: false, code: 'AREOLA_STENCIL_NOT_PIXELS', message: 'Layer "' + layer.name + '" is not a transparent pixel layer, so it cannot hold the stencil.' };
}
const paint = layer.boundsNoEffects;
if (!paint || paint.right <= paint.left || paint.bottom <= paint.top) {
    return { ok: false, code: 'AREOLA_STENCIL_EMPTY', message: 'Layer "' + layer.name + '" has no paint.' };
}
const clipped = { left: Math.max(0, paint.left), top: Math.max(0, paint.top),
    right: Math.min(doc.width, paint.right), bottom: Math.min(doc.height, paint.bottom) };
if (clipped.right <= clipped.left || clipped.bottom <= clipped.top) {
    return { ok: false, code: 'AREOLA_STENCIL_EMPTY', message: 'The paint on layer "' + layer.name + '" lies outside the canvas.' };
}
if ((clipped.right - clipped.left) * (clipped.bottom - clipped.top) > EXPECT.maxPixels) {
    return { ok: false, code: 'AREOLA_STENCIL_TOO_LARGE', message: 'The paint on layer "' + layer.name + '" spans '
        + (clipped.right - clipped.left) + 'x' + (clipped.bottom - clipped.top) + ' pixels; Helper reads a stencil of at most 4096 x 4096 pixels.' };
}
// task35: the group holding the stencil, so a corrected stencil can replace its texture.
const holder = layer.parent || null;
const stencilParent = holder ? { id: holder.id, name: holder.name,
    parentId: holder.parent ? holder.parent.id : null, parentName: holder.parent ? holder.parent.name : null } : null;
const result = await imaging.getPixels({ documentID: doc.id, layerID: layer.id, sourceBounds: clipped, componentSize: 8,
    colorSpace: 'RGB', colorProfile: 'sRGB IEC61966-2.1', applyAlpha: false });
if (!result || !result.imageData) return { ok: false, code: 'PIXELS_UNREADABLE', message: 'The stencil pixels could not be read.', document: facts };
let header = null;
try {
    const data = await result.imageData.getData({ chunky: true });
    header = { kind: 'markup', width: result.imageData.width, height: result.imageData.height,
        components: result.imageData.components, componentSize: data instanceof Uint16Array ? 16 : 8,
        sourceBounds: { left: +result.sourceBounds.left, top: +result.sourceBounds.top,
            right: +result.sourceBounds.right, bottom: +result.sourceBounds.bottom } };
    const text = JSON.stringify(header);
    const payload = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const bytes = new Uint8Array(12 + text.length + payload.length);
    for (let i = 0; i < 8; i++) bytes[i] = '${MAGIC}'.charCodeAt(i);
    bytes[8] = text.length & 255; bytes[9] = (text.length >>> 8) & 255; bytes[10] = (text.length >>> 16) & 255; bytes[11] = (text.length >>> 24) & 255;
    for (let i = 0; i < text.length; i++) bytes[12 + i] = text.charCodeAt(i);
    bytes.set(payload, 12 + text.length);
    const file = await folder.createFile(EXPECT.fileName, { overwrite: true });
    await file.write(bytes.buffer, { format: uxp.storage.formats.binary });
} finally {
    result.imageData.dispose();
}
return { ok: true, file: EXPECT.fileName, folder: folder.nativePath, header, document: facts, stencilParent };
`;
}

/**
 * Read and remove one file written by the script. The folder must be the plugin data folder the
 * script reported; the name must be the one Helper chose.
 *
 * @returns {{ header: object, samples: Uint8Array }}
 */
function takeReadFile(folder, fileName) {
    if (!fileName.startsWith(FILE_PREFIX) || path.basename(fileName) !== fileName) throw new Error('Unexpected read file name.');
    const file = path.join(folder, fileName);
    let bytes;
    try {
        bytes = fs.readFileSync(file);
    } finally {
        fs.rmSync(file, { force: true });
    }
    if (bytes.length < 12 || bytes.toString('latin1', 0, 8) !== MAGIC) throw new Error('The read file is not an areola read file.');
    const length = bytes.readUInt32LE(8);
    const header = JSON.parse(bytes.toString('latin1', 12, 12 + length));
    const start = 12 + length;
    const count = header.width * header.height * header.components;
    if (header.componentSize !== 8 || bytes.length !== start + count) {
        throw new Error(`The read file has ${bytes.length - start} sample bytes instead of ${count} 8-bit samples.`);
    }
    const body = bytes.subarray(start);
    return { header, samples: new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.length)) };
}

/** Clean up a read file even when a response cannot be accepted by the caller. */
function removeReadFile(folder, fileName) {
    if (fileName.startsWith(FILE_PREFIX) && path.basename(fileName) === fileName) fs.rmSync(path.join(folder, fileName), { force: true });
}

module.exports = { MAGIC, FILE_PREFIX, newReadFileName, buildReadScript, takeReadFile, removeReadFile };
