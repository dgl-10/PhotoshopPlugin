'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const packageJson = require('../package.json');
const { parseVersion } = require('../feedback/whats-new-logic');
const { isAllowedImageFilename, sanitizePostHtml } = require('../feedback/html-sanitizer');
const {
    isValidPostId,
    extractDateFromPostId,
    validatePostMetadata,
    comparePostsNewestFirst,
    readPostsFromDir
} = require('../feedback/whats-new-content');
const { DEFAULT_MAX_TEXT_BYTES, DEFAULT_MAX_IMAGE_BYTES } = require('../feedback/news-updater');

const NEWS_DIR = path.join(__dirname, '..', 'news');

test('package.json has valid semver, boolean show-whats-new-on-update flag, and excludes !news/** from packaged builds', () => {
    assert.ok(parseVersion(packageJson.version), `expected valid semver version, got ${packageJson.version}`);
    assert.equal(typeof packageJson['show-whats-new-on-update'], 'boolean');
    assert.ok(Array.isArray(packageJson.build?.files));
    assert.ok(packageJson.build.files.includes('!news/**'));
    assert.ok(!packageJson.build.files.includes('news/**/*'));
});

test('PhotoshopHelper/news passes strict validation for all posts (1 or N) sorted newest-first', () => {
    assert.ok(fs.existsSync(NEWS_DIR));
    const subdirs = fs.readdirSync(NEWS_DIR, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);
    assert.ok(subdirs.length >= 1, 'expected at least 1 post folder in PhotoshopHelper/news');

    for (const postId of subdirs) {
        assert.ok(isValidPostId(postId), `post folder "${postId}" must use YYYY-MM-DD-<slug> format`);

        const postDir = path.join(NEWS_DIR, postId);
        const metaPath = path.join(postDir, 'post.json');
        const htmlPath = path.join(postDir, 'content.html');
        assert.ok(fs.existsSync(metaPath) && fs.statSync(metaPath).isFile(), `${postId}: missing post.json`);
        assert.ok(fs.existsSync(htmlPath) && fs.statSync(htmlPath).isFile(), `${postId}: missing content.html`);

        const metaStat = fs.statSync(metaPath);
        const htmlStat = fs.statSync(htmlPath);
        assert.ok(metaStat.size <= DEFAULT_MAX_TEXT_BYTES, `${postId}: post.json exceeds 512 KB`);
        assert.ok(htmlStat.size <= DEFAULT_MAX_TEXT_BYTES, `${postId}: content.html exceeds 512 KB`);

        const rawMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const meta = validatePostMetadata(rawMeta);
        assert.ok(meta, `${postId}: invalid post.json metadata`);
        assert.equal(
            meta.date,
            extractDateFromPostId(postId),
            `${postId}: post.json.date must match folder date prefix`
        );

        const entries = fs.readdirSync(postDir, { withFileTypes: true });
        const diskImages = new Set();
        for (const entry of entries) {
            if (entry.name === 'post.json' || entry.name === 'content.html') continue;
            assert.ok(entry.isFile(), `${postId}: unexpected non-file entry "${entry.name}"`);
            assert.ok(isAllowedImageFilename(entry.name), `${postId}: disallowed image/file "${entry.name}"`);
            const imgStat = fs.statSync(path.join(postDir, entry.name));
            assert.ok(imgStat.size <= DEFAULT_MAX_IMAGE_BYTES, `${postId}/${entry.name}: exceeds 5 MB`);
            diskImages.add(entry.name);
        }

        if (Array.isArray(meta.images)) {
            for (const imgName of meta.images) {
                assert.ok(diskImages.has(imgName), `${postId}: post.json.images entry "${imgName}" missing on disk`);
            }
        }

        const rawHtml = fs.readFileSync(htmlPath, 'utf8');
        const imgTagMatches = [...rawHtml.matchAll(/<img\b[^>]*>/gi)];
        for (const match of imgTagMatches) {
            const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[0]);
            const rawSrc = srcMatch ? (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '') : '';
            const normalizedSrc = rawSrc.trim().replace(/^\.\//, '');
            assert.ok(
                isAllowedImageFilename(normalizedSrc) && diskImages.has(normalizedSrc),
                `${postId}: inline <img src="${rawSrc}"> must reference an existing image in the post folder`
            );
        }

        const { html } = sanitizePostHtml(rawHtml, { postId, availableImages: diskImages });
        assert.ok(!/<script/i.test(html), `${postId}: script tag found after sanitization`);
    }

    const posts = readPostsFromDir(NEWS_DIR);
    assert.equal(posts.length, subdirs.length, 'every post folder must load cleanly');

    for (let i = 1; i < posts.length; i++) {
        assert.ok(
            comparePostsNewestFirst(posts[i - 1], posts[i]) <= 0 && posts[i - 1].date >= posts[i].date,
            `expected newest-first order: ${posts[i - 1].id} vs ${posts[i].id}`
        );
    }

    for (const post of posts) {
        assert.ok(!/<script/i.test(post.html), `script tag found in ${post.id}`);
        for (const img of post.images) {
            assert.match(img.url, /^whats-new-media:\/\/post\//);
        }
    }
});
