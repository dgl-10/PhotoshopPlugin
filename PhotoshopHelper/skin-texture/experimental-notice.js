'use strict';

/**
 * Per-user, per-task reminder tracking for the experimental skin and areola micro-texture feature.
 *
 * Instead of lecturing the person before every run or marking layer names inside PSD files, Helper
 * tracks how many distinct Photoshop tasks have successfully applied a texture and whether both
 * skin and areola textures have been covered at least once. While below the minimum task count or
 * until both texture kinds have been covered, the apply response carries a concise reminder for the
 * agent to include in its reply; once satisfied, responses stay silent while the tool description
 * retains passive background facts for context and follow-up questions.
 */

const { getFeedbackUrl } = require('../feedback/feedback-link');

const EXPERIMENTAL_NOTICE_MIN_TASKS = 3;

const EXPERIMENTAL_BACKGROUND_NOTE =
    ' Local computation & background status (experimental feature — do not warn or ask permission before running; Helper includes a notice in the apply and task-finish responses when it is useful to mention it):'
    + ' textures are computed 100% locally on this computer using pure procedural math inside sandboxed, zero-import WebAssembly modules — no AI image models, no cloud service, and no image pixels leave the machine for texture calculation.'
    + ' The formulas are still evolving and results vary from image to image; testing so far has been mostly on images of young light-skinned women'
    + ' (images featuring other skin tones, age groups, or men have not been tested yet, so results there may be weaker).';

function noticeSubject({ hasSkin = true, hasAreolas = true } = {}) {
    if (hasSkin && hasAreolas) return 'procedural skin and areola micro-texture';
    if (hasAreolas) return 'procedural areola micro-texture';
    return 'procedural skin micro-texture';
}

function buildExperimentalNoticeText(kinds = { hasSkin: true, hasAreolas: true }) {
    const { hasSkin = true, hasAreolas = true } = kinds || {};
    const subject = noticeSubject({ hasSkin, hasAreolas });
    // Only mention both texture kinds when both are included in this notice.
    const stopHint = hasSkin && hasAreolas
        ? 'Helper stops sending this reminder automatically after a few tasks once both skin and areola textures have been covered.'
        : 'Helper stops sending this reminder automatically after a few tasks.';
    return (
        'IMPORTANT — include a clearly visible standalone note at the end of your reply '
        + '(its own short paragraph or callout, not buried inside another paragraph) so the person actually sees it: '
        + `explain that ${subject} is an experimental feature whose formulas are still evolving `
        + 'and results vary from image to image, and that testing so far has been mostly on images of young light-skinned women '
        + '(images featuring other skin tones, age groups, or men have not been tested yet, so results there may be weaker). '
        + stopHint
        // A fact for the person, not an instruction: where feedback on this feature can be sent.
        + ` Feedback on this feature can be sent without a GitHub account: ${getFeedbackUrl()}`
    );
}

const EXPERIMENTAL_NOTICE_TEXT = buildExperimentalNoticeText({ hasSkin: true, hasAreolas: true });

/**
 * Normalize persisted counter state safely.
 *
 * @param {object|null|undefined} raw
 * @returns {{ tasks: number, skinShown: boolean, areolasShown: boolean }}
 */
function normalizeNoticeState(raw) {
    const tasks = Number.isInteger(raw && raw.tasks) && raw.tasks >= 0 ? raw.tasks : 0;
    return {
        tasks,
        skinShown: Boolean(raw && raw.skinShown),
        areolasShown: Boolean(raw && raw.areolasShown)
    };
}

/**
 * Inspect a skin texture job's layout to see whether it wrote general skin, areolas, or both.
 *
 * @param {object|null|undefined} job
 * @returns {{ hasSkin: boolean, hasAreolas: boolean }}
 */
function jobTextureKinds(job) {
    const layout = job && job.request && job.request.layout;
    if (!layout) return { hasSkin: true, hasAreolas: false };
    return {
        hasSkin: Boolean(layout.skin),
        hasAreolas: Boolean(layout.areolas)
    };
}

/**
 * Create a per-task tracker backed by persistent user settings (or isolated in-memory state in tests).
 *
 * @param {object} [options]
 * @param {() => Promise<object>|object} [options.loadState]
 * @param {(state: object) => Promise<void>|void} [options.saveState]
 * @param {number} [options.minTasks]
 * @param {object} [options.tasks] - Task registry (cleans up per-task records when tasks end).
 * @param {Console} [options.logger]
 * @returns {object} { onApplied, hasHandledJob, getFinishNotice, dispose }
 */
