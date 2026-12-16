'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
    parseVersion,
    compareVersions,
    decideWhatsNew,
    runWhatsNewCheck,
    createWhatsNewController,
    createActivityTickDispatcher
} = require('../feedback/whats-new-logic');

const SAMPLE_POSTS = [
    { id: '2026-12-15-release-1-4-0', title: 'Release 1.4.0', date: '2026-12-15', notify: true, html: '<p>Hi</p>', images: [] }
];

// ---------------------------------------------------------------------------
// parseVersion / compareVersions
// ---------------------------------------------------------------------------

test('parseVersion and compareVersions handle semver numbers cleanly', () => {
    assert.deepEqual(parseVersion('1.4.0'), [1, 4, 0]);
    assert.deepEqual(parseVersion('v1.4.0-beta.1'), [1, 4, 0]);
    assert.equal(parseVersion('bad'), null);

    assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
    assert.ok(compareVersions('1.3.6', '1.4.0') < 0);
    assert.equal(compareVersions('v1.4.0', '1.4.0'), 0);
});

// ---------------------------------------------------------------------------
// decideWhatsNew / package.json show-whats-new-on-update flag
// ---------------------------------------------------------------------------

test('decideWhatsNew respects showWhatsNewOnUpdate flag on app updates', () => {
    const on = decideWhatsNew({
        currentVersion: '1.4.0',
        lastSeenVersion: '1.3.6',
        setupComplete: true,
        showWhatsNewOnUpdate: true,
        hasContent: true
    });
    assert.deepEqual(on, { show: true, recordVersion: '1.4.0', markAllKnownSeen: false });

    const off = decideWhatsNew({
        currentVersion: '1.4.0',
        lastSeenVersion: '1.3.6',
        setupComplete: true,
        showWhatsNewOnUpdate: false,
        hasContent: true
    });
    assert.deepEqual(off, { show: false, recordVersion: '1.4.0', markAllKnownSeen: false });
});

test('decideWhatsNew on fresh install never opens and flags markAllKnownSeen', () => {
    const res = decideWhatsNew({
        currentVersion: '1.3.6',
        lastSeenVersion: null,
        setupComplete: false,
        showWhatsNewOnUpdate: true,
        hasContent: true
    });
    assert.deepEqual(res, { show: false, recordVersion: '1.3.6', markAllKnownSeen: true });
});

test('decideWhatsNew keeps update quiet when checkbox is ticked, and respects preview mode', () => {
    const checked = decideWhatsNew({
        currentVersion: '1.4.0',
        lastSeenVersion: '1.3.6',
        setupComplete: true,
        showWhatsNewOnUpdate: true,
        hasContent: true,
        dontOpenAutomatically: true
    });
    assert.deepEqual(checked, { show: false, recordVersion: '1.4.0', markAllKnownSeen: false });

    const preview = decideWhatsNew({
        currentVersion: '1.3.6',
        lastSeenVersion: '1.3.6',
        setupComplete: false,
        showWhatsNewOnUpdate: false,
        hasContent: true,
        preview: true,
        dontOpenAutomatically: false
    });
    assert.deepEqual(preview, { show: true, recordVersion: null, markAllKnownSeen: false });
});

// ---------------------------------------------------------------------------
// runWhatsNewCheck startup flow
// ---------------------------------------------------------------------------

function makeStartupDeps(overrides = {}) {
    let seenVersion = overrides.seenVersion !== undefined ? overrides.seenVersion : '1.3.5';
    let seenPostIds = overrides.seenPostIds ? [...overrides.seenPostIds] : [];
    let silentInitialSyncPending = Boolean(overrides.silentInitialSyncPending);
    const opened = [];

    const deps = {
        version: '1.3.6',
        packaged: true,
        preview: false,
        showWhatsNewOnUpdate: true,
        isSetupComplete: async () => (overrides.setupComplete !== undefined ? overrides.setupComplete : true),
        readSeenVersion: async () => seenVersion,
        writeSeenVersion: async v => { seenVersion = v; },
        getKnownPostIds: async () => overrides.knownPostIds || ['2026-12-15-release-1-4-0', '2026-12-01-old'],
        markPostsSeen: async ids => { seenPostIds = [...new Set([...seenPostIds, ...ids])]; },
        readDontOpenAutomatically: async () => Boolean(overrides.dontOpenAutomatically),
        setSilentInitialSyncPending: async v => { silentInitialSyncPending = Boolean(v); },
        loadInitialContent: async () => ({ posts: overrides.posts || SAMPLE_POSTS, hasMore: false, offline: false }),
        openWindow: (content, opts) => opened.push({ content, opts }),
        logger: { warn() {}, error() {} },
        ...overrides.deps
    };

    return {
        deps,
        opened,
        getSeenVersion: () => seenVersion,
        getSeenPostIds: () => seenPostIds,
        getSilentInitialSyncPending: () => silentInitialSyncPending
    };
}

