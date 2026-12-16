'use strict';

/**
 * The tray menu item "Send Feedback": a submenu with the feedback form and GitHub Issues.
 * The two addresses live in feedback-link.js; this file only arranges the menu.
 */

const { openFeedbackForm, openGithubIssues } = require('./feedback-link');

/**
 * Build the tray menu item with its two choices.
 *
 * @param {object} [options]
 * @param {object} [options.logger] - Logger for failures; defaults to the console.
 * @param {(logger: object) => void} [options.openForm] - Opens the form; defaults to openFeedbackForm.
 * @param {(logger: object) => void} [options.openIssues] - Opens GitHub Issues; defaults to openGithubIssues.
 * @returns {object} A tray menu item with a submenu.
 */
function buildFeedbackMenuItem({
    logger = console,
    openForm = openFeedbackForm,
    openIssues = openGithubIssues
} = {}) {
    return {
        label: '🔀 Send Feedback',
        submenu: [
            {
                label: 'Feedback form (no GitHub account needed)...',
                click: () => openForm(logger)
            },
            {
                label: 'GitHub Issues (needs a GitHub account)...',
                click: () => openIssues(logger)
            }
        ]
    };
}

module.exports = { buildFeedbackMenuItem };
