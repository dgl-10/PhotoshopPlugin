'use strict';

/**
 * Pure triggering rules and unread-feed controller for the "What's New" window.
 *
 * Nothing here imports Electron or touches the network directly, so every startup,
 * fresh-install, update-flag, unread-sync, activity-tick, and collision-deferral rule
 * can be unit-tested in plain Node.
 */

/**
 * Read the numeric part of a version such as `1.4.0` or `1.4.0-beta.1`.
 *
 * @param {unknown} value
 * @returns {number[]|null} `[major, minor, patch]`, or null when the value is not a version.
 */
function parseVersion(value) {
    if (typeof value !== 'string') return null;
    const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * Compare two versions by their numeric major.minor.patch parts.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} Negative when a < b, positive when a > b, 0 when equal or invalid.
 */
function compareVersions(a, b) {
    const left = parseVersion(a);
    const right = parseVersion(b);
    if (!left || !right) return 0;
    for (let i = 0; i < 3; i++) {
        if (left[i] !== right[i]) return left[i] - right[i];
    }
    return 0;
}

/**
 * Extract unique post IDs regardless of whether the posts can open the window.
 *
 * @param {unknown} posts
 * @returns {string[]}
 */
function extractPostIds(posts) {
    if (!Array.isArray(posts)) return [];
    const ids = [];
    for (const post of posts) {
        if (post && post.id) {
            ids.push(post.id);
        }
    }
    return [...new Set(ids)];
}

/**
 * Decide what to do at startup.
 *
 * @param {object} input
 * @param {string} input.currentVersion - Running Helper version.
 * @param {string|null} input.lastSeenVersion - Previously recorded Helper version, or null.
 * @param {boolean} input.setupComplete - Whether the first-run wizard has been completed.
 * @param {boolean} [input.showWhatsNewOnUpdate] - From `package.json["show-whats-new-on-update"]`.
 * @param {boolean} input.hasContent - Whether there is feed content to display.
 * @param {boolean} [input.preview] - Developer preview mode (`__whatsNewDevCheck === 1`).
 * @param {boolean} [input.dontOpenAutomatically] - Whether auto-open is disabled by the user.
 * @returns {{show: boolean, recordVersion: string|null, markAllKnownSeen: boolean}}
 */
function decideWhatsNew({
    currentVersion,
    lastSeenVersion,
    setupComplete,
    showWhatsNewOnUpdate = true,
    hasContent,
    preview = false,
    dontOpenAutomatically = false
}) {
    const nothing = { show: false, recordVersion: null, markAllKnownSeen: false };

    if (preview) {
        return {
            show: Boolean(hasContent) && !dontOpenAutomatically,
            recordVersion: null,
            markAllKnownSeen: false
        };
    }

    if (!parseVersion(currentVersion)) return nothing;

    // Fresh install: never auto-open; silently record current version and all known post IDs.
    if (!setupComplete) {
        return { show: false, recordVersion: currentVersion, markAllKnownSeen: true };
    }

    // Same version or downgrade: nothing to show and nothing to overwrite.
    if (parseVersion(lastSeenVersion) && compareVersions(lastSeenVersion, currentVersion) >= 0) {
        return nothing;
    }

    // App update: controlled strictly by package.json["show-whats-new-on-update"] === true
    // and the user's checkbox, regardless of whether any post matches the exact version.
    const shouldShow = showWhatsNewOnUpdate === true && Boolean(hasContent) && !dontOpenAutomatically;
    return {
        show: shouldShow,
        recordVersion: currentVersion,
        markAllKnownSeen: false
    };
}

/**
 * Run the startup What's New check. Never throws.
 *
 * @param {object} deps
 * @returns {Promise<{shown: boolean, recordedVersion: string|null, recordedPostIds: string[]}>}
 */