test('runWhatsNewCheck opens on app update when show-whats-new-on-update is true even without a matching version post', async () => {
    const ctx = makeStartupDeps({ seenVersion: '1.3.5' });
    const res = await runWhatsNewCheck(ctx.deps);
    assert.equal(res.shown, true);
    assert.equal(res.recordedVersion, '1.3.6');
    assert.deepEqual(res.recordedPostIds, ['2026-12-15-release-1-4-0']);
    assert.equal(ctx.opened.length, 1);
    assert.equal(ctx.getSeenVersion(), '1.3.6');
    assert.deepEqual(ctx.getSeenPostIds(), ['2026-12-15-release-1-4-0']);
});

test('runWhatsNewCheck stays silent on app update when show-whats-new-on-update is false while still recording lastSeenVersion', async () => {
    const ctx = makeStartupDeps({ seenVersion: '1.3.5', deps: { showWhatsNewOnUpdate: false } });
    const res = await runWhatsNewCheck(ctx.deps);
    assert.equal(res.shown, false);
    assert.equal(res.recordedVersion, '1.3.6');
    assert.equal(ctx.opened.length, 0);
    assert.equal(ctx.getSeenVersion(), '1.3.6');
});

test('runWhatsNewCheck on fresh install never opens and silently records version plus all known post IDs', async () => {
    const ctx = makeStartupDeps({
        setupComplete: false,
        seenVersion: null,
        knownPostIds: ['2026-12-15-release-1-4-0', '2026-12-01-earlier']
    });
    const res = await runWhatsNewCheck(ctx.deps);
    assert.equal(res.shown, false);
    assert.equal(res.recordedVersion, '1.3.6');
    assert.deepEqual(res.recordedPostIds, ['2026-12-15-release-1-4-0', '2026-12-01-earlier']);
    assert.equal(ctx.opened.length, 0);
    assert.equal(ctx.getSeenVersion(), '1.3.6');
    assert.deepEqual(ctx.getSeenPostIds(), ['2026-12-15-release-1-4-0', '2026-12-01-earlier']);
});

test('runWhatsNewCheck preview opens in dev without recording version or post IDs, and respects checkbox', async () => {
    const ctx = makeStartupDeps({
        seenVersion: '1.3.6',
        deps: { packaged: false, preview: true }
    });
    const res = await runWhatsNewCheck(ctx.deps);
    assert.equal(res.shown, true);
    assert.equal(res.recordedVersion, null);
    assert.deepEqual(res.recordedPostIds, []);
    assert.equal(ctx.getSeenPostIds().length, 0);

    const mutedCtx = makeStartupDeps({
        dontOpenAutomatically: true,
        deps: { packaged: false, preview: true }
    });
    const mutedRes = await runWhatsNewCheck(mutedCtx.deps);
    assert.equal(mutedRes.shown, false);
});

// ---------------------------------------------------------------------------
// createWhatsNewController (background sync + activity tick + deferral + tray)
// ---------------------------------------------------------------------------

