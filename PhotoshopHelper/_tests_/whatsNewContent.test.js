'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
    isValidPostId,
    validatePostMetadata,
    comparePostsNewestFirst,
    listPostImageFiles,
    resolveCarouselImages,
    listPostIdsInDir,
    readPostFromDir,
    readPostsFromDir,
    normalizeBaseText,
    resolveWhatsNewMediaPath
} = require('../feedback/whats-new-content');

function makeTempNews(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-wn-content-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function writePost(newsDir, id, meta, html, images = {}) {
    const dir = path.join(newsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'post.json'), JSON.stringify(meta, null, 2), 'utf8');
    fs.writeFileSync(path.join(dir, 'content.html'), html, 'utf8');
    for (const [name, buf] of Object.entries(images)) {
        fs.writeFileSync(path.join(dir, name), buf);
    }
    return dir;
}

test('validatePostMetadata accepts valid objects and rejects invalid fields or unsafe images', () => {
    assert.deepEqual(
        validatePostMetadata({ title: 'Hello', date: '2026-12-15', tag: 'Tip' }),
        { title: 'Hello', date: '2026-12-15', tag: 'Tip', tags: null, notify: true, images: null }
    );
    assert.deepEqual(
        validatePostMetadata({ title: 'Quiet', date: '2026-12-15', notify: false, images: ['b.png', 'a.jpg', 'b.png'] }),
        { title: 'Quiet', date: '2026-12-15', tag: null, tags: null, notify: false, images: ['b.png', 'a.jpg'] }
    );
    assert.deepEqual(
        validatePostMetadata({
            title: 'Multi-tag',
            date: '2026-12-15',
            tags: ['  MCP ', { text: 'Experimental', type: 'SECONDARY' }, { text: 'mcp' }, { text: 'Plain', type: null }]
        }),
        {
            title: 'Multi-tag',
            date: '2026-12-15',
            tag: null,
            tags: [
                { text: 'MCP', type: null },
                { text: 'Experimental', type: 'secondary' },
                { text: 'Plain', type: null }
            ],
            notify: true,
            images: null
        }
    );
    assert.equal(validatePostMetadata(null), null);
    assert.equal(validatePostMetadata({ title: '', date: '2026-12-15' }), null);
    assert.equal(validatePostMetadata({ title: 'Bad date', date: '2026-13-40' }), null);
    assert.equal(validatePostMetadata({ title: 'Bad img', date: '2026-12-15', images: ['../evil.png'] }), null);
    assert.equal(validatePostMetadata({ title: 'Bad ext', date: '2026-12-15', images: ['evil.svg'] }), null);
    assert.equal(validatePostMetadata({ title: 'Bad tags type', date: '2026-12-15', tags: 'Release' }), null);
    assert.equal(validatePostMetadata({ title: 'Empty tag entry', date: '2026-12-15', tags: ['   '] }), null);
    assert.equal(validatePostMetadata({ title: 'Bad tag color', date: '2026-12-15', tags: [{ text: 'Bug', type: 'rainbow' }] }), null);
    assert.equal(validatePostMetadata({ title: 'String notify false', date: '2026-12-15', notify: 'false' }), null);
    assert.equal(validatePostMetadata({ title: 'String notify true', date: '2026-12-15', notify: 'true' }), null);
    assert.equal(validatePostMetadata({ title: 'Numeric notify', date: '2026-12-15', notify: 0 }), null);
});

test('readPostsFromDir sorts newest-first by date and folder ID', t => {
    const dir = makeTempNews(t);
    writePost(dir, '2026-12-01-first', { title: 'First', date: '2026-12-01' }, '<p>1</p>');
    writePost(dir, '2026-12-15-a', { title: 'Dec 15 A', date: '2026-12-15' }, '<p>2a</p>');
    writePost(dir, '2026-12-15-b', { title: 'Dec 15 B', date: '2026-12-15' }, '<p>2b</p>');
    writePost(dir, '2026-12-20-latest', { title: 'Latest', date: '2026-12-20' }, '<p>3</p>');

    const posts = readPostsFromDir(dir);
    assert.deepEqual(posts.map(p => p.id), [
        '2026-12-20-latest',
        '2026-12-15-b',
        '2026-12-15-a',
        '2026-12-01-first'
    ]);
});