async function runWhatsNewCheck({
    version,
    packaged,
    preview = false,
    showWhatsNewOnUpdate = true,
    isSetupComplete,
    readSeenVersion,
    writeSeenVersion,
    getKnownPostIds = async () => [],
    getAvailablePosts = async () => [],
    markPostsSeen = async () => {},
    readDontOpenAutomatically = async () => false,
    setSilentInitialSyncPending = async () => {},
    loadInitialContent,
    openWindow,
    logger = console
}) {
    const result = { shown: false, recordedVersion: null, recordedPostIds: [] };

    try {
        if (!packaged && !preview) return result;

        const setupComplete = preview ? true : Boolean(await isSetupComplete());
        const lastSeenVersion = preview ? null : await readSeenVersion();
        const dontOpenAutomatically = Boolean(await readDontOpenAutomatically());

        let decision = decideWhatsNew({
            currentVersion: version,
            lastSeenVersion,
            setupComplete,
            showWhatsNewOnUpdate,
            hasContent: true,
            preview,
            dontOpenAutomatically
        });

        if (decision.markAllKnownSeen) {
            try {
                await writeSeenVersion(decision.recordVersion);
                result.recordedVersion = decision.recordVersion;
            } catch (error) {
                logger.warn(`[whats-new] Could not remember the seen version: ${error.message}`);
            }

            let knownIds = [];
            try {
                const rawKnownIds = await getKnownPostIds();
                knownIds = Array.isArray(rawKnownIds) ? rawKnownIds.filter(Boolean) : [];
                if (knownIds.length > 0) {
                    await markPostsSeen(knownIds);
                    result.recordedPostIds = [...knownIds];
                }
            } catch (error) {
                logger.warn(`[whats-new] Could not remember initial post IDs: ${error.message}`);
            }

            try {
                await setSilentInitialSyncPending(knownIds.length === 0);
            } catch (error) {
                logger.warn(`[whats-new] Could not remember silent initial sync state: ${error.message}`);
            }
            return result;
        }

        let content = null;
        if (decision.show) {
            try {
                content = await loadInitialContent({
                    version,
                    preview,
                    manual: false,
                    requireFreshSync: !preview
                });
            } catch (error) {
                logger.warn(`[whats-new] Could not build the window content: ${error.message}`);
            }

            const hasPosts = Boolean(content && Array.isArray(content.posts) && content.posts.length > 0);
            if (!hasPosts) {
                decision = { ...decision, show: false };
            }
        }

        if (decision.show) {
            openWindow(content, { preview });
            result.shown = true;

            if (!preview) {
                const shownIds = extractPostIds(content.posts);
                let idsToMark = shownIds;
                if (!content.offline) {
                    let availableIds = [];
                    try {
                        availableIds = extractPostIds(await getAvailablePosts());
                    } catch (error) {
                        logger.warn(`[whats-new] Could not read available posts on startup open: ${error.message}`);
                    }
                    idsToMark = [...new Set([...shownIds, ...availableIds])];
                }
                if (idsToMark.length > 0) {
                    try {
                        await markPostsSeen(idsToMark);
                        result.recordedPostIds = idsToMark;
                    } catch (error) {
                        logger.warn(`[whats-new] Could not remember displayed post IDs: ${error.message}`);
                    }
                }
            }
        }

        if (decision.recordVersion) {
            try {
                await writeSeenVersion(decision.recordVersion);
                result.recordedVersion = decision.recordVersion;
            } catch (error) {
                logger.warn(`[whats-new] Could not remember the seen version: ${error.message}`);
            }
        }
    } catch (error) {
        logger.error('[whats-new] Startup check failed:', error);
    }

    return result;
}

/**
 * Create a stateful controller coordinating background-sync unread state, tray label,
 * activity-tick triggering, collision deferral with the Support/Donation window,
 * and manual tray opening.
 *
 * @param {object} deps
 * @returns {object}
 */