function makeController(overrides = {}) {
    let setupComplete = overrides.setupComplete !== undefined ? overrides.setupComplete : true;
    let dontOpen = overrides.dontOpenAutomatically !== undefined ? overrides.dontOpenAutomatically : false;
    let silentInitialSyncPending = Boolean(overrides.silentInitialSyncPending);
    let supportOpen = overrides.supportOpen !== undefined ? overrides.supportOpen : false;
    let windowOpen = overrides.windowOpen !== undefined ? overrides.windowOpen : false;
    let seenPostIds = overrides.seenPostIds ? [...overrides.seenPostIds] : ['2026-12-15-release-1-4-0'];
    let availablePosts = overrides.availablePosts ? [...overrides.availablePosts] : [...SAMPLE_POSTS];

    const opened = [];
    const trayUpdates = [];

    const ctrl = createWhatsNewController({
        packaged: overrides.packaged !== undefined ? overrides.packaged : true,
        preview: Boolean(overrides.preview),
        isSetupComplete: async () => setupComplete,
        readSeenPostIds: async () => seenPostIds,
        markPostsSeen: async ids => { seenPostIds = [...new Set([...seenPostIds, ...ids])]; },
        readDontOpenAutomatically: async () => dontOpen,
        isSilentInitialSyncPending: async () => silentInitialSyncPending,
        setSilentInitialSyncPending: async v => { silentInitialSyncPending = Boolean(v); },
        getAvailablePosts: async () => availablePosts,
        loadInitialContent: async () => ({ posts: availablePosts.slice(0, 3), hasMore: false, offline: false }),
        openWindow: (content, opts) => {
            windowOpen = true;
            opened.push({ content, opts });
        },
        isWindowOpen: () => windowOpen,
        isSupportWindowOpen: () => supportOpen,
        onUnreadChange: unread => trayUpdates.push(unread),
        logger: { warn() {}, error() {} }
    });

    return {
        ctrl,
        opened,
        trayUpdates,
        setPosts: posts => { availablePosts = posts; },
        setSupportOpen: v => { supportOpen = v; },
        setWindowOpen: v => { windowOpen = v; },
        setDontOpen: v => { dontOpen = v; },
        setSetupComplete: v => { setupComplete = v; },
        setSilentInitialSyncPending: v => { silentInitialSyncPending = Boolean(v); },
        getSeenPostIds: () => seenPostIds,
        getSilentInitialSyncPending: () => silentInitialSyncPending
    };
}

test('background sync sets tray unread icon without popping up while idle, then clears on activity tick', async () => {
    const ctx = makeController();
    assert.equal(ctx.ctrl.getTrayLabel(), "What's New...");

    ctx.setPosts([
        { id: '2026-12-18-new-tip', title: 'New Tip', date: '2026-12-18', notify: true },
        ...SAMPLE_POSTS
    ]);

    const syncRes = await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(syncRes.hasUnread, true);
    assert.equal(ctx.ctrl.getTrayLabel(), "🆕 What's New...");
    assert.equal(ctx.opened.length, 0, 'must NOT pop up while idle');

    const tickRes = await ctx.ctrl.onUserActivity();
    assert.equal(tickRes.opened, true);
    assert.equal(ctx.opened.length, 1);
    assert.equal(ctx.ctrl.hasUnread(), false);
    assert.equal(ctx.ctrl.getTrayLabel(), "What's New...");
    assert.deepEqual(ctx.trayUpdates, [true, false]);
    assert.ok(ctx.getSeenPostIds().includes('2026-12-18-new-tip'));
});

test('notify: false post keeps the tray badge until opened manually and never triggers auto-open', async () => {
    const ctx = makeController();
    const quietPostId = '2026-12-18-silent';
    ctx.setPosts([
        { id: quietPostId, title: 'Silent', date: '2026-12-18', notify: false },
        ...SAMPLE_POSTS
    ]);

    const syncRes = await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(syncRes.hasUnread, true);
    assert.deepEqual(syncRes.unseenPostIds, [quietPostId]);
    assert.equal(ctx.ctrl.getTrayLabel(), "🆕 What's New...");

    // Activity leaves the quiet post unread so the badge remains until the feed is opened.
    const tickRes = await ctx.ctrl.onUserActivity();
    assert.equal(tickRes.opened, false);
    assert.equal(ctx.opened.length, 0);
    assert.equal(ctx.ctrl.getTrayLabel(), "🆕 What's New...");
    assert.ok(!ctx.getSeenPostIds().includes(quietPostId));

    await ctx.ctrl.openFromTray();
    assert.equal(ctx.opened.length, 1);
    assert.ok(ctx.getSeenPostIds().includes(quietPostId));
    assert.equal((await ctx.ctrl.onBackgroundSyncComplete()).hasUnread, false);
    assert.equal(ctx.ctrl.getTrayLabel(), "What's New...");
});

