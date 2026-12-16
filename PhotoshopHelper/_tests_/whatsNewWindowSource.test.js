'use strict';

// These Electron UI/main files cannot be loaded in plain Node, so their security and wiring invariants are verified statically.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { ALLOWED_SPECTRE_CLASSES } = require('../feedback/html-sanitizer');

const rootDir = path.join(__dirname, '..');
const feedbackDir = path.join(rootDir, 'feedback');
const readFeedback = name => fs.readFileSync(path.join(feedbackDir, name), 'utf8');

function stripJsComments(source) {
    let out = '';
    let i = 0;
    while (i < source.length) {
        const ch = source[i];
        const next = source[i + 1];
        if (ch === '"' || ch === "'" || ch === '`') {
            let j = i + 1;
            while (j < source.length && source[j] !== ch) {
                if (source[j] === '\\') j++;
                j++;
            }
            out += source.slice(i, j + 1);
            i = j + 1;
        } else if (ch === '/' && next === '/') {
            while (i < source.length && source[i] !== '\n') i++;
        } else if (ch === '/' && next === '*') {
            const end = source.indexOf('*/', i + 2);
            i = end === -1 ? source.length : end + 2;
        } else {
            out += ch;
            i++;
        }
    }
    return out;
}

test('whats-new.html enforces strict CSP without unsafe-inline, inline scripts, inline styles, or network URLs', () => {
    const html = readFeedback('whats-new.html');
    assert.ok(!html.includes('http://'), 'contains http://');
    assert.ok(!html.includes('https://'), 'contains https://');
    assert.ok(!/<style\b/i.test(html), 'contains inline <style>');
    assert.ok(!/\sstyle\s*=/i.test(html), 'contains inline style attribute');
    assert.ok(!/unsafe-inline/i.test(html), 'CSP must not allow unsafe-inline');

    const meta = /<meta\b[^>]*http-equiv\s*=\s*["']Content-Security-Policy["'][^>]*>/i.exec(html);
    assert.ok(meta, 'no Content-Security-Policy meta tag');
    const content = /content\s*=\s*"([^"]*)"/i.exec(meta[0]);
    assert.ok(content, 'missing CSP content');
    assert.equal(
        content[1].trim(),
        "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' whats-new-media:"
    );

    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.equal(scripts.length, 1);
    assert.match(scripts[0][0], /src="whats-new-renderer\.js"/);
    assert.equal(scripts[0][1].trim(), '', 'script tag must not have inline code');

    const links = [...html.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]);
    assert.ok(links.length > 0);
    for (const link of links) {
        const href = /href="([^"]+)"/.exec(link);
        assert.ok(href && fs.existsSync(path.join(feedbackDir, href[1])), `missing local stylesheet: ${link}`);
    }

    assert.match(html, /<input type="checkbox" id="dont-open"/);
    assert.match(html, /Don't open this window automatically/);
    assert.ok(!html.includes('about-accordion'));
    assert.match(html, /class="modal modal-lg" id="lightbox"/);
    assert.match(html, /class="modal-overlay"/);
});

test('whats-new-renderer.js never uses innerHTML/timers and handles carousel, lightbox, Esc, and lazy loading', () => {
    const code = stripJsComments(readFeedback('whats-new-renderer.js'));
    assert.ok(!/\binnerHTML\b/.test(code), 'uses innerHTML');
    assert.ok(!/\bouterHTML\b/.test(code), 'uses outerHTML');
    assert.ok(!/\binsertAdjacentHTML\b/.test(code), 'uses insertAdjacentHTML');
    assert.ok(!/document\s*\.\s*write/.test(code), 'uses document.write');
    assert.ok(!/\bsetTimeout\b/.test(code), 'uses setTimeout');
    assert.ok(!/\bsetInterval\b/.test(code), 'uses setInterval');

    assert.match(code, /openExternalLink/);
    assert.match(code, /loadMore/);
    assert.match(code, /whats-new-carousel-nav/);
    assert.match(code, /whats-new-carousel-dots/);
    assert.match(code, /classList\.add\('active'\)/);
    assert.match(code, /closeLightbox/);
    assert.match(code, /event\.key === 'Escape'/);
    assert.match(code, /setDontOpenAutomatically/);
});

