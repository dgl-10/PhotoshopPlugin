'use strict';

/**
 * Decide whether this Helper run computes skin textures or uses a refusing stand-in.
 *
 * The ps_skin_texture_ tools are always published with the same descriptions and schemas.
 * What answers them is either the real job manager (job-manager.js) or a stand-in that
 * refuses every call:
 * - when `inDevelopment` is explicitly set to true (for tests or pre-release gating), the
 *   tools answer that the feature is still in development;
 * - when a pinned Wasm binary is missing or fails integrity verification, Helper still starts,
 *   writes the reason to its log, and the tools answer with it.
 *
 * The stand-in computes nothing, writes no files and never touches the document.
 */

const { createSkinTextureJobs, DEFAULT_OPTIONS } = require('./job-manager');
const { SkinRequestError } = require('./core-adapter');
const wasmLoader = require('./wasm-loader.js');

const IN_DEVELOPMENT_CODE = 'FEATURE_IN_DEVELOPMENT';
const IN_DEVELOPMENT_MESSAGE =
    'Skin texture is still in development and is not available in this version of PhotoshopHelper. '
    + 'Nothing was computed and the document was not changed. Tell the person that this feature '
    + 'will come in a later version. Do not call the ps_skin_texture_ tools again in this task, '
    + 'and do not substitute the texture by other means unless the person asks for that.';
const CORE_UNAVAILABLE_CODE = 'CORE_UNAVAILABLE';

/**
 * A job manager that refuses every call. It carries the real manager's options, so the
 * tool descriptions built from them stay exactly the same.
 *
 * @param {object} options
 * @param {string} options.code - Refusal code for the agent.
 * @param {string} options.message - Refusal text for the agent.
 * @param {object} [options.limits] - The same limits the real manager would get.
 * @returns {object} An object with the job manager's surface used by the tool layer.
 */
function createRefusingJobs({ code, message, limits = {} }) {
    const refuse = () => {
        throw new SkinRequestError(code, message);
    };
    return {
        options: { ...DEFAULT_OPTIONS, ...limits },
        start: async () => refuse(),
        status: () => refuse(),
        apply: async () => refuse(),
        cancel: async () => refuse(),
        // task35: the areola stencil tool is refused together with the others.
        areolaStencil: async () => refuse(),
        // task31: the body part guide is refused together with the others.
        bodyPartsGuide: () => refuse(),
        dispose: () => Promise.resolve()
    };
}

/**
 * Create the job manager for this Helper run.
 *
 * @param {object} options - Everything createSkinTextureJobs takes, plus:
 * @param {boolean} [options.inDevelopment] - Optional override (used by tests): when true,
 *   the tools refuse with "in development" without checking the Wasm binaries.
 * @param {Console} [options.logger] - Destination for diagnostics.
 * @returns {object} The real job manager, or a refusing stand-in.
 */
function createSkinTextureJobsForHelper({ inDevelopment = false, logger = console, ...options }) {
    if (inDevelopment) {
        logger.info('[skin-texture] Skin texture tools are gated as in development.');
        return createRefusingJobs({ code: IN_DEVELOPMENT_CODE, message: IN_DEVELOPMENT_MESSAGE, limits: options.limits });
    }

    const problem = wasmLoader.checkWasmCore();
    if (problem) {
        logger.error(`[skin-texture] ${problem} The skin texture tools refuse until it is fixed.`);
        return createRefusingJobs({ code: CORE_UNAVAILABLE_CODE, message: problem, limits: options.limits });
    }

    return createSkinTextureJobs({ logger, ...options });
}

module.exports = {
    IN_DEVELOPMENT_CODE,
    CORE_UNAVAILABLE_CODE,
    createSkinTextureJobsForHelper
};