function createWhatsNewController({
    packaged,
    preview = false,
    isSetupComplete,
    readSeenPostIds,
    markPostsSeen,
    readDontOpenAutomatically = async () => false,
    isSilentInitialSyncPending = async () => false,
    setSilentInitialSyncPending = async () => {},
    getAvailablePosts,
    loadInitialContent,
    openWindow,
    isWindowOpen = () => false,
    isSupportWindowOpen = () => false,
    onUnreadChange = () => {},
    logger = console
}) {
    let hasUnread = false;
    let activityInFlight = null;

    function setUnread(next) {
        const value = Boolean(next);
        if (hasUnread === value) return;
        hasUnread = value;
        try {
            onUnreadChange(hasUnread);
        } catch (error) {
            logger.warn(`[whats-new] Tray update callback failed: ${error.message}`);
        }
    }

    /**
     * Find unread posts on disk. Keep their metadata so the activity hook can
     * decide whether any unread post should open the window.
     */
    async function findUnseenPosts() {
        const [seenIds, availablePosts] = await Promise.all([
            readSeenPostIds(),
            getAvailablePosts()
        ]);
        const seenSet = new Set(Array.isArray(seenIds) ? seenIds : []);
        return (Array.isArray(availablePosts) ? availablePosts : [])
            .filter(post => post && post.id && !seenSet.has(post.id));
    }

    /**
     * Collect displayed and cached post IDs so a successful window open clears
     * the tray badge for the posts currently available.
     *
     * @param {{posts?: Array<{id?: string}>}|null} content
     * @returns {Promise<string[]>}
     */
    async function collectAcknowledgePostIds(content) {
        const shownIds = extractPostIds(content && content.posts);
        let availableIds = [];
        try {
            availableIds = extractPostIds(await getAvailablePosts());
        } catch (error) {
            logger.warn(`[whats-new] Could not read available posts to settle notifications: ${error.message}`);
        }
        return [...new Set([...shownIds, ...availableIds])];
    }

    async function settleOpenedContent(content, errorVerb) {
        const shownPosts = Array.isArray(content && content.posts) ? content.posts : [];
        if (shownPosts.length === 0) {
            return [];
        }

        const isPartialOffline = Boolean(content && content.offline);
        let markedPostIds = [];
        if (!preview) {
            markedPostIds = isPartialOffline
                ? extractPostIds(shownPosts)
                : await collectAcknowledgePostIds(content);
            if (markedPostIds.length > 0) {
                try {
                    await markPostsSeen(markedPostIds);
                } catch (error) {
                    logger.warn(`[whats-new] Could not ${errorVerb}: ${error.message}`);
                }
            }
        }

        if (isPartialOffline && !preview) {
            try {
                const remaining = await findUnseenPosts();
                setUnread(remaining.length > 0);
            } catch (error) {
                logger.warn(`[whats-new] Could not refresh unread status: ${error.message}`);
            }
        } else {
            setUnread(false);
        }

        return markedPostIds;
    }

    /**
     * Inspect local/cached posts after background sync finishes.
     * Never opens a window while idle; only updates the in-memory unread flag & tray label.
     *
     * @param {{status?: string}|null} [syncResult=null]
     * @returns {Promise<{hasUnread: boolean, unseenPostIds: string[]}>}
     */
    async function onBackgroundSyncComplete(syncResult = null) {
        if (!packaged) {
            setUnread(false);
            return { hasUnread: false, unseenPostIds: [] };
        }

        try {
            const syncSucceeded = Boolean(
                syncResult && (syncResult.status === 'updated' || syncResult.status === 'unchanged')
            );
            const setupComplete = Boolean(await isSetupComplete());
            if (!setupComplete) {
                // While first-run setup is incomplete, silently mark known posts seen so
                // existing posts never pop up right after setup completes.
                const allIds = extractPostIds(await getAvailablePosts());
                if (allIds.length > 0) {
                    await markPostsSeen(allIds);
                }
                if (syncSucceeded || allIds.length > 0) {
                    await setSilentInitialSyncPending(false);
                }
                setUnread(false);
                return { hasUnread: false, unseenPostIds: [] };
            }

            const silentPending = Boolean(await isSilentInitialSyncPending());
            if (silentPending) {
                const allIds = extractPostIds(await getAvailablePosts());
                if (syncSucceeded || allIds.length > 0) {
                    if (allIds.length > 0) {
                        await markPostsSeen(allIds);
                    }
                    await setSilentInitialSyncPending(false);
                }
                setUnread(false);
                return { hasUnread: false, unseenPostIds: [] };
            }

            const unseenPostIds = extractPostIds(await findUnseenPosts());
            setUnread(unseenPostIds.length > 0);
            return { hasUnread, unseenPostIds };
        } catch (error) {
            logger.warn(`[whats-new] Unread post evaluation failed: ${error.message}`);
            return { hasUnread, unseenPostIds: [] };
        }
    }

    async function runActivityTick() {
        if (!packaged || !hasUnread) {
            return { opened: false, reason: 'no-unread' };
        }

        if (isWindowOpen()) {
            return { opened: false, reason: 'window-already-open' };
        }

        try {
            const setupComplete = Boolean(await isSetupComplete());
            if (!setupComplete) {
                return { opened: false, reason: 'setup-incomplete' };
            }

            const dontOpen = Boolean(await readDontOpenAutomatically());
            if (dontOpen) {
                return { opened: false, reason: 'dont-open-automatically' };
            }

            if (isSupportWindowOpen()) {
                return { opened: false, reason: 'deferred-support-window' };
            }

            const unseenPosts = await findUnseenPosts();
            if (unseenPosts.length === 0) {
                setUnread(false);
                return { opened: false, reason: 'already-seen' };
            }

            // Posts with notifications disabled keep the tray badge until the feed is opened.
            if (!unseenPosts.some(post => post.notify !== false)) {
                return { opened: false, reason: 'no-auto-open-posts' };
            }

            const content = await loadInitialContent({ preview, manual: false });
            if (!content || !Array.isArray(content.posts) || content.posts.length === 0) {
                return { opened: false, reason: 'no-content' };
            }

            openWindow(content, { preview });
            const markedPostIds = await settleOpenedContent(content, 'remember acknowledged post IDs');

            return { opened: true, markedPostIds };
        } catch (error) {
            logger.warn(`[whats-new] Activity tick check failed: ${error.message}`);
            return { opened: false, reason: 'error' };
        }
    }

    /**
     * Hook invoked alongside `trackUsage()` calls on user activity ticks.
     * Concurrent calls coalesce so only one window check runs at a time.
     *
     * @returns {Promise<{opened: boolean, reason?: string, markedPostIds?: string[]}>}
     */
    function onUserActivity() {
        if (activityInFlight) return activityInFlight;
        activityInFlight = runActivityTick().finally(() => {
            activityInFlight = null;
        });
        return activityInFlight;
    }

    /**
     * Open the What's New window from the tray menu. Always works, clears the unread
     * indicator, and marks displayed posts as seen.
     *
     * @returns {Promise<{opened: boolean, markedPostIds: string[]}>}
     */
    async function openFromTray() {
        const content = await loadInitialContent({ preview, manual: true });
        openWindow(content, { preview });

        const markedPostIds = await settleOpenedContent(content, 'record seen posts on tray open');
        return { opened: true, markedPostIds };
    }

    /**
     * Mark newly lazy-loaded posts as seen when scrolled into view (outside preview mode).
     *
     * @param {string[]} postIds
     * @returns {Promise<void>}
     */
    async function markVisiblePostsSeen(postIds) {
        if (preview || !Array.isArray(postIds) || postIds.length === 0) return;
        try {
            await markPostsSeen(postIds);
            if (hasUnread) {
                const remaining = await findUnseenPosts();
                if (remaining.length === 0) setUnread(false);
            }
        } catch (error) {
            logger.warn(`[whats-new] Could not mark lazy-loaded posts seen: ${error.message}`);
        }
    }

    return {
        hasUnread: () => hasUnread,
        getTrayLabel: () => (hasUnread ? "🆕 What's New..." : "What's New..."),
        onBackgroundSyncComplete,
        onUserActivity,
        openFromTray,
        markVisiblePostsSeen
    };
}

/**
 * Wrap usage tracking and the What's New activity hook so unread notifications still
 * trigger on user activity ticks even when usage counting (`usageTrackingEnabled`) is
 * disabled or errors out, while waiting for usage tracking to settle so support-window
 * collision detection is race-free.
 *
 * @param {object} options
 * @param {(ticks?: number) => Promise<unknown>|unknown} options.trackUsage
 * @param {() => Promise<unknown>|unknown} options.onUserActivity
 * @returns {(ticks?: number) => Promise<void>}
 */
function createActivityTickDispatcher({ trackUsage, onUserActivity }) {
    return (ticks = 1) => Promise.resolve()
        .then(() => trackUsage(ticks))
        .catch(() => {})
        .finally(() => Promise.resolve(onUserActivity()).catch(() => {}));
}

module.exports = {
    parseVersion,
    compareVersions,
    runWhatsNewCheck,
    createWhatsNewController,
    createActivityTickDispatcher,
    // Exported for testing only: runWhatsNewCheck calls it internally.
    decideWhatsNew
};
