'use strict';

/**
 * The feedback form and the link Helper opens for it.
 *
 * The form is hosted by a third-party service. Helper never talks to it: the link is opened in
 * the person's browser, and only when the person clicks the tray item or the button in the
 * "what's new" window. The link carries two values and nothing else: the Helper version and
 * the operating system. They fill two hidden fields of the form, so the answer shows which
 * build it came from. Opening the form without them works too, the fields just stay empty.
 */

const FEEDBACK_FORM_URL = 'https://tally.so/r/laNBkv';
const GITHUB_ISSUES_URL = 'https://github.com/dgl-10/PhotoshopPlugin/issues/new/choose';
const X_PROFILE_URL = 'https://x.com/DGLpixels';

/**
 * Describe the operating system the way the form's `os` field expects it, for example
 * `win32-x64` or `darwin-arm64`.
 *
 * @param {string} platform - Node platform name.
 * @param {string} arch - Node CPU architecture name.
 * @returns {string} The label, or an empty string when the platform is unknown.
 */
function describeOs(platform, arch) {
    if (typeof platform !== 'string' || platform === '') return '';
    return typeof arch === 'string' && arch !== '' ? `${platform}-${arch}` : platform;
}

/**
 * Build the address of the feedback form with the hidden fields filled in.
 *
 * @param {object} [details]
 * @param {string} [details.version] - Helper version.
 * @param {string} [details.platform] - Node platform name.
 * @param {string} [details.arch] - Node CPU architecture name.
 * @returns {string} The form address, with `?version=...&os=...` for every value that is known.
 */
function buildFeedbackUrl({ version, platform, arch } = {}) {
    const url = new URL(FEEDBACK_FORM_URL);
    if (typeof version === 'string' && version !== '') {
        url.searchParams.set('version', version);
    }
    const os = describeOs(platform, arch);
    if (os !== '') {
        url.searchParams.set('os', os);
    }
    return url.toString();
}

/**
 * The feedback address for this running Helper.
 *
 * @returns {string}
 */
function getFeedbackUrl() {
    const { version } = require('../package.json');
    return buildFeedbackUrl({ version, platform: process.platform, arch: process.arch });
}

/**
 * Open an address in the person's default browser. A failure is logged, never thrown.
 *
 * @param {() => string} makeUrl - Builds the address; called inside the guard, so a failure is logged too.
 * @param {string} what - Short name of the target, used in the log line.
 * @param {object} logger - Anything with an `error` method.
 */
function openInBrowser(makeUrl, what, logger) {
    try {
        const { shell } = require('electron');
        Promise.resolve(shell.openExternal(makeUrl())).catch(error => {
            logger.error(`[feedback] Failed to open ${what}:`, error);
        });
    } catch (error) {
        logger.error(`[feedback] Failed to open ${what}:`, error);
    }
}

/**
 * Open the feedback form in the person's default browser.
 *
 * @param {object} [logger] - Anything with an `error` method; defaults to the console.
 */
function openFeedbackForm(logger = console) {
    openInBrowser(getFeedbackUrl, 'the feedback form', logger);
}

/**
 * Open GitHub's new-issue chooser in the person's default browser. Nothing is added to the address.
 *
 * @param {object} [logger] - Anything with an `error` method; defaults to the console.
 */
function openGithubIssues(logger = console) {
    openInBrowser(() => GITHUB_ISSUES_URL, 'GitHub Issues', logger);
}

/**
 * Open the project's X profile in the person's default browser. Nothing is added to the address.
 *
 * @param {object} [logger] - Anything with an `error` method; defaults to the console.
 */
function openXProfile(logger = console) {
    openInBrowser(() => X_PROFILE_URL, 'X profile', logger);
}

module.exports = {
    getFeedbackUrl,
    openFeedbackForm,
    openGithubIssues,
    openXProfile,
    // Exported for testing only: the pieces below are used inside this module.
    FEEDBACK_FORM_URL,
    GITHUB_ISSUES_URL,
    X_PROFILE_URL,
    describeOs,
    buildFeedbackUrl
};