test('auto-discovers images alphabetically, excluding inline img tags while keeping explicit post.json.images order', t => {
    const dir = makeTempNews(t);
    const autoDir = writePost(
        dir,
        '2026-12-15-auto',
        { title: 'Auto', date: '2026-12-15' },
        '<p>Look below:</p><img src="./inline_middle.webp" alt="Inline" />',
        {
            'z_last.gif': 'gif',
            'a_first.png': 'png',
            'inline_middle.webp': 'webp',
            'ignored.txt': 'txt'
        }
    );

    const autoPost = readPostFromDir(autoDir, '2026-12-15-auto');
    assert.deepEqual(listPostImageFiles(autoDir), ['a_first.png', 'inline_middle.webp', 'z_last.gif']);
    assert.match(autoPost.html, /src="whats-new-media:\/\/post\/2026-12-15-auto\/inline_middle\.webp"/);
    assert.deepEqual(autoPost.images, [
        { filename: 'a_first.png', url: 'whats-new-media://post/2026-12-15-auto/a_first.png' },
        { filename: 'z_last.gif', url: 'whats-new-media://post/2026-12-15-auto/z_last.gif' }
    ]);

    const explicitDir = writePost(
        dir,
        '2026-12-16-explicit',
        { title: 'Explicit', date: '2026-12-16', images: ['z.jpg', 'a.png'] },
        '<p>Explicit order</p>',
        { 'a.png': 'png', 'm.png': 'png', 'z.jpg': 'jpg' }
    );
    const explicitPost = readPostFromDir(explicitDir, '2026-12-16-explicit');
    assert.deepEqual(explicitPost.images.map(i => i.filename), ['z.jpg', 'a.png']);

    const suppressed = resolveCarouselImages({
        postId: '2026-12-16-explicit',
        explicitImages: [],
        discoveredImages: ['a.png'],
        inlineImages: []
    });
    assert.deepEqual(suppressed, []);
});

test('resolveWhatsNewMediaPath serves safe images and blocks path traversal and symlinks', t => {
    const root = makeTempNews(t);
    const downloadedNewsDir = path.join(root, 'downloaded');
    const bundledNewsDir = path.join(root, 'bundled');
    writePost(downloadedNewsDir, '2026-12-15-post', { title: 'D', date: '2026-12-15' }, '<p>D</p>', {
        'shot.png': 'downloaded-png'
    });
    writePost(bundledNewsDir, '2026-12-15-post', { title: 'B', date: '2026-12-15' }, '<p>B</p>', {
        'shot.png': 'bundled-png',
        'fallback.jpg': 'bundled-jpg'
    });

    // Downloaded directory takes precedence over bundled
    const fromDownloaded = resolveWhatsNewMediaPath(
        'whats-new-media://post/2026-12-15-post/shot.png',
        { downloadedNewsDir, bundledNewsDir }
    );
    assert.equal(fromDownloaded.mimeType, 'image/png');
    assert.equal(fs.readFileSync(fromDownloaded.filePath, 'utf8'), 'downloaded-png');

    // Bundled fallback works for files only in bundled
    const fromBundled = resolveWhatsNewMediaPath(
        'whats-new-media://post/2026-12-15-post/fallback.jpg',
        { downloadedNewsDir, bundledNewsDir }
    );
    assert.equal(fromBundled.mimeType, 'image/jpeg');
    assert.equal(fs.readFileSync(fromBundled.filePath, 'utf8'), 'bundled-jpg');

    // Unsafe / traversal / non-image URLs are blocked
    const rejected = [
        'http://post/2026-12-15-post/shot.png',
        'whats-new-media://other/2026-12-15-post/shot.png',
        'whats-new-media://post/..%2fsecret/shot.png',
        'whats-new-media://post/2026-12-15-post/..%2fpost.json',
        'whats-new-media://post/2026-12-15-post/post.json',
        'whats-new-media://post/2026-12-15-post/shot.png?v=1',
        'whats-new-media://post/2026-12-15-post/missing.png'
    ];
    for (const url of rejected) {
        assert.equal(
            resolveWhatsNewMediaPath(url, { downloadedNewsDir, bundledNewsDir }),
            null,
            `expected rejection for ${url}`
        );
    }

    // Symlink escaping news root must be blocked when OS allows symlink creation
    const outsideSecret = path.join(root, 'secret.png');
    fs.writeFileSync(outsideSecret, 'secret');
    const symlinkPath = path.join(downloadedNewsDir, '2026-12-15-post', 'escape.png');
    try {
        fs.symlinkSync(outsideSecret, symlinkPath);
        assert.equal(
            resolveWhatsNewMediaPath('whats-new-media://post/2026-12-15-post/escape.png', { downloadedNewsDir, bundledNewsDir }),
            null
        );
    } catch {
        // Symlink creation may require elevation on Windows; ignore if unsupported.
    }
});