test('whats-new-renderer.js mirrors ALLOWED_SPECTRE_CLASSES, auto-applies table/divider, and uses h4 card title', () => {
    const code = stripJsComments(readFeedback('whats-new-renderer.js'));

    const setMatch = /const\s+ALLOWED_SPECTRE_CLASSES\s*=\s*new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)\s*;/.exec(code);
    assert.ok(setMatch, 'ALLOWED_SPECTRE_CLASSES Set declaration not found in whats-new-renderer.js');
    assert.match(
        setMatch[1],
        /^(?:\s*'[^']+'\s*,?)*$/,
        'ALLOWED_SPECTRE_CLASSES in whats-new-renderer.js must only contain static string literals'
    );
    const rendererClasses = new Set([...setMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
    assert.deepEqual(rendererClasses, ALLOWED_SPECTRE_CLASSES);

    assert.match(code, /function\s+filterAllowedClasses\s*\(/);
    assert.match(code, /filterAllowedClasses\(\s*node\.getAttribute\(\s*'class'\s*\)\s*\)/);
    assert.match(code, /if\s*\(\s*tag\s*!==\s*'br'\s*\)/);
    assert.match(code, /tag\s*===\s*'table'\s*&&\s*!finalClasses\.includes\(\s*'table'\s*\)/);
    assert.match(code, /finalClasses\.unshift\(\s*'table'\s*\)/);
    assert.match(code, /tag\s*===\s*'hr'\s*&&\s*!finalClasses\.includes\(\s*'divider'\s*\)/);
    assert.match(code, /finalClasses\.unshift\(\s*'divider'\s*\)/);
    assert.match(code, /finalClasses\.includes\(\s*'avatar'\s*\)/);
    assert.match(code, /sanitizeAvatarInitial\(\s*node\.getAttribute\(\s*'data-initial'\s*\)\s*\)/);
    assert.match(code, /sanitizeDividerContent\(\s*node\.getAttribute\(\s*'data-content'\s*\)\s*\)/);

    assert.match(code, /const\s+heading\s*=\s*document\.createElement\(\s*'h3'\s*\)\s*;\s*heading\.className\s*=\s*'h4 mb-2'\s*;/);
});

test('whats-new.css stays layout-only on Spectre.css with no custom colors, fonts, borders, or dark theme', () => {
    const rawCss = readFeedback('whats-new.css');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/http:\/\//i.test(rawCss), 'contains http://');
    assert.ok(!/https:\/\//i.test(rawCss), 'contains https://');
    assert.ok(!/@import/i.test(css), 'contains @import');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'contains a hex color');
    assert.ok(!/\b(rgb|rgba|hsl|hsla)\(/i.test(css), 'contains a color function');
    assert.ok(!/\b(color|background|font|border|border-color)\b/i.test(css), 'sets a color, font, or border property');
    assert.ok(!/@media\s*\(\s*prefers-color-scheme/i.test(css), 'has a dark theme of its own');
});

test('whats-new-preload.js exposes only the expected whatsNewBridge API', () => {
    const code = stripJsComments(readFeedback('whats-new-preload.js'));
    const expose = /exposeInMainWorld\(\s*'whatsNewBridge'\s*,\s*\{([\s\S]*)\}\s*\)\s*;/.exec(code);
    assert.ok(expose, 'exposeInMainWorld call not found');
    const keys = [...expose[1].matchAll(/^\s{4}(\w+)\s*:/gm)].map(m => m[1]);
    assert.deepEqual(keys, [
        'onInit',
        'loadMore',
        'openExternalLink',
        'openFeedback',
        'openGitHub',
        'openX',
        'close',
        'setDontOpenAutomatically'
    ]);
    assert.ok(!code.includes('http://'));
    assert.ok(!code.includes('https://'));
    assert.ok(!/exposeInMainWorld\([^)]*ipcRenderer\s*[,}]/.test(code));
});

test('whats-new-window.js keeps dev switch at 0, denies navigation/popups, validates IPC senders, and registers whats-new-media://', () => {
    const code = stripJsComments(readFeedback('whats-new-window.js'));
    assert.match(code, /const __whatsNewDevCheck = 0;/);
    assert.ok(!code.includes('alwaysOnTop'));
    assert.ok(!code.includes('setInterval'));
    assert.ok(!code.includes('setTimeout'));
    assert.ok(!code.includes('http://'));
    assert.ok(!code.includes('https://'));

    assert.match(code, /contextIsolation:\s*true/);
    assert.match(code, /nodeIntegration:\s*false/);
    assert.match(code, /setWindowOpenHandler\(\s*\(\s*\)\s*=>\s*\(\s*\{\s*action:\s*'deny'\s*\}\s*\)\s*\)/);
    assert.match(code, /on\(\s*'will-navigate'\s*,\s*event\s*=>\s*event\.preventDefault\(\)\s*\)/);
    assert.match(code, /registerSchemesAsPrivileged/);
    assert.match(code, /protocol\.handle\(\s*'whats-new-media'/);
    assert.match(code, /validateExternalHttpsUrl/);
    assert.match(code, /isLicenseActivationWindowOpen/);
    assert.match(code, /function setNewsSyncTrigger\(/);
    assert.match(code, /await newsSyncTrigger\(\)/);
    assert.match(code, /requireFreshSync/);
    assert.match(code, /syncResult\.status\s*===\s*'error'/);
    assert.match(code, /emptySyncOffline/);
    assert.match(code, /hasMore:\s*Boolean\(page\.hasMore\s*\|\|\s*emptySyncOffline\)/);
    assert.match(code, /offline:\s*Boolean\(page\.offline\s*\|\|\s*emptySyncOffline\)/);
    assert.ok(!/ipcMain\.on\([^)]*,\s*\(\s*event\s*,\s*\w+/.test(code), 'ipcMain.on handlers must not take arbitrary payloads');

    const preloadCode = readFeedback('whats-new-preload.js');
    for (const channel of [
        'whats-new-load-page',
        'whats-new-open-external',
        'whats-new-open-feedback',
        'whats-new-open-github',
        'whats-new-open-x',
        'whats-new-close',
        'whats-new-dont-open-on',
        'whats-new-dont-open-off'
    ]) {
        assert.ok(code.includes(`'${channel}'`), `window handler missing for ${channel}`);
        assert.ok(preloadCode.includes(`'${channel}'`), `preload sender missing for ${channel}`);
    }
});

test('main.js, config-paths.js, and license-activation.js wire news sync, protocol, activity ticks, and collision guard', () => {
    const mainCode = fs.readFileSync(path.join(rootDir, 'main.js'), 'utf8');
    assert.match(mainCode, /registerWhatsNewMediaScheme\(\)/);
    assert.match(mainCode, /registerWhatsNewMediaHandler\(\)/);
    assert.match(mainCode, /newsUpdater\.checkNow\(\)/);
    assert.match(mainCode, /setNewsSyncTrigger\(\(\)\s*=>\s*newsUpdater\.checkNow\(\)\)/);
    assert.match(mainCode, /onResult:\s*result\s*=>\s*\{\s*void onBackgroundNewsSyncComplete\(result\);\s*\}/);
    assert.match(mainCode, /getWhatsNewTrayLabel\(\)/);
    assert.match(mainCode, /openWhatsNewFromTray\(VERSION\)/);
    assert.match(mainCode, /createActivityTickDispatcher\(\{\s*trackUsage,\s*onUserActivity\s*\}\)/);
    assert.ok(!/\btrackUsage\s*\(/.test(mainCode), 'main.js must route all trackUsage calls through recordUserActivity');

    const configPathsCode = fs.readFileSync(path.join(rootDir, 'setup', 'config-paths.js'), 'utf8');
    assert.match(configPathsCode, /downloadedNewsPath:\s*path\.join\(userDataPath,\s*'news'\)/);
    assert.match(configPathsCode, /downloadedNewsPath:\s*null/);

    const licenseCode = fs.readFileSync(path.join(rootDir, 'setup', 'license-activation.js'), 'utf8');
    assert.match(licenseCode, /function isLicenseActivationWindowOpen\(\)/);
    assert.match(licenseCode, /isLicenseActivationWindowOpen/);
});