test('activity tick defers What\'s New when Support/Donation window is open and opens on the next tick after it closes', async () => {
    const ctx = makeController({ supportOpen: true });
    ctx.setPosts([
        { id: '2026-12-18-new-post', title: 'New', date: '2026-12-18', notify: true },
        ...SAMPLE_POSTS
    ]);

    await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(ctx.ctrl.hasUnread(), true);

    const deferred = await ctx.ctrl.onUserActivity();
    assert.equal(deferred.opened, false);
    assert.equal(deferred.reason, 'deferred-support-window');
    assert.equal(ctx.opened.length, 0);
    assert.equal(ctx.ctrl.hasUnread(), true);

    ctx.setSupportOpen(false);
    const nextTick = await ctx.ctrl.onUserActivity();
    assert.equal(nextTick.opened, true);
    assert.equal(ctx.opened.length, 1);
    assert.equal(ctx.ctrl.hasUnread(), false);
});

test('dontOpenAutomatically blocks activity-tick auto-open, while manual openFromTray always works and clears unread icon', async () => {
    const ctx = makeController({ dontOpenAutomatically: true });
    ctx.setPosts([
        { id: '2026-12-18-new-post', title: 'New', date: '2026-12-18', notify: true },
        ...SAMPLE_POSTS
    ]);

    await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(ctx.ctrl.getTrayLabel(), "🆕 What's New...");

    const tickRes = await ctx.ctrl.onUserActivity();
    assert.equal(tickRes.opened, false);
    assert.equal(tickRes.reason, 'dont-open-automatically');
    assert.equal(ctx.opened.length, 0);

    const manualRes = await ctx.ctrl.openFromTray();
    assert.equal(manualRes.opened, true);
    assert.equal(ctx.opened.length, 1);
    assert.equal(ctx.ctrl.hasUnread(), false);
    assert.equal(ctx.ctrl.getTrayLabel(), "What's New...");
    assert.deepEqual(ctx.trayUpdates, [true, false]);
    assert.ok(ctx.getSeenPostIds().includes('2026-12-18-new-post'));
});

test('first activity tick still triggers unread What\'s New even when usageTrackingEnabled is false', async () => {
    const ctx = makeController();
    ctx.setPosts([
        { id: '2026-12-18-new-post', title: 'New', date: '2026-12-18', notify: true },
        ...SAMPLE_POSTS
    ]);
    await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(ctx.ctrl.hasUnread(), true);

    // Simulate donation-manager.trackUsage() returning early when usageTrackingEnabled is false (threshold <= 0).
    let usageCountingEnabled = false;
    let trackingTicksCounted = 0;
    const fakeTrackUsage = async () => {
        if (!usageCountingEnabled) return;
        trackingTicksCounted += 1;
    };

    const dispatchActivity = createActivityTickDispatcher({
        trackUsage: fakeTrackUsage,
        onUserActivity: () => ctx.ctrl.onUserActivity()
    });

    await dispatchActivity(1);
    assert.equal(trackingTicksCounted, 0);
    assert.equal(ctx.opened.length, 1);
    assert.equal(ctx.ctrl.hasUnread(), false);
    assert.ok(ctx.getSeenPostIds().includes('2026-12-18-new-post'));

    // Also verify resilience if trackUsage throws synchronously or asynchronously.
    const ctx2 = makeController();
    ctx2.setPosts([
        { id: '2026-12-19-another', title: 'Another', date: '2026-12-19', notify: true },
        ...SAMPLE_POSTS
    ]);
    await ctx2.ctrl.onBackgroundSyncComplete();
    const dispatchOnThrow = createActivityTickDispatcher({
        trackUsage: () => { throw new Error('store unavailable'); },
        onUserActivity: () => ctx2.ctrl.onUserActivity()
    });
    await dispatchOnThrow(2);
    assert.equal(ctx2.opened.length, 1);
});

test('createActivityTickDispatcher waits for trackUsage to open support window before checking collision guard', async () => {
    const ctx = makeController({ supportOpen: false });
    ctx.setPosts([
        { id: '2026-12-18-new-post', title: 'New', date: '2026-12-18', notify: true },
        ...SAMPLE_POSTS
    ]);
    await ctx.ctrl.onBackgroundSyncComplete();

    const dispatchActivity = createActivityTickDispatcher({
        trackUsage: async () => {
            await Promise.resolve();
            ctx.setSupportOpen(true);
        },
        onUserActivity: () => ctx.ctrl.onUserActivity()
    });

    await dispatchActivity(1);
    assert.equal(ctx.opened.length, 0, 'must defer when trackUsage opens support window on the same tick');
    assert.equal(ctx.ctrl.hasUnread(), true);
});

