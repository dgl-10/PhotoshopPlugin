'use strict';

/**
 * Resolve packaged asset and worker paths out of Electron's virtual app.asar archive.
 * Node worker_threads and native filesystem readers need real paths under app.asar.unpacked
 * when Electron packages the application with asarUnpack.
 */
const fs = require('node:fs');
const path = require('node:path');

const ASAR_SEGMENT = `${path.sep}app.asar${path.sep}`;
const UNPACKED_SEGMENT = `${path.sep}app.asar.unpacked${path.sep}`;

/**
 * Return the unpacked disk path for a file inside app.asar when that unpacked copy exists.
 * Development runs (not inside app.asar) return the input path untouched without disk I/O.
 *
 * @param {string} filePath - Absolute path resolved from __dirname.
 * @returns {string} Path suitable for Node Worker threads and binary reads.
 */
function resolveUnpackedPath(filePath) {
    if (typeof filePath !== 'string' || !filePath.includes(ASAR_SEGMENT)) {
        return filePath;
    }
    const candidate = filePath.replace(ASAR_SEGMENT, UNPACKED_SEGMENT);
    return fs.existsSync(candidate) ? candidate : filePath;
}

module.exports = { resolveUnpackedPath };
