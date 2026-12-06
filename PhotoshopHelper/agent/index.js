'use strict';

/**
 * Assemble the Photoshop document-agent service used by the MCP server, the plugin's
 * FromPS / ToPS AI line, and the AI Assist window in Helper.
 *
 * An MCP client owns its own interaction with the person; Helper owns only the Photoshop
 * task, the knowledge base, the diagnostic journal, and the live status shown in the
 * plugin and in the AI Assist window.
 */

const path = require('node:path');

const { createTaskSession } = require('./task-session');
const { createKnowledgeBase } = require('./knowledge-base');
const { createJournal } = require('./journal');
const { createAgentTools } = require('./mcp-tools');
const { createSkinTextureJobsForHelper } = require('../skin-texture/availability');

// Why a task ended when the person pressed Abort task. The agent reads it in the refusal
// of its next call; the plugin's line (modules/agent-line.js) compares against this exact
// text to say "aborted by you", so change both together.
const ABORTED_BY_PERSON = 'the person pressed Abort task';

// How long the FromPS / ToPS AI line stays connected without any task before it closes
// itself. main.js may override this from an environment variable for development testing.
const DEFAULT_IDLE_WITHOUT_TASK_MS = 60 * 60 * 1000;

// What each channel-close reason code the plugin sends means, in words the agent reading
// a suspended task's refusal can act on. Codes not listed here (an older plugin build, or
// a plain connection drop) fall back to the event's own "reason" text.
const CHANNEL_CLOSE_REASON_TEXT = {
    'ai-line-off': 'the "FromPS / ToPS AI" line was turned off',
    'ai-line-idle-timeout': 'the "FromPS / ToPS AI" line closed itself after an hour without tasks',
    'plugin-panel-destroyed': 'the FromPS / ToPS plugin panel was closed',
    'plugin-runtime-destroyed': 'the Photoshop plugin was reloaded'
};

/**
 * Build the service.
 *
 * @param {object} options
 * @param {() => object|null} options.getBridge - Access to the plugin channel.
 * @param {object} options.paths - Knowledge-base and journal folders.
 * @param {() => boolean} options.isJournalEnabled - Read on every journal write.
 * @param {() => boolean} [options.isAgentSeen] - Whether an MCP agent has started a task on
 *   this machine before, as remembered across Helper runs. Without it every run starts as
 *   if no agent had ever connected.
 * @param {() => void} [options.onAgentSeen] - Called when the first task of this Helper run
 *   starts, so the caller can remember it.
 * @param {number} [options.idleWithoutTaskMs] - How long the plugin's AI line may stay
 *   connected without a task before it closes itself. Reported to the plugin so it can run
 *   its own countdown; Helper never closes the channel itself.
 * @param {Console} [options.logger] - Destination for diagnostics.
 * @param {object|false} [options.skinTexture] - Options for the skin texture job manager
 *   (skin-texture/job-manager.js), whose ps_skin_texture_ tools are published with the others.
 *   false leaves the tools out. inDevelopment: true keeps the tools published but makes every
 *   call answer that the feature is in development (skin-texture/availability.js).
 * @returns {object} The document-agent service.
 */
