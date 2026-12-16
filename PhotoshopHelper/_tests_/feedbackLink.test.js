'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const feedbackLinkPath = require.resolve('../feedback/feedback-link');
const {
    FEEDBACK_FORM_URL,
    GITHUB_ISSUES_URL,
    describeOs,
    buildFeedbackUrl,
    getFeedbackUrl
} = require('../feedback/feedback-link');
const packageJson = require('../package.json');

test('the form address is the expected Tally form', () => {
    assert.equal(FEEDBACK_FORM_URL, 'https://tally.so/r/laNBkv');
});

test('the GitHub address is the new-issue chooser of the project', () => {
    assert.equal(GITHUB_ISSUES_URL, 'https://github.com/dgl-10/PhotoshopPlugin/issues/new/choose');
});

// ---------------------------------------------------------------------------
// describeOs
// ---------------------------------------------------------------------------

test('describeOs joins platform and arch with a dash', () => {
    assert.equal(describeOs('win32', 'x64'), 'win32-x64');
    assert.equal(describeOs('darwin', 'arm64'), 'darwin-arm64');
});

test('describeOs returns only the platform when arch is missing or empty', () => {
    assert.equal(describeOs('linux'), 'linux');
    assert.equal(describeOs('linux', ''), 'linux');
    assert.equal(describeOs('linux', 64), 'linux');
});

test('describeOs returns an empty string when the platform is unknown', () => {
    assert.equal(describeOs(), '');
    assert.equal(describeOs('', 'x64'), '');
    assert.equal(describeOs(null, 'x64'), '');
});

// ---------------------------------------------------------------------------
// buildFeedbackUrl
// ---------------------------------------------------------------------------

test('buildFeedbackUrl with version, platform and arch gives the exact address', () => {
    assert.equal(
        buildFeedbackUrl({ version: '1.4.0', platform: 'win32', arch: 'x64' }),
        'https://tally.so/r/laNBkv?version=1.4.0&os=win32-x64'
    );
});

test('buildFeedbackUrl with only the version', () => {
    assert.equal(buildFeedbackUrl({ version: '1.4.0' }), 'https://tally.so/r/laNBkv?version=1.4.0');
});

test('buildFeedbackUrl with only the platform', () => {
    assert.equal(buildFeedbackUrl({ platform: 'darwin' }), 'https://tally.so/r/laNBkv?os=darwin');
});

test('buildFeedbackUrl with arch but no platform omits os', () => {
    assert.equal(buildFeedbackUrl({ version: '1.4.0', arch: 'x64' }), 'https://tally.so/r/laNBkv?version=1.4.0');
});

test('buildFeedbackUrl with no values, or no argument, gives the bare form address', () => {
    assert.equal(buildFeedbackUrl({}), 'https://tally.so/r/laNBkv');
    assert.equal(buildFeedbackUrl(), 'https://tally.so/r/laNBkv');
    assert.equal(buildFeedbackUrl({ version: '', platform: '', arch: '' }), 'https://tally.so/r/laNBkv');
});

test('buildFeedbackUrl carries no query keys other than version and os', () => {
    const url = new URL(
        buildFeedbackUrl({ version: '1.4.0', platform: 'win32', arch: 'x64', extra: 'secret', user: 'x' })
    );
    assert.deepEqual([...url.searchParams.keys()].sort(), ['os', 'version']);
});

test('buildFeedbackUrl encodes odd characters in values', () => {
    const raw = 'a b&c=d#e/é';
    const text = buildFeedbackUrl({ version: raw, platform: 'weird os', arch: 'x&y' });
    const url = new URL(text);
    assert.equal(url.searchParams.get('version'), raw);
    assert.equal(url.searchParams.get('os'), 'weird os-x&y');
    assert.deepEqual([...url.searchParams.keys()].sort(), ['os', 'version']);
    assert.equal(url.hash, '');
    assert.ok(!text.includes(' '));
});

// ---------------------------------------------------------------------------
// getFeedbackUrl
// ---------------------------------------------------------------------------

test('getFeedbackUrl uses the package.json version and the running platform and arch', () => {
    assert.equal(
        getFeedbackUrl(),
        buildFeedbackUrl({ version: packageJson.version, platform: process.platform, arch: process.arch })
    );
    const url = new URL(getFeedbackUrl());
    assert.equal(url.searchParams.get('version'), packageJson.version);
    assert.equal(url.searchParams.get('os'), `${process.platform}-${process.arch}`);
});

// ---------------------------------------------------------------------------
// openFeedbackForm with a fake electron module
// ---------------------------------------------------------------------------

/**
 * Put a fake 'electron' into the require cache, load a fresh feedback-link.js, run the body,
 * then restore both cache entries.
 */
async function withFakeElectron(shell, body) {
    let id;
    try {
        id = require.resolve('electron');
    } catch {
        id = 'electron';
    }
    const previousElectron = require.cache[id];
    const previousLink = require.cache[feedbackLinkPath];

    require.cache[id] = { id, filename: id, loaded: true, exports: { shell }, children: [], paths: [] };
    delete require.cache[feedbackLinkPath];
    try {
        const fresh = require('../feedback/feedback-link');
        await body(fresh);
    } finally {
        if (previousElectron) require.cache[id] = previousElectron;
        else delete require.cache[id];
        if (previousLink) require.cache[feedbackLinkPath] = previousLink;
        else delete require.cache[feedbackLinkPath];
    }
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('openFeedbackForm opens the feedback address once in the browser', async () => {
    const opened = [];
    await withFakeElectron({ openExternal: async url => opened.push(url) }, async fresh => {
        const errors = [];
        fresh.openFeedbackForm({ error: (...args) => errors.push(args) });
        await flush();
        assert.deepEqual(opened, [fresh.getFeedbackUrl()]);
        assert.deepEqual(errors, []);
    });
});

test('openFeedbackForm logs a rejected openExternal and does not throw', async () => {
    const failure = new Error('no browser');
    await withFakeElectron({ openExternal: () => Promise.reject(failure) }, async fresh => {
        const errors = [];
        assert.doesNotThrow(() => fresh.openFeedbackForm({ error: (...args) => errors.push(args) }));
        await flush();
        assert.equal(errors.length, 1);
        assert.equal(errors[0][1], failure);
    });
});

test('openFeedbackForm logs a synchronous throw from openExternal and does not throw', async () => {
    const failure = new Error('sync failure');
    await withFakeElectron(
        {
            openExternal: () => {
                throw failure;
            }
        },
        async fresh => {
            const errors = [];
            assert.doesNotThrow(() => fresh.openFeedbackForm({ error: (...args) => errors.push(args) }));
            assert.equal(errors.length, 1);
            assert.equal(errors[0][1], failure);
        }
    );
});

test('openFeedbackForm works when openExternal returns a non-promise value', async () => {
    const opened = [];
    await withFakeElectron({ openExternal: url => void opened.push(url) }, async fresh => {
        const errors = [];
        fresh.openFeedbackForm({ error: (...args) => errors.push(args) });
        await flush();
        assert.equal(opened.length, 1);
        assert.deepEqual(errors, []);
    });
});