test('onUserActivity with 4+ unread notify posts settles all pending notifications and does not re-open on repeat sync', async () => {
    const fourPlusPosts = [
        { id: '2026-12-20-p5', title: 'P5', date: '2026-12-20', notify: true },
        { id: '2026-12-19-p4', title: 'P4', date: '2026-12-19', notify: true },
        { id: '2026-12-18-p3', title: 'P3', date: '2026-12-18', notify: true },
        { id: '2026-12-17-p2', title: 'P2', date: '2026-12-17', notify: true },
        { id: '2026-12-16-p1', title: 'P1', date: '2026-12-16', notify: false }
    ];
    const ctx = makeController({
        seenPostIds: [],
        availablePosts: fourPlusPosts
    });

    const sync1 = await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(sync1.hasUnread, true);
    assert.deepEqual(sync1.unseenPostIds, fourPlusPosts.map(post => post.id));

    const tick1 = await ctx.ctrl.onUserActivity();
    assert.equal(tick1.opened, true);
    assert.equal(ctx.opened.length, 1);
    assert.equal(ctx.opened[0].content.posts.length, 3);
    assert.equal(ctx.ctrl.hasUnread(), false);
    assert.ok(ctx.getSeenPostIds().includes('2026-12-17-p2'), 'post #4 must be acknowledged when window opens');
    assert.ok(ctx.getSeenPostIds().includes('2026-12-16-p1'), 'a quiet cached post also clears with the tray badge');

    // Simulate user closing the window and another background sync completing without scrolling.
    ctx.setWindowOpen(false);
    const sync2 = await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(sync2.hasUnread, false);
    assert.deepEqual(sync2.unseenPostIds, []);
    assert.equal(ctx.ctrl.hasUnread(), false);

    const tick2 = await ctx.ctrl.onUserActivity();
    assert.equal(tick2.opened, false);
    assert.equal(ctx.opened.length, 1);

    // Only a truly new future post arriving afterwards triggers unread / auto-open.
    ctx.setPosts([
        { id: '2026-12-21-p6', title: 'P6', date: '2026-12-21', notify: true },
        ...fourPlusPosts
    ]);
    const sync3 = await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(sync3.hasUnread, true);
    assert.deepEqual(sync3.unseenPostIds, ['2026-12-21-p6']);
});

test('openFromTray with 4+ unread notify posts clears unread permanently across repeat syncs', async () => {
    const fourPosts = [
        { id: '2026-12-20-p4', title: 'P4', date: '2026-12-20', notify: true },
        { id: '2026-12-19-p3', title: 'P3', date: '2026-12-19', notify: true },
        { id: '2026-12-18-p2', title: 'P2', date: '2026-12-18', notify: true },
        { id: '2026-12-17-p1', title: 'P1', date: '2026-12-17', notify: true }
    ];
    const ctx = makeController({
        seenPostIds: [],
        availablePosts: fourPosts
    });

    await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(ctx.ctrl.hasUnread(), true);

    const manualRes = await ctx.ctrl.openFromTray();
    assert.equal(manualRes.opened, true);
    assert.equal(ctx.opened[0].content.posts.length, 3);
    assert.equal(ctx.ctrl.hasUnread(), false);
    assert.ok(ctx.getSeenPostIds().includes('2026-12-17-p1'));

    ctx.setWindowOpen(false);
    const repeatSync = await ctx.ctrl.onBackgroundSyncComplete();
    assert.equal(repeatSync.hasUnread, false);
    assert.equal(ctx.ctrl.hasUnread(), false);

    const nextTick = await ctx.ctrl.onUserActivity();
    assert.equal(nextTick.opened, false);
    assert.equal(ctx.opened.length, 1);
});