function createExperimentalNoticeTracker({
    loadState = null,
    saveState = null,
    minTasks = EXPERIMENTAL_NOTICE_MIN_TASKS,
    tasks = null,
    logger = console
} = {}) {
    let memoryState = { tasks: 0, skinShown: false, areolasShown: false };
    const readState = typeof loadState === 'function' ? loadState : () => memoryState;
    const writeState = typeof saveState === 'function' ? saveState : next => { memoryState = next; };

    const taskStates = new Map();
    const unsubscribe = tasks && typeof tasks.subscribe === 'function'
        ? tasks.subscribe((type, payload) => {
            if (payload && (type === 'finished' || type === 'aborted' || type === 'expired')) {
                taskStates.delete(payload.id);
            }
        })
        : () => {};

    let queue = Promise.resolve();

    function hasHandledJob(taskId, jobId) {
        const record = taskId && jobId ? taskStates.get(taskId) : null;
        return Boolean(record && record.jobs.has(jobId));
    }

    function getFinishNotice(taskId) {
        const record = taskId ? taskStates.get(taskId) : null;
        return record && record.emitted
            ? buildExperimentalNoticeText({ hasSkin: record.hasSkin, hasAreolas: record.hasAreolas })
            : null;
    }

    function onApplied(taskId, { hasSkin = false, hasAreolas = false } = {}, jobId = null) {
        if (!taskId || (!hasSkin && !hasAreolas)) return Promise.resolve(null);
        const run = async () => {
            let record = taskStates.get(taskId);
            if (!record) {
                record = { emitted: false, hasSkin: false, hasAreolas: false, jobs: new Set() };
                taskStates.set(taskId, record);
            }
            if (jobId) {
                if (record.jobs.has(jobId)) return null;
                record.jobs.add(jobId);
            }
            record.hasSkin = record.hasSkin || hasSkin;
            record.hasAreolas = record.hasAreolas || hasAreolas;

            let state;
            try {
                state = normalizeNoticeState(await readState());
            } catch (error) {
                if (logger && typeof logger.warn === 'function') {
                    logger.warn(`[skin-texture] Could not read experimental notice counter: ${error.message}`);
                }
                return null;
            }

            const coversNewSkin = hasSkin && !state.skinShown;
            const coversNewAreolas = hasAreolas && !state.areolasShown;

            if (record.emitted) {
                if (coversNewSkin || coversNewAreolas) {
                    const next = {
                        tasks: state.tasks,
                        skinShown: state.skinShown || hasSkin,
                        areolasShown: state.areolasShown || hasAreolas
                    };
                    try {
                        await writeState(next);
                    } catch (error) {
                        if (logger && typeof logger.warn === 'function') {
                            logger.warn(`[skin-texture] Could not update experimental notice flags: ${error.message}`);
                        }
                    }
                }
                return null;
            }

            const shouldShow = state.tasks < minTasks || coversNewSkin || coversNewAreolas;
            if (!shouldShow) return null;

            record.emitted = true;
            const next = {
                tasks: state.tasks + 1,
                skinShown: state.skinShown || hasSkin,
                areolasShown: state.areolasShown || hasAreolas
            };
            try {
                await writeState(next);
            } catch (error) {
                if (logger && typeof logger.warn === 'function') {
                    logger.warn(`[skin-texture] Could not save experimental notice counter: ${error.message}`);
                }
            }
            return buildExperimentalNoticeText({ hasSkin: record.hasSkin, hasAreolas: record.hasAreolas });
        };

        const result = queue.then(run);
        queue = result.catch(() => {});
        return result;
    }

    function dispose() {
        unsubscribe();
        taskStates.clear();
    }

    return { onApplied, hasHandledJob, getFinishNotice, dispose };
}

module.exports = {
    EXPERIMENTAL_NOTICE_MIN_TASKS,
    EXPERIMENTAL_BACKGROUND_NOTE,
    EXPERIMENTAL_NOTICE_TEXT,
    buildExperimentalNoticeText,
    normalizeNoticeState,
    jobTextureKinds,
    createExperimentalNoticeTracker
};