function createAgentService({
    getBridge,
    paths,
    isJournalEnabled,
    isAgentSeen = () => false,
    onAgentSeen = () => {},
    idleWithoutTaskMs = DEFAULT_IDLE_WITHOUT_TASK_MS,
    helperVersion,
    logger = console,
    trackUsage = () => {},
    skinTexture = {},
    skinTextureNotice = null
}) {
    const tasks = createTaskSession();
    // Bound to the task registry: a task that ends takes its unwritten textures with it.
    const skinTextureJobs = skinTexture === false
        ? null
        : createSkinTextureJobsForHelper({ tasks, getBridge, logger, ...skinTexture });
    const knowledgeBase = createKnowledgeBase({
        authorDir: paths.authorKnowledgeDir,
        userDir: paths.userKnowledgeDir,
        helperVersion,
        logger
    });
    const journal = createJournal({ dir: paths.journalDir, isEnabled: isJournalEnabled, logger });

    // The report remains visible after ps_finish_task closes the task, until the next task
    // starts. Displaying it has no side effects on task state or knowledge-base articles.
    let lastFinishedTask = null;

    // Whether a task has started during this Helper run. Together with isAgentSeen() it tells
    // the AI Assist window that its setup instructions have done their job.
    let agentSeenThisRun = false;

    // Steps of the running task in human words. This lives in memory on purpose: the MCP
    // client owns its own transcript, while the plugin only needs recent operational state.
    let progressLog = [];

    tasks.subscribe((type, payload) => {
        if (type === 'started') {
            // A new task owns the display from now on: the previous report and steps go.
            progressLog = [];
            lastFinishedTask = null;
            if (!agentSeenThisRun) {
                agentSeenThisRun = true;
                try {
                    onAgentSeen();
                } catch (error) {
                    logger.warn(`[agent] Could not record the first agent: ${error.message}`);
                }
            }
            return;
        }

        if (type === 'finished' || type === 'aborted' || type === 'expired') {
            lastFinishedTask = {
                id: payload.id,
                intent: payload.intent,
                state: payload.state,
                report: payload.report,
                startedAt: payload.startedAt,
                finishedAt: payload.finishedAt,
                abortReason: payload.abortReason || null,
                documentName: payload.documentName
            };

            // ps_finish_task closes its journal itself after the final plugin call. The
            // task registry closes only abnormal endings here.
            if (type !== 'finished') journal.endTask(payload, type);
        }
    });

    const progress = {
        /**
         * Keep the recent human-readable steps that the plugin line and the AI Assist
         * window display.
         *
         * @param {object} step - { taskId, tool, text }.
         */
        push(step) {
            progressLog.push({ ...step, at: Date.now() });
            if (progressLog.length > 200) progressLog.splice(0, progressLog.length - 200);
        }
    };

    const tools = createAgentTools({
        getBridge,
        tasks,
        knowledgeBase,
        journal,
        progress,
        trackUsage,
        skinTextureJobs,
        skinTextureNotice
    });

    /**
     * Return the current agent state for the plugin line, the AI Assist window, or API clients.
     *
     * @param {object} [options] - Optional state fields to include in the response.
     * @param {boolean} [options.includeKnowledgeBase=true] - Include the live knowledge-base
     *   article count and user directory. This defaults to true for the complete API contract;
     *   UI pollers may omit it because counting articles performs synchronous filesystem reads.
     * @returns {object} Current channel, task, progress, report, and optional knowledge-base state.
     */
    function getState(options = {}) {
        const bridge = getBridge();
        const task = tasks.getCurrent();
        const includeKnowledgeBase = options?.includeKnowledgeBase !== false;

        const state = {
            channel: {
                connected: Boolean(bridge) && bridge.getConnectedClients() > 0,
                clients: bridge ? bridge.getConnectedClients() : 0,
                lastDisconnect: bridge && typeof bridge.getLastDisconnect === 'function'
                    ? bridge.getLastDisconnect()
                    : null
            },
            task: task
                ? {
                    id: task.id,
                    intent: task.intent,
                    state: task.state,
                    startedAt: task.startedAt,
                    // Any tool call counts as activity. The line warns when the agent has
                    // been silent for a while, unless it waits for the person in a dialog.
                    lastActivityAt: task.lastActivityAt,
                    waitingForPerson: (task.waitingForPerson || 0) > 0,
                    documentId: task.documentId,
                    documentName: task.documentName,
                    suspendedAt: task.suspendedAt,
                    suspension: task.suspension
                }
                : null,
            progress: progressLog,
            lastFinishedTask,
            agentSeen: agentSeenThisRun || Boolean(isAgentSeen()),
            // The plugin's AI line reads this to run its own "an hour without tasks" clock
            // and to show the remaining minutes; see modules/agent-line.js.
            idleWithoutTaskMs,
        };

        // Keep the full state as the default for existing HTTP clients, but let the two
        // polling UIs skip this synchronous filesystem scan when they do not display it.
        if (includeKnowledgeBase) {
            state.knowledgeBase = {
                articles: knowledgeBase.listArticles().length,
                userDir: knowledgeBase.paths.userDir
            };
        }

        return state;
    }

    /**
     * Close the current Photoshop task. The MCP client is a separate process owned by the
     * person, so this cannot and must not try to stop that process.
     *
     * @returns {{stopped: boolean, message: string}} Outcome for the plugin UI.
     */
    function stop() {
        const abortedTask = tasks.abort(ABORTED_BY_PERSON);
        if (!abortedTask) {
            return { stopped: false, message: 'There is no active task.' };
        }

        // Let the plugin release its document binding even though the MCP client may still
        // be running. Any later call with the old task id is refused by the task registry.
        const bridge = getBridge();
        if (bridge && bridge.getConnectedClients() > 0) {
            bridge.sendCommand('agent_finish_task', { taskId: abortedTask.id });
        }

        return {
            stopped: true,
            message: 'The task was aborted. The MCP agent may still be running; its next call '
                + 'with the old task id will be refused.'
        };
    }

    /**
     * Apply a plugin WebSocket lifecycle event to the current task. Turning the AI line off
     * is not the same as cancelling work: it only removes the document channel. The task
     * remains resumable until its suspension timeout or an explicit Abort task action. A
     * reconnect from the same UXP runtime resumes it automatically below.
     *
     * @param {object} event - Structured event from the WebSocket bridge.
     * @returns {void}
     */
    function handlePluginConnectionChange(event) {
        if (!event || typeof event !== 'object') return;

        const task = tasks.getCurrent();
        if (!task) return;

        if (event.clients === 0) {
            const reason = CHANNEL_CLOSE_REASON_TEXT[event.reasonCode]
                || event.reason || 'the connection to the Photoshop plugin was lost';
            tasks.suspend({ ...event, reason });
            return;
        }

        if (task.state !== 'suspended') return;

        if (event.runtimeChanged) {
            // A recreated UXP runtime no longer has the document binding or cached command
            // results. Keep the task paused until ps_resume_task validates and rebinds it.
            tasks.suspend({
                ...task.suspension,
                reason: 'the Photoshop plugin runtime restarted',
                reasonCode: 'plugin-runtime-restarted',
                runtimeId: event.runtimeId,
                requiresRebind: true,
                at: event.at
            });
            return;
        }

        tasks.resume({ reason: 'the FromPS / ToPS AI line reconnected in the same plugin runtime' });
    }

    /**
     * Close a task whose document went away, so the next task can start.
     *
     * @param {string} reason - What to record.
     */
    function abortCurrentTask(reason) {
        const aborted = tasks.abort(reason);
        if (aborted) logger.info(`[agent] Task ${aborted.id} closed: ${reason}`);
    }

    /**
     * Release what the service holds while Helper quits: skin texture workers and files.
     *
     * @returns {Promise<void>}
     */
    function dispose() {
        if (typeof tools.dispose === 'function') tools.dispose();
        return skinTextureJobs ? skinTextureJobs.dispose() : Promise.resolve();
    }

    return {
        tools,
        tasks,
        knowledgeBase,
        journal,
        getState,
        stop,
        handlePluginConnectionChange,
        abortCurrentTask,
        dispose
    };
}

/**
 * Derive document-agent folders from Helper's config paths. Absolute paths keep packaged
 * and development runs independent of the process working directory.
 *
 * In a packaged build the author knowledge base is the downloaded copy stored in userData.
 * In development it falls back to the local knowledge-base/ folder in the project, so
 * npm start works without any download.
 *
 * @param {object} configPaths - Result of getConfigPaths().
 * @returns {object} Knowledge-base and journal folders.
 */
function resolveAgentPaths(configPaths) {
    // In packaged builds: use the downloaded copy from userData (may not exist yet if the
    // first download has not run; the agent will see "base not yet loaded").
    // In dev (downloadedKnowledgeBasePath === null): read local project knowledge-base/.
    const authorKnowledgeDir = configPaths.downloadedKnowledgeBasePath !== null
        ? configPaths.downloadedKnowledgeBasePath
        : path.resolve(configPaths.resourcesPath, 'knowledge-base');

    return {
        authorKnowledgeDir,
        userKnowledgeDir: path.resolve(configPaths.userDataPath, 'knowledge-base.user'),
        journalDir:       path.resolve(configPaths.userDataPath, 'agent-journal')
    };
}

module.exports = { createAgentService, resolveAgentPaths };