test('normalizeBaseText creates a defensive clone', () => {
    const base = { heading: 'About', paragraphs: ['One'] };
    const cloned = normalizeBaseText(base);
    cloned.paragraphs.push('Two');
    assert.deepEqual(base.paragraphs, ['One']);
    assert.deepEqual(normalizeBaseText(null), { heading: '', paragraphs: [] });
});

test('comparePostsNewestFirst places dated entries before undated entries', () => {
    const list = [{ id: 'undated-post' }, { id: '2026-12-10-dated', date: '2026-12-10' }];
    list.sort(comparePostsNewestFirst);
    assert.equal(list[0].id, '2026-12-10-dated');
});

test('isValidPostId requires a valid YYYY-MM-DD- prefix and reader ignores undated folders', t => {
    assert.equal(isValidPostId('2026-12-15-release-1-4-0'), true);
    assert.equal(isValidPostId('undated-post'), false);
    assert.equal(isValidPostId('2026-12-15'), false);
    assert.equal(isValidPostId('2026-12-15-'), false);
    assert.equal(isValidPostId('2026-02-30-bad-date'), false);
    assert.equal(isValidPostId('../2026-12-15-escape'), false);

    const dir = makeTempNews(t);
    writePost(dir, 'undated-folder', { title: 'Undated', date: '2026-12-20' }, '<p>Ignored</p>');
    writePost(dir, '2026-02-30-bad-calendar', { title: 'Bad date', date: '2026-12-20' }, '<p>Ignored</p>');
    writePost(dir, '2026-12-15-valid', { title: 'Valid', date: '2026-12-15' }, '<p>Kept</p>');

    assert.deepEqual(listPostIdsInDir(dir), ['2026-12-15-valid']);
    assert.equal(readPostFromDir(path.join(dir, 'undated-folder'), 'undated-folder'), null);
    assert.deepEqual(readPostsFromDir(dir).map(p => p.id), ['2026-12-15-valid']);
});

test('readPostFromDir rejects a post whose post.json.date mismatches its YYYY-MM-DD- folder prefix', t => {
    const dir = makeTempNews(t);
    const mismatchDir = writePost(
        dir,
        '2026-12-15-mismatch',
        { title: 'Mismatch', date: '2026-12-16' },
        '<p>Mismatch</p>'
    );
    writePost(
        dir,
        '2026-12-14-valid',
        { title: 'Valid', date: '2026-12-14' },
        '<p>Valid</p>'
    );

    const warnings = [];
    const rejected = readPostFromDir(mismatchDir, '2026-12-15-mismatch', {
        logger: { warn: msg => warnings.push(msg) }
    });
    assert.equal(rejected, null);
    assert.ok(warnings.some(w => /does not match folder date/.test(w)));
    assert.deepEqual(readPostsFromDir(dir).map(p => p.id), ['2026-12-14-valid']);
});