test('runWhatsNewCheck startup update open acknowledges cached posts including quiet posts', async () => {
    const fourPosts = [
        { id: '2026-12-20-p4', title: 'P4', date: '2026-12-20', notify: true },
        { id: '2026-12-19-p3', title: 'P3', date: '2026-12-19', notify: true },
        { id: '2026-12-18-p2', title: 'P2', date: '2026-12-18', notify: true },
        { id: '2026-12-17-p1', title: 'P1', date: '2026-12-17', notify: false }
    ];
    const ctx = makeStartupDeps({
        seenVersion: '1.3.5',
        posts: fourPosts.slice(0, 3),
        deps: {
            getAvailablePosts: async () => fourPosts
        }
    });

    const res = await runWhatsNewCheck(ctx.deps);
    assert.equal(res.shown, true);
    assert.deepEqual(res.recordedPostIds, [
        '2026-12-20-p4',
        '2026-12-19-p3',
        '2026-12-18-p2',
        '2026-12-17-p1'
    ]);
    assert.ok(ctx.getSeenPostIds().includes('2026-12-17-p1'));
});

test('openFromTray with empty offline load opens retry UI without clearing unread or marking posts seen', async () => {
    let availablePosts = [
        { id: '2026-12-20-p0', title: 'P0', date: '2026-12-20', notify: true }
    ];
    let seenPostIds = [];
    let markCalls = 0;
    const opened = [];

    const ctrl = createWhatsNewController({
        packaged: true,
        isSetupComplete: async () => true,
        readSeenPostIds: async () => seenPostIds,
        markPostsSeen: async ids => {
            markCalls += 1;
            seenPostIds = [...new Set([...seenPostIds, ...ids])];
        },
        getAvailablePosts: async () => availablePosts,
        loadInitialContent: async () => ({ posts: [], nextOffset: 0, hasMore: true, offline: true }),
        openWindow: (content, opts) => opened.push({ content, opts }),
        logger: { warn() {}, error() {} }
    });

    await ctrl.onBackgroundSyncComplete();
    assert.equal(ctrl.hasUnread(), true);

    const trayRes = await ctrl.openFromTray();
    assert.equal(trayRes.opened, true);
    assert.deepEqual(trayRes.markedPostIds, []);
    assert.equal(opened.length, 1);
    assert.equal(ctrl.hasUnread(), true);
    assert.equal(ctrl.getTrayLabel(), "🆕 What's New...");
    assert.equal(markCalls, 0);
    assert.deepEqual(seenPostIds, []);
});

test('partial offline loads mark only shown posts and keep the badge for unread quiet posts', async () => {
    const p0 = { id: '2026-12-20-p0', title: 'P0', date: '2026-12-20', notify: false };
    const p1 = { id: '2026-12-19-p1', title: 'P1', date: '2026-12-19', notify: true };
    let availablePosts = [p0, p1];
    let seenPostIds = [];
    let windowOpen = false;
    const opened = [];

    const ctrl = createWhatsNewController({
        packaged: true,
        isSetupComplete: async () => true,
        readSeenPostIds: async () => seenPostIds,
        markPostsSeen: async ids => { seenPostIds = [...new Set([...seenPostIds, ...ids])]; },
        getAvailablePosts: async () => availablePosts,
        loadInitialContent: async () => ({ posts: [p1], nextOffset: 0, hasMore: true, offline: true }),
        openWindow: (content, opts) => {
            windowOpen = true;
            opened.push({ content, opts });
        },
        isWindowOpen: () => windowOpen,
        logger: { warn() {}, error() {} }
    });

    await ctrl.onBackgroundSyncComplete();
    assert.equal(ctrl.hasUnread(), true);

    const trayRes = await ctrl.openFromTray();
    assert.equal(trayRes.opened, true);
    assert.deepEqual(trayRes.markedPostIds, ['2026-12-19-p1']);
    assert.deepEqual(seenPostIds, ['2026-12-19-p1']);
    assert.equal(ctrl.hasUnread(), true, 'unshown quiet post p0 must keep the unread indicator active');

    // Recovering p0 via Retry / loadMore settles the unread indicator.
    await ctrl.markVisiblePostsSeen(['2026-12-20-p0']);
    assert.equal(ctrl.hasUnread(), false);

    // Partial offline auto-open on activity tick also marks only shown posts.
    windowOpen = false;
    seenPostIds = [];
    await ctrl.onBackgroundSyncComplete();
    assert.equal(ctrl.hasUnread(), true);
    const tickRes = await ctrl.onUserActivity();
    assert.equal(tickRes.opened, true);
    assert.deepEqual(tickRes.markedPostIds, ['2026-12-19-p1']);
    assert.equal(ctrl.hasUnread(), true);

    // Startup update open with partial offline marks only shown posts.
    const startupCtx = makeStartupDeps({
        seenVersion: '1.3.5',
        deps: {
            getAvailablePosts: async () => [p0, p1],
            loadInitialContent: async () => ({ posts: [p1], nextOffset: 0, hasMore: true, offline: true })
        }
    });
    const startupRes = await runWhatsNewCheck(startupCtx.deps);
    assert.equal(startupRes.shown, true);
    assert.deepEqual(startupRes.recordedPostIds, ['2026-12-19-p1']);
    assert.deepEqual(startupCtx.getSeenPostIds(), ['2026-12-19-p1']);
});

