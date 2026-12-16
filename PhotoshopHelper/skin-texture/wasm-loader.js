'use strict';

/**
 * Compatibility entry point for the skin texture subsystem's Wasm host.
 * The implementation loads separately pinned import-free variants; no formula
 * mathematics or obsolete single-core binary is bundled in this file.
 *
 * The .wasm modules are not covered by this file's license: they may be used only inside
 * PhotoshopHelper and must not be loaded by other software. See LICENSE-SKIN-TEXTURE.txt.
 */
module.exports = require('./variant-runtime');