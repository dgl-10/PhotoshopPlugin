'use strict';

/**
 * The "What's New" window: a hybrid changelog + mini-blog feed backed by the
 * repository (`PhotoshopHelper/news/`), with lazy loading, carousel + lightbox,
 * strict CSP, and a locked `whats-new-media://` protocol for local post images.
 *
 * To preview the window without reinstalling, set `__whatsNewDevCheck` to `1` below
 * and start Helper from sources (`npm start`). Keep it at `0` in release builds.
 */

const { app, BrowserWindow, ipcMain, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const log = require('electron-log');

const packageJson = require('../package.json');
const userSettings = require('../user-settings');
const { getConfigPaths } = require('../setup/config-paths');
const { isLicenseActivationWindowOpen } = require('../setup/license-activation');
const { validateExternalHttpsUrl } = require('./html-sanitizer');
const { resolveWhatsNewMediaPath } = require('./whats-new-content');
const {
    loadNewsPage,
    getMergedCatalogEntries,
    readAvailableLocalPosts,
    getDefaultBundledNewsDir
} = require('./news-updater');
const { runWhatsNewCheck, createWhatsNewController } = require('./whats-new-logic');
const { openFeedbackForm, openGithubIssues, openXProfile } = require('./feedback-link');

// Developer switch, the same pattern as __isDevCheck in setup/first-run.js.
// 0 = production: shown on update/new-post triggers unless auto-open is disabled.
// 1 = preview: shown at every start unless the checkbox is ticked; seen state is not recorded.
const __whatsNewDevCheck = 0;
const previewMode = __whatsNewDevCheck === 1;

const INITIAL_PAGE_LIMIT = 3;
const MAX_PAGE_LIMIT = 10;

let whatsNewWindow = null;
let currentInitContent = null;
let protocolSchemeRegistered = false;
let protocolHandlerRegistered = false;
let trayUpdater = () => {};
let newsSyncTrigger = null;

/**
 * Register `whats-new-media` as a standard/secure custom scheme.
 * Must be called synchronously before `app.whenReady()`.
 */
function registerWhatsNewMediaScheme() {
    if (protocolSchemeRegistered) return;
    if (protocol && typeof protocol.registerSchemesAsPrivileged === 'function') {
        protocol.registerSchemesAsPrivileged([
            {
                scheme: 'whats-new-media',
                privileges: {
                    standard: true,
                    secure: true,
                    supportFetchAPI: false
                }
            }
        ]);
        protocolSchemeRegistered = true;
    }
}

/**
 * Register the read-only `whats-new-media://` protocol handler locked to the active
 * downloaded and bundled news directories. Call once after `app.whenReady()`.
 */
function registerWhatsNewMediaHandler() {
    if (protocolHandlerRegistered) return;
    if (!protocol || typeof protocol.handle !== 'function') return;
    protocolHandlerRegistered = true;

    protocol.handle('whats-new-media', async request => {
        const paths = getConfigPaths();
        const resolved = resolveWhatsNewMediaPath(request.url, {
            downloadedNewsDir: paths.downloadedNewsPath,
            bundledNewsDir: getDefaultBundledNewsDir()
        });
        if (!resolved) {
            return new Response('Not Found', { status: 404 });
        }

        try {
            const bytes = await fs.promises.readFile(resolved.filePath);
            return new Response(bytes, {
                status: 200,
                headers: {
                    'Content-Type': resolved.mimeType,
                    'Cache-Control': 'no-store'
                }
            });
        } catch {
            return new Response('Not Found', { status: 404 });
        }
    });
}

async function runCoalescedSync(contextLabel) {
    try {
        const syncResult = await newsSyncTrigger();
        return Boolean(syncResult && syncResult.status !== 'error');
    } catch (error) {
        log.warn(`[whats-new] ${contextLabel}: ${error.message}`);
        return false;
    }
}

async function buildInitialFeedContent({ manual = false, requireFreshSync = false } = {}) {
    const packaged = Boolean(app && app.isPackaged);
    const hasSyncTrigger = packaged && typeof newsSyncTrigger === 'function';
    if (requireFreshSync && hasSyncTrigger) {
        const syncResult = await newsSyncTrigger().catch(error => {
            log.warn(`[whats-new] Startup news sync failed before update window open: ${error.message}`);
            return null;
        });
        if (!syncResult || syncResult.status === 'error') {
            return null;
        }
    }

    let syncFailed = false;
    let page = await loadNewsPage({ offset: 0, limit: INITIAL_PAGE_LIMIT, logger: log });
    if (!requireFreshSync && page.posts.length === 0 && hasSyncTrigger) {
        syncFailed = !(await runCoalescedSync('On-demand news sync failed'));
        page = await loadNewsPage({ offset: 0, limit: INITIAL_PAGE_LIMIT, logger: log });
    }
    if (!manual && page.posts.length === 0) {
        return null;
    }
    const emptySyncOffline = Boolean(manual && page.posts.length === 0 && syncFailed);
    return {
        posts: page.posts,
        nextOffset: page.nextOffset,
        hasMore: Boolean(page.hasMore || emptySyncOffline),
        offline: Boolean(page.offline || emptySyncOffline)
    };
}

function sendInitToWindow(win, content, preview) {
    if (!win || win.isDestroyed()) return;
    userSettings.isWhatsNewAutoOpenDisabled()
        .catch(error => {
            log.warn(`[whats-new] Could not read the checkbox, showing it unticked: ${error.message}`);
            return false;
        })
        .then(dontOpenAutomatically => {
            if (win.isDestroyed()) return;
            win.webContents.send('whats-new-init', {
                ...content,
                preview: Boolean(preview),
                dontOpenAutomatically
            });
        });
}

function openWhatsNewWindow(content, { preview = false } = {}) {
    currentInitContent = content;

    if (whatsNewWindow && !whatsNewWindow.isDestroyed()) {
        if (whatsNewWindow.isMinimized()) whatsNewWindow.restore();
        whatsNewWindow.show();
        whatsNewWindow.focus();
        sendInitToWindow(whatsNewWindow, content, preview);
        return;
    }

    const win = new BrowserWindow({
        // Match the outer window size in the Windows layout reference.
        width: 987,
        height: 835,
        minWidth: 440,
        minHeight: 400,
        resizable: true,
        minimizable: true,
        maximizable: true,
        title: 'PhotoshopHelper — What’s New',
        center: true,
        show: false,
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'whats-new-preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });
    whatsNewWindow = win;

    // Never allow navigation or child browser windows inside the renderer.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());

    win.once('ready-to-show', () => {
        if (!win.isDestroyed()) win.show();
    });
    win.on('closed', () => {
        if (whatsNewWindow === win) {
            whatsNewWindow = null;
            currentInitContent = null;
        }
    });

    win.loadFile(path.join(__dirname, 'whats-new.html')).catch(error => {
        if (win.isDestroyed()) return;
        log.error(`[whats-new] Could not load the window: ${error.message}`);
        win.destroy();
    });

    win.webContents.on('did-finish-load', () => {
        if (win.isDestroyed()) return;
        sendInitToWindow(win, currentInitContent || content, preview);
    });
}

function isWhatsNewSender(event) {
    return Boolean(whatsNewWindow && !whatsNewWindow.isDestroyed() && event.sender === whatsNewWindow.webContents);
}

const controller = createWhatsNewController({
    packaged: Boolean(app && app.isPackaged),
    preview: previewMode,
    isSetupComplete: () => userSettings.isSetupComplete(),
    readSeenPostIds: () => userSettings.getWhatsNewSeenPostIds(),
    markPostsSeen: ids => userSettings.markWhatsNewPostsSeen(ids),
    readDontOpenAutomatically: () => userSettings.isWhatsNewAutoOpenDisabled(),
    isSilentInitialSyncPending: () => userSettings.isWhatsNewSilentInitialSyncPending(),
    setSilentInitialSyncPending: pending => userSettings.setWhatsNewSilentInitialSyncPending(pending),
    getAvailablePosts: async () => readAvailableLocalPosts({ logger: log }),
    loadInitialContent: ({ manual }) => buildInitialFeedContent({ manual }),
    openWindow: openWhatsNewWindow,
    isWindowOpen: () => Boolean(whatsNewWindow && !whatsNewWindow.isDestroyed()),
    isSupportWindowOpen: () => isLicenseActivationWindowOpen(),
    onUnreadChange: () => {
        try {
            trayUpdater();
        } catch (error) {
            log.warn(`[whats-new] Could not refresh tray menu: ${error.message}`);
        }
    },
    logger: log
});

ipcMain.on('whats-new-open-feedback', event => {
    if (isWhatsNewSender(event)) {
        openFeedbackForm(log);
    }
});

ipcMain.on('whats-new-open-github', event => {
    if (isWhatsNewSender(event)) {
        openGithubIssues(log);
    }
});

ipcMain.on('whats-new-open-x', event => {
    if (isWhatsNewSender(event)) {
        openXProfile(log);
    }
});

ipcMain.on('whats-new-close', event => {
    if (isWhatsNewSender(event)) {
        whatsNewWindow.close();
    }
});

ipcMain.on('whats-new-dont-open-on', event => setDontOpenAutomatically(event, true));
ipcMain.on('whats-new-dont-open-off', event => setDontOpenAutomatically(event, false));

ipcMain.handle('whats-new-load-page', async (event, payload) => {
    if (!isWhatsNewSender(event)) {
        return { posts: [], nextOffset: 0, hasMore: false, offline: false };
    }
    const rawOffset = payload && payload.offset;
    const rawLimit = payload && payload.limit;
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0
        ? Math.min(rawLimit, MAX_PAGE_LIMIT)
        : INITIAL_PAGE_LIMIT;

    let syncFailed = false;
    let page = await loadNewsPage({ offset, limit, logger: log });
    if (offset === 0 && page.posts.length === 0 && Boolean(app && app.isPackaged) && typeof newsSyncTrigger === 'function') {
        syncFailed = !(await runCoalescedSync('Retry news sync failed'));
        page = await loadNewsPage({ offset, limit, logger: log });
    }
    if (page.posts.length > 0) {
        await controller.markVisiblePostsSeen(page.posts.map(post => post.id));
    }
    const emptySyncOffline = Boolean(offset === 0 && page.posts.length === 0 && syncFailed);
    return {
        posts: page.posts,
        nextOffset: page.nextOffset,
        hasMore: Boolean(page.hasMore || emptySyncOffline),
        offline: Boolean(page.offline || emptySyncOffline)
    };
});

ipcMain.handle('whats-new-open-external', async (event, rawUrl) => {
    if (!isWhatsNewSender(event)) {
        return { opened: false };
    }
    const safeUrl = validateExternalHttpsUrl(rawUrl);
    if (!safeUrl) {
        log.warn('[whats-new] Blocked non-HTTPS or invalid external link.');
        return { opened: false };
    }
    try {
        await shell.openExternal(safeUrl);
        return { opened: true };
    } catch (error) {
        log.warn(`[whats-new] Failed to open external link: ${error.message}`);
        return { opened: false };
    }
});

function setDontOpenAutomatically(event, value) {
    if (!isWhatsNewSender(event)) return;
    userSettings.setWhatsNewAutoOpenDisabled(value).catch(error => {
        log.warn(`[whats-new] Could not save the checkbox: ${error.message}`);
    });
}

function setTrayMenuUpdater(fn) {
    trayUpdater = typeof fn === 'function' ? fn : () => {};
}

function setNewsSyncTrigger(fn) {
    newsSyncTrigger = typeof fn === 'function' ? fn : null;
}

/**
 * Entry point called from main.js once the app is ready. Never throws.
 *
 * @param {string} version - Version of the running Helper.
 * @returns {Promise<void>}
 */
async function showWhatsNewIfDue(version) {
    const result = await runWhatsNewCheck({
        version,
        packaged: Boolean(app && app.isPackaged),
        preview: previewMode,
        showWhatsNewOnUpdate: packageJson['show-whats-new-on-update'] === true,
        isSetupComplete: () => userSettings.isSetupComplete(),
        readSeenVersion: () => userSettings.getWhatsNewSeenVersion(),
        writeSeenVersion: nextVersion => userSettings.setWhatsNewSeenVersion(nextVersion),
        getKnownPostIds: async () => getMergedCatalogEntries().map(entry => entry.id),
        getAvailablePosts: async () => readAvailableLocalPosts({ logger: log }),
        markPostsSeen: ids => userSettings.markWhatsNewPostsSeen(ids),
        readDontOpenAutomatically: () => userSettings.isWhatsNewAutoOpenDisabled(),
        setSilentInitialSyncPending: pending => userSettings.setWhatsNewSilentInitialSyncPending(pending),
        loadInitialContent: ({ manual, requireFreshSync }) => buildInitialFeedContent({ manual, requireFreshSync }),
        openWindow: openWhatsNewWindow,
        logger: log
    });

    // Always evaluate locally available posts on startup so any cached unread post
    // shows the tray icon immediately (even when offline or after a silent update).
    await controller.onBackgroundSyncComplete();
}

/**
 * Opened from the tray menu at any time. Always works, clears the unread icon,
 * and marks displayed posts as seen.
 *
 * @returns {Promise<void>}
 */
async function openWhatsNewFromTray() {
    try {
        await controller.openFromTray();
    } catch (error) {
        log.warn(`[whats-new] Failed to open from tray: ${error.message}`);
    }
}

function getWhatsNewTrayLabel() {
    return controller.getTrayLabel();
}

function onBackgroundNewsSyncComplete(syncResult = null) {
    return controller.onBackgroundSyncComplete(syncResult);
}

function onUserActivity() {
    return controller.onUserActivity();
}

module.exports = {
    registerWhatsNewMediaScheme,
    registerWhatsNewMediaHandler,
    showWhatsNewIfDue,
    openWhatsNewFromTray,
    getWhatsNewTrayLabel,
    setTrayMenuUpdater,
    setNewsSyncTrigger,
    onBackgroundNewsSyncComplete,
    onUserActivity
};