test('fresh install with 0 local posts absorbs first successful remote sync silently even after setup completes, then notifies on subsequent new posts', async () => {
    let setupComplete = false;
    let seenVersion = null;
    let seenPostIds = [];
    let silentInitialSyncPending = false;
    let availablePosts = [];
    const opened = [];

    const checkRes = await runWhatsNewCheck({
        version: '1.3.6',
        packaged: true,
        isSetupComplete: async () => setupComplete,
        readSeenVersion: async () => seenVersion,
        writeSeenVersion: async v => { seenVersion = v; },
        getKnownPostIds: async () => [],
        markPostsSeen: async ids => { seenPostIds = [...new Set([...seenPostIds, ...ids])]; },
        setSilentInitialSyncPending: async v => { silentInitialSyncPending = Boolean(v); },
        loadInitialContent: async () => ({ posts: availablePosts, hasMore: false, offline: false }),
        openWindow: (content, opts) => opened.push({ content, opts }),
        logger: { warn() {}, error() {} }
    });

    assert.equal(checkRes.shown, false);
    assert.equal(checkRes.recordedVersion, '1.3.6');
    assert.deepEqual(checkRes.recordedPostIds, []);
    assert.equal(silentInitialSyncPending, true);
    assert.equal(opened.length, 0);

    const ctrl = createWhatsNewController({
        packaged: true,
        isSetupComplete: async () => setupComplete,
        readSeenPostIds: async () => seenPostIds,
        markPostsSeen: async ids => { seenPostIds = [...new Set([...seenPostIds, ...ids])]; },
        isSilentInitialSyncPending: async () => silentInitialSyncPending,
        setSilentInitialSyncPending: async v => { silentInitialSyncPending = Boolean(v); },
        getAvailablePosts: async () => availablePosts,
        loadInitialContent: async () => ({ posts: availablePosts.slice(0, 3), hasMore: false, offline: false }),
        openWindow: (content, opts) => opened.push({ content, opts }),
        logger: { warn() {}, error() {} }
    });

    // Startup local check before remote sync still leaves silent initial sync pending.
    const startupLocalSync = await ctrl.onBackgroundSyncComplete();
    assert.equal(startupLocalSync.hasUnread, false);
    assert.equal(silentInitialSyncPending, true);

    // User finishes First Run Wizard before remote sync arrives.
    setupComplete = true;

    // First successful remote sync downloads initial posts and absorbs them silently.
    const initialPosts = [
        { id: '2026-12-15-p2', title: 'P2', date: '2026-12-15', notify: true },
        { id: '2026-12-10-p1', title: 'P1', date: '2026-12-10', notify: true }
    ];
    availablePosts = initialPosts;
    const firstSync = await ctrl.onBackgroundSyncComplete({ status: 'updated' });
    assert.equal(firstSync.hasUnread, false);
    assert.deepEqual(firstSync.unseenPostIds, []);
    assert.equal(ctrl.hasUnread(), false);
    assert.equal(ctrl.getTrayLabel(), "What's New...");
    assert.equal(silentInitialSyncPending, false);
    assert.deepEqual(seenPostIds, ['2026-12-15-p2', '2026-12-10-p1']);
    assert.equal(opened.length, 0);

    // Subsequent sync adding a brand-new post triggers unread state.
    availablePosts = [
        { id: '2026-12-18-p3', title: 'P3', date: '2026-12-18', notify: true },
        ...initialPosts
    ];
    const secondSync = await ctrl.onBackgroundSyncComplete({ status: 'updated' });
    assert.equal(secondSync.hasUnread, true);
    assert.deepEqual(secondSync.unseenPostIds, ['2026-12-18-p3']);
    assert.equal(ctrl.hasUnread(), true);
    assert.equal(ctrl.getTrayLabel(), "🆕 What's New...");
});

test('fresh install with 0 local posts and failed offline sync keeps silentInitialSyncPending true until a later sync succeeds', async () => {
    let setupComplete = false;
    let seenPostIds = [];
    let silentInitialSyncPending = false;
    let availablePosts = [];

    await runWhatsNewCheck({
        version: '1.3.6',
        packaged: true,
        isSetupComplete: async () => setupComplete,
        readSeenVersion: async () => null,
        writeSeenVersion: async () => {},
        getKnownPostIds: async () => [],
        markPostsSeen: async ids => { seenPostIds = [...new Set([...seenPostIds, ...ids])]; },
        setSilentInitialSyncPending: async v => { silentInitialSyncPending = Boolean(v); },
        loadInitialContent: async () => ({ posts: [], hasMore: false, offline: false }),
        openWindow: () => {},
        logger: { warn() {}, error() {} }
    });
    assert.equal(silentInitialSyncPending, true);

    const ctrl = createWhatsNewController({
        packaged: true,
        isSetupComplete: async () => setupComplete,
        readSeenPostIds: async () => seenPostIds,
        markPostsSeen: async ids => { seenPostIds = [...new Set([...seenPostIds, ...ids])]; },
        isSilentInitialSyncPending: async () => silentInitialSyncPending,
        setSilentInitialSyncPending: async v => { silentInitialSyncPending = Boolean(v); },
        getAvailablePosts: async () => availablePosts,
        loadInitialContent: async () => ({ posts: availablePosts.slice(0, 3), hasMore: false, offline: false }),
        openWindow: () => {},
        logger: { warn() {}, error() {} }
    });

    const failedWhileSetup = await ctrl.onBackgroundSyncComplete({ status: 'error', error: 'offline' });
    assert.equal(failedWhileSetup.hasUnread, false);
    assert.equal(silentInitialSyncPending, true);

    setupComplete = true;

    const failedAfterSetup = await ctrl.onBackgroundSyncComplete({ status: 'error', error: 'offline' });
    assert.equal(failedAfterSetup.hasUnread, false);
    assert.equal(silentInitialSyncPending, true);
    assert.equal(ctrl.hasUnread(), false);

    availablePosts = [{ id: '2026-12-15-p1', title: 'P1', date: '2026-12-15', notify: true }];
    const recoveredSync = await ctrl.onBackgroundSyncComplete({ status: 'updated' });
    assert.equal(recoveredSync.hasUnread, false);
    assert.deepEqual(recoveredSync.unseenPostIds, []);
    assert.equal(silentInitialSyncPending, false);
    assert.equal(ctrl.hasUnread(), false);
    assert.deepEqual(seenPostIds, ['2026-12-15-p1']);
});

test('runWhatsNewCheck requests fresh sync on app updates (not preview) and skips opening stale cache when offline', async () => {
    const loadCalls = [];
    const prodDeps = makeStartupDeps({
        seenVersion: '1.3.5',
        deps: {
            loadInitialContent: async opts => {
                loadCalls.push(opts);
                return null;
            }
        }
    });
    const prodRes = await runWhatsNewCheck(prodDeps.deps);
    assert.equal(loadCalls.length, 1);
    assert.equal(loadCalls[0].requireFreshSync, true);
    assert.equal(loadCalls[0].manual, false);
    assert.equal(prodRes.shown, false);
    assert.equal(prodDeps.opened.length, 0);
    assert.equal(prodDeps.getSeenVersion(), '1.3.6');

    const previewLoadCalls = [];
    const previewDeps = makeStartupDeps({
        seenVersion: '1.3.6',
        deps: {
            packaged: false,
            preview: true,
            loadInitialContent: async opts => {
                previewLoadCalls.push(opts);
                return { posts: SAMPLE_POSTS, hasMore: false, offline: false };
            }
        }
    });
    const previewRes = await runWhatsNewCheck(previewDeps.deps);
    assert.equal(previewLoadCalls.length, 1);
    assert.equal(previewLoadCalls[0].requireFreshSync, false);
    assert.equal(previewRes.shown, true);
});
