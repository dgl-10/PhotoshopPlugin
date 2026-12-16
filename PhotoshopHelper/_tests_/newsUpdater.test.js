'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
    createNewsUpdater,
    syncNews,
    loadNewsPage,
    getMergedCatalogEntries,
    readAvailableLocalPosts,
    computeGitBlobSha,
    extractNewsPostsFromTree
} = require('../feedback/news-updater');
const { listPostIdsInDir, readPostsFromDir } = require('../feedback/whats-new-content');

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

function makeTempDirs(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-news-updater-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const userDataPath = path.join(root, 'userData');
    const bundledNewsDir = path.join(root, 'bundled-news');
    fs.mkdirSync(userDataPath, { recursive: true });
    fs.mkdirSync(bundledNewsDir, { recursive: true });
    return {
        root,
        bundledNewsDir,
        paths: {
            downloadedNewsPath: path.join(userDataPath, 'news'),
            userDataPath
        }
    };
}

function makePostSpec(id, date, { title = `Title ${id}`, tag = 'Update', notify = true, images = {} } = {}) {
    const postJson = JSON.stringify({ title, date, tag, notify });
    const contentHtml = `<p>Body of ${id}</p>`;
    const files = {
        'post.json': { content: postJson, sha: computeGitBlobSha(postJson) },
        'content.html': { content: contentHtml, sha: computeGitBlobSha(contentHtml) }
    };
    for (const [imgName, imgSpec] of Object.entries(images)) {
        const buf = Buffer.isBuffer(imgSpec.content) ? imgSpec.content : Buffer.from(String(imgSpec.content || 'img'));
        files[imgName] = { content: buf, sha: imgSpec.sha || computeGitBlobSha(buf) };
    }
    return { id, date, files };
}

function writeBundledPost(bundledNewsDir, id, date, { title = `Bundled ${id}`, tag = 'Bundled', notify = false, images = {} } = {}) {
    const dir = path.join(bundledNewsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'post.json'), JSON.stringify({ title, date, tag, notify }), 'utf8');
    fs.writeFileSync(path.join(dir, 'content.html'), `<p>Bundled body of ${id}</p>`, 'utf8');
    for (const [name, content] of Object.entries(images)) {
        fs.writeFileSync(path.join(dir, name), content);
    }
}

function makeRemoteFixture(specs) {
    const tree = [];
    const fileMap = new Map();
    for (const spec of specs) {
        for (const [name, meta] of Object.entries(spec.files)) {
            const rel = `${spec.id}/${name}`;
            tree.push({
                path: `PhotoshopHelper/news/${rel}`,
                type: 'blob',
                sha: meta.sha,
                size: Buffer.byteLength(meta.content)
            });
            fileMap.set(rel, meta.content);
        }
    }
    return {
        treeJson: JSON.stringify({ sha: 'tree-sha', truncated: false, tree }),
        fileMap
    };
}

function makeFetch(fixture, { calls = [], fileCalls = [], status = 200, failPaths = new Set() } = {}) {
    return async url => {
        calls.push(url);
        if (url.includes('trees')) {
            return {
                ok: status >= 200 && status < 300,
                status,
                headers: new Map(),
                arrayBuffer: async () => Buffer.from(fixture.treeJson, 'utf8')
            };
        }

        fileCalls.push(url);
        const marker = '/news/';
        const idx = url.indexOf(marker);
        const rel = idx === -1 ? '' : decodeURIComponent(url.slice(idx + marker.length));
        if (failPaths.has(rel) || !fixture.fileMap.has(rel)) {
            return {
                ok: false,
                status: 404,
                headers: new Map(),
                arrayBuffer: async () => Buffer.from('Not Found', 'utf8')
            };
        }
        const buf = Buffer.isBuffer(fixture.fileMap.get(rel))
            ? fixture.fileMap.get(rel)
            : Buffer.from(String(fixture.fileMap.get(rel)), 'utf8');
        return {
            ok: true,
            status: 200,
            headers: new Map([['content-length', String(buf.length)]]),
            arrayBuffer: async () => buf
        };
    };
}

test('extractNewsPostsFromTree parses complete posts, sorts newest-first, and skips incomplete ones', () => {
    const tree = [
        { path: 'PhotoshopHelper/news/2026-12-01-old/post.json', type: 'blob', sha: 's1' },
        { path: 'PhotoshopHelper/news/2026-12-01-old/content.html', type: 'blob', sha: 's2' },
        { path: 'PhotoshopHelper/news/2026-12-10-mid/post.json', type: 'blob', sha: 's3' },
        { path: 'PhotoshopHelper/news/2026-12-10-mid/content.html', type: 'blob', sha: 's4' },
        { path: 'PhotoshopHelper/news/2026-12-10-mid/shot.png', type: 'blob', sha: 's5' },
        { path: 'PhotoshopHelper/news/2026-12-10-mid/notes.txt', type: 'blob', sha: 's6' },
        { path: 'PhotoshopHelper/news/2026-12-20-incomplete/post.json', type: 'blob', sha: 's7' },
        { path: 'PhotoshopHelper/news/.gitkeep', type: 'blob', sha: 's8' },
        { path: 'PhotoshopHelper/other/file.json', type: 'blob', sha: 's9' }
    ];
    const posts = extractNewsPostsFromTree(tree);
    assert.deepEqual(posts.map(p => p.id), ['2026-12-10-mid', '2026-12-01-old']);
    assert.deepEqual(Object.keys(posts[0].files).sort(), ['content.html', 'post.json', 'shot.png']);
});

test('extractNewsPostsFromTree rejects non-array tree and path traversal attempts while skipping non-matching folder names', () => {
    assert.throws(() => extractNewsPostsFromTree(null), /Invalid GitHub tree/);
    assert.throws(
        () => extractNewsPostsFromTree([{ path: 'PhotoshopHelper/news/../escape/post.json', type: 'blob', sha: 'a' }]),
        /unsafe path/
    );
    assert.throws(
        () => extractNewsPostsFromTree([{ path: 'PhotoshopHelper/news/bad\\post/post.json', type: 'blob', sha: 'a' }]),
        /unsafe path/
    );

    const tree = [
        { path: 'PhotoshopHelper/news/-bad-id/post.json', type: 'blob', sha: 'a' },
        { path: 'PhotoshopHelper/news/-bad-id/content.html', type: 'blob', sha: 'b' },
        { path: 'PhotoshopHelper/news/2026-12-20 my draft/post.json', type: 'blob', sha: 'c' },
        { path: 'PhotoshopHelper/news/2026-12-20 my draft/content.html', type: 'blob', sha: 'd' },
        { path: 'PhotoshopHelper/news/2026-12-19-ok/post.json', type: 'blob', sha: 'e' },
        { path: 'PhotoshopHelper/news/2026-12-19-ok/content.html', type: 'blob', sha: 'f' }
    ];
    assert.deepEqual(extractNewsPostsFromTree(tree).map(p => p.id), ['2026-12-19-ok']);
});

test('extractNewsPostsFromTree ignores undated folders and invalid calendar date prefixes', () => {
    const tree = [
        { path: 'PhotoshopHelper/news/undated-folder/post.json', type: 'blob', sha: 's1' },
        { path: 'PhotoshopHelper/news/undated-folder/content.html', type: 'blob', sha: 's2' },
        { path: 'PhotoshopHelper/news/2026-02-30-bad-calendar/post.json', type: 'blob', sha: 's3' },
        { path: 'PhotoshopHelper/news/2026-02-30-bad-calendar/content.html', type: 'blob', sha: 's4' },
        { path: 'PhotoshopHelper/news/2026-12-15-/post.json', type: 'blob', sha: 's5' },
        { path: 'PhotoshopHelper/news/2026-12-15-/content.html', type: 'blob', sha: 's6' },
        { path: 'PhotoshopHelper/news/2026-12-15-valid-post/post.json', type: 'blob', sha: 's7' },
        { path: 'PhotoshopHelper/news/2026-12-15-valid-post/content.html', type: 'blob', sha: 's8' }
    ];
    const posts = extractNewsPostsFromTree(tree);
    assert.deepEqual(posts.map(p => p.id), ['2026-12-15-valid-post']);
});

test('syncNews downloads ONLY top 3 newest posts eagerly and saves full catalog', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    const specs = [
        makePostSpec('2026-12-01-p1', '2026-12-01'),
        makePostSpec('2026-12-02-p2', '2026-12-02'),
        makePostSpec('2026-12-03-p3', '2026-12-03'),
        makePostSpec('2026-12-04-p4', '2026-12-04'),
        makePostSpec('2026-12-05-p5', '2026-12-05'),
        makePostSpec('2026-12-06-p6', '2026-12-06', { images: { 'hero.png': { content: 'PNG' } } })
    ];
    const fixture = makeRemoteFixture(specs);
    const fileCalls = [];

    const result = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture, { fileCalls }),
        paths,
        logger: silentLogger
    });

    assert.equal(result.status, 'updated');
    assert.equal(result.totalPosts, 6);
    assert.equal(result.downloadedFiles, 7); // 3 posts * 2 files + 1 image

    // Only top 3 folders exist locally after sync.
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-06-p6', 'hero.png')));
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-05-p5', 'post.json')));
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-04-p4', 'post.json')));
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-03-p3')), false);
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-01-p1')), false);

    // Page 0 loads immediately with 0 network calls.
    const page0Calls = [];
    const page0 = await loadNewsPage({
        offset: 0,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture, { fileCalls: page0Calls }),
        logger: silentLogger
    });
    assert.equal(page0Calls.length, 0);
    assert.deepEqual(page0.posts.map(p => p.id), ['2026-12-06-p6', '2026-12-05-p5', '2026-12-04-p4']);
    assert.equal(page0.hasMore, true);
    assert.equal(page0.offline, false);
});

test('SHA-based incremental cache downloads 0 bytes on unchanged checks and only changed files on edit', async t => {
    const { paths } = makeTempDirs(t);
    const specs = [
        makePostSpec('2026-12-06-p1', '2026-12-06', {
            images: {
                'a.png': { content: 'IMG-A-v1' },
                'b.png': { content: 'IMG-B-v1' }
            }
        }),
        makePostSpec('2026-12-05-p2', '2026-12-05')
    ];

    // First sync
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: silentLogger
    });

    // Second sync with identical SHAs: 0 file downloads
    const secondFileCalls = [];
    const second = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs), { fileCalls: secondFileCalls }),
        paths,
        logger: silentLogger
    });
    assert.equal(second.status, 'unchanged');
    assert.equal(second.downloadedFiles, 0);
    assert.equal(second.downloadedBytes, 0);
    assert.equal(secondFileCalls.length, 0);

    // Update only b.png in p1
    const imgBV2 = Buffer.from('IMG-B-v2');
    specs[0].files['b.png'] = { content: imgBV2, sha: computeGitBlobSha(imgBV2) };
    const thirdFileCalls = [];
    const third = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs), { fileCalls: thirdFileCalls }),
        paths,
        logger: silentLogger
    });
    assert.equal(third.status, 'updated');
    assert.equal(third.downloadedFiles, 1);
    assert.equal(thirdFileCalls.length, 1);
    assert.match(thirdFileCalls[0], /2026-12-06-p1\/b\.png$/);
    assert.equal(
        fs.readFileSync(path.join(paths.downloadedNewsPath, '2026-12-06-p1', 'b.png'), 'utf8'),
        'IMG-B-v2'
    );
});

test('loadNewsPage lazy-loads older batches on demand and handles offline gracefully', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    const specs = [
        makePostSpec('2026-12-05-p5', '2026-12-05'),
        makePostSpec('2026-12-04-p4', '2026-12-04'),
        makePostSpec('2026-12-03-p3', '2026-12-03'),
        makePostSpec('2026-12-02-p2', '2026-12-02'),
        makePostSpec('2026-12-01-p1', '2026-12-01')
    ];
    const fixture = makeRemoteFixture(specs);

    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture),
        paths,
        logger: silentLogger
    });

    // Offline attempt on page 1 (offset 3): returns offline: true, hasMore: true, does not throw.
    const offlinePage = await loadNewsPage({
        offset: 3,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: async () => { throw new Error('ENETUNREACH'); },
        logger: silentLogger
    });
    assert.equal(offlinePage.offline, true);
    assert.equal(offlinePage.hasMore, true);
    assert.deepEqual(offlinePage.posts, []);

    // Retry online: downloads remaining 2 posts on demand and returns hasMore: false.
    const onlineCalls = [];
    const onlinePage = await loadNewsPage({
        offset: 3,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture, { fileCalls: onlineCalls }),
        logger: silentLogger
    });
    assert.equal(onlinePage.offline, false);
    assert.equal(onlinePage.hasMore, false);
    assert.deepEqual(onlinePage.posts.map(p => p.id), ['2026-12-02-p2', '2026-12-01-p1']);
    assert.equal(onlineCalls.length, 4); // 2 posts * 2 files
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-01-p1', 'post.json')));
});

test('syncNews rejects non-HTTPS URLs, truncated trees, oversized files, and preserves prior cache on failure', async t => {
    const { paths } = makeTempDirs(t);
    const initialSpecs = [makePostSpec('2026-12-05-p1', '2026-12-05')];
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(initialSpecs)),
        paths,
        logger: silentLogger
    });

    // Non-HTTPS rejected
    const httpUpdater = createNewsUpdater({
        treeUrl: 'http://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(initialSpecs)),
        paths,
        logger: silentLogger
    });
    const httpRes = await httpUpdater.checkNow();
    assert.equal(httpRes.status, 'error');
    assert.match(httpRes.error, /must use https/);

    // Truncated tree rejected without wiping existing cache
    const truncatedJson = JSON.stringify({ sha: 'x', truncated: true, tree: [] });
    const truncUpdater = createNewsUpdater({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch({ treeJson: truncatedJson, fileMap: new Map() }),
        paths,
        logger: silentLogger
    });
    const truncRes = await truncUpdater.checkNow();
    assert.equal(truncRes.status, 'error');
    assert.match(truncRes.error, /truncated/);
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-05-p1', 'post.json')));

    // Oversized image rejected
    const bigSpecs = [
        makePostSpec('2026-12-06-big', '2026-12-06', {
            images: { 'big.png': { content: Buffer.alloc(64, 1) } }
        })
    ];
    await assert.rejects(
        () => syncNews({
            treeUrl: 'https://api.github.test/trees/main',
            rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
            fetchImpl: makeFetch(makeRemoteFixture(bigSpecs)),
            paths,
            maxImageBytes: 32,
            logger: silentLogger
        }),
        /File too large/
    );
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-06-big')), false);

    // Development mode (downloadedNewsPath === null) skips download
    const devRes = await createNewsUpdater({
        paths: { downloadedNewsPath: null },
        fetchImpl: () => { throw new Error('must not fetch'); },
        logger: silentLogger
    }).checkNow();
    assert.equal(devRes.status, 'error');
    assert.match(devRes.error, /disabled in development/);
});

test('syncNews removes deleted remote posts and coalesces concurrent checkNow calls', async t => {
    const { paths } = makeTempDirs(t);
    const specs = [
        makePostSpec('2026-12-05-keep', '2026-12-05'),
        makePostSpec('2026-12-01-drop', '2026-12-01')
    ];
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: silentLogger
    });
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-01-drop')));

    const calls = [];
    const updater = createNewsUpdater({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture([specs[0]]), { calls }),
        paths,
        logger: silentLogger
    });

    const [a, b] = await Promise.all([updater.checkNow(), updater.checkNow()]);
    assert.equal(a, b);
    assert.equal(a.status, 'updated');
    assert.equal(calls.filter(u => u.includes('trees')).length, 1);
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-01-drop')), false);
});

test('loadNewsPage keeps healthy bundled posts visible on partial failure and retries from firstFailedOffset without skipping', async t => {
    // Case (a): post 3 fails offline while posts 4 and 5 are bundled -> returns [4, 5], nextOffset: 3, then Retry loads [3, 4, 5].
    const ctxA = makeTempDirs(t);
    const specsA = [
        makePostSpec('2026-12-06-p0', '2026-12-06'),
        makePostSpec('2026-12-05-p1', '2026-12-05'),
        makePostSpec('2026-12-04-p2', '2026-12-04'),
        makePostSpec('2026-12-03-p3', '2026-12-03'),
        makePostSpec('2026-12-02-p4', '2026-12-02'),
        makePostSpec('2026-12-01-p5', '2026-12-01')
    ];
    writeBundledPost(ctxA.bundledNewsDir, '2026-12-02-p4', '2026-12-02');
    writeBundledPost(ctxA.bundledNewsDir, '2026-12-01-p5', '2026-12-01');
    const fixtureA = makeRemoteFixture(specsA);

    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixtureA),
        paths: ctxA.paths,
        logger: silentLogger
    });

    const partialA = await loadNewsPage({
        offset: 3,
        limit: 3,
        paths: ctxA.paths,
        bundledNewsDir: ctxA.bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: async () => { throw new Error('offline'); },
        logger: silentLogger
    });
    assert.deepEqual(partialA.posts.map(p => p.id), ['2026-12-02-p4', '2026-12-01-p5']);
    assert.equal(partialA.nextOffset, 3);
    assert.equal(partialA.hasMore, true);
    assert.equal(partialA.offline, true);

    const retryA = await loadNewsPage({
        offset: partialA.nextOffset,
        limit: 3,
        paths: ctxA.paths,
        bundledNewsDir: ctxA.bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixtureA),
        logger: silentLogger
    });
    assert.deepEqual(retryA.posts.map(p => p.id), ['2026-12-03-p3', '2026-12-02-p4', '2026-12-01-p5']);
    assert.equal(retryA.nextOffset, 6);
    assert.equal(retryA.hasMore, false);
    assert.equal(retryA.offline, false);

    // Case (b): post 3 succeeds, post 4 fails offline, post 5 is bundled -> returns [post3, post5], nextOffset: 4, then Retry loads [post4, post5].
    const ctxB = makeTempDirs(t);
    writeBundledPost(ctxB.bundledNewsDir, '2026-12-01-p5', '2026-12-01');
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixtureA),
        paths: ctxB.paths,
        logger: silentLogger
    });

    const failPost4 = new Set(['2026-12-02-p4/post.json', '2026-12-02-p4/content.html']);
    const partialB = await loadNewsPage({
        offset: 3,
        limit: 3,
        paths: ctxB.paths,
        bundledNewsDir: ctxB.bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixtureA, { failPaths: failPost4 }),
        logger: silentLogger
    });
    assert.deepEqual(partialB.posts.map(p => p.id), ['2026-12-03-p3', '2026-12-01-p5']);
    assert.equal(partialB.nextOffset, 4);
    assert.equal(partialB.hasMore, true);
    assert.equal(partialB.offline, true);

    const retryB = await loadNewsPage({
        offset: partialB.nextOffset,
        limit: 3,
        paths: ctxB.paths,
        bundledNewsDir: ctxB.bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixtureA),
        logger: silentLogger
    });
    assert.deepEqual(retryB.posts.map(p => p.id), ['2026-12-02-p4', '2026-12-01-p5']);
    assert.equal(retryB.nextOffset, 6);
    assert.equal(retryB.hasMore, false);
    assert.equal(retryB.offline, false);
});

test('syncNews updates catalog on file additions to uncached post #4 and removes deleted images from cached post #4', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    const specs = [
        makePostSpec('2026-12-06-p1', '2026-12-06'),
        makePostSpec('2026-12-05-p2', '2026-12-05'),
        makePostSpec('2026-12-04-p3', '2026-12-04'),
        makePostSpec('2026-12-03-p4', '2026-12-03', {
            images: { 'initial.png': { content: 'INIT-PNG' } }
        })
    ];

    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: silentLogger
    });
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-03-p4')), false);

    // Add an image to uncached post #4: syncNews must detect entry.files change and update catalog.json.
    const addedBuf = Buffer.from('ADDED-PNG');
    specs[3].files['added.png'] = { content: addedBuf, sha: computeGitBlobSha(addedBuf) };
    const addSync = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: silentLogger
    });
    assert.equal(addSync.status, 'updated');

    const pageAfterAdd = await loadNewsPage({
        offset: 3,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        logger: silentLogger
    });
    assert.deepEqual(pageAfterAdd.posts[0].images.map(i => i.filename), ['added.png', 'initial.png']);
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-03-p4', 'added.png')));

    // Now delete initial.png from already-cached post #4: syncNews must invalidate stale cache and remove deleted file.
    delete specs[3].files['initial.png'];
    const delSync = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: silentLogger
    });
    assert.equal(delSync.status, 'updated');
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-03-p4', 'initial.png')), false);

    const pageAfterDelete = await loadNewsPage({
        offset: 3,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        logger: silentLogger
    });
    assert.deepEqual(pageAfterDelete.posts[0].images.map(i => i.filename), ['added.png']);
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-03-p4', 'initial.png')), false);
});

test('computeGitBlobSha matches Git blob SHA-1 and syncNews rejects stale CDN bytes on SHA mismatch', async t => {
    assert.equal(computeGitBlobSha(Buffer.alloc(0)), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    assert.equal(computeGitBlobSha('hello'), 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0');

    const { paths } = makeTempDirs(t);
    const v1Html = '<p>Version 1</p>';
    const v2Html = '<p>Version 2</p>';
    const specs = [
        makePostSpec('2026-12-06-p1', '2026-12-06'),
        makePostSpec('2026-12-05-p2', '2026-12-05')
    ];
    specs[0].files['content.html'] = { content: v1Html, sha: computeGitBlobSha(v1Html) };
    const oldSha = specs[0].files['content.html'].sha;

    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: silentLogger
    });

    // Simulate Raw CDN lag: tree has v2 SHA, but Raw still returns v1 bytes.
    const newSha = computeGitBlobSha(v2Html);
    const lagSpecs = [
        {
            ...specs[0],
            files: {
                ...specs[0].files,
                'content.html': { content: v1Html, sha: newSha }
            }
        },
        specs[1]
    ];
    const warnings = [];
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(lagSpecs)),
        paths,
        logger: { info() {}, warn: msg => warnings.push(msg), error() {}, debug() {} }
    });

    assert.ok(warnings.some(w => /SHA mismatch/.test(w)));
    assert.equal(
        fs.readFileSync(path.join(paths.downloadedNewsPath, '2026-12-06-p1', 'content.html'), 'utf8'),
        v1Html
    );
    const manifestAfterLag = JSON.parse(
        fs.readFileSync(path.join(paths.downloadedNewsPath, 'manifest.json'), 'utf8')
    );
    assert.equal(manifestAfterLag.posts['2026-12-06-p1'].files['content.html'], oldSha);

    // Once Raw updates to v2 bytes, the next sync succeeds and records the new SHA.
    specs[0].files['content.html'] = { content: v2Html, sha: newSha };
    const recovered = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: silentLogger
    });
    assert.equal(recovered.status, 'updated');
    assert.equal(
        fs.readFileSync(path.join(paths.downloadedNewsPath, '2026-12-06-p1', 'content.html'), 'utf8'),
        v2Html
    );
    const manifestAfterRecover = JSON.parse(
        fs.readFileSync(path.join(paths.downloadedNewsPath, 'manifest.json'), 'utf8')
    );
    assert.equal(manifestAfterRecover.posts['2026-12-06-p1'].files['content.html'], newSha);
});

test('syncNews isolates single-post invalid post.json errors so other eager posts and catalog still sync', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    const badJson = '{not valid json';
    const specs = [
        {
            id: '2026-12-06-broken',
            date: '2026-12-06',
            files: {
                'post.json': { content: badJson, sha: computeGitBlobSha(badJson) },
                'content.html': { content: '<p>Broken</p>', sha: computeGitBlobSha('<p>Broken</p>') }
            }
        },
        makePostSpec('2026-12-05-valid-1', '2026-12-05'),
        makePostSpec('2026-12-04-valid-2', '2026-12-04')
    ];

    const warnings = [];
    const result = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: { info() {}, warn: msg => warnings.push(msg), error() {}, debug() {} }
    });

    assert.equal(result.status, 'updated');
    assert.ok(warnings.some(w => /2026-12-06-broken/.test(w)));
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-06-broken')), false);
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-05-valid-1', 'post.json')));
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-04-valid-2', 'post.json')));
    assert.ok(fs.existsSync(path.join(paths.downloadedNewsPath, 'catalog.json')));

    const page0 = await loadNewsPage({
        offset: 0,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        logger: silentLogger
    });
    assert.deepEqual(page0.posts.map(p => p.id), ['2026-12-05-valid-1', '2026-12-04-valid-2']);
});

test('loadNewsPage keeps bundled/cached and healthy remote posts visible when newest post #0 returns HTTP 404, then recovers on Retry', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    const specs = [
        makePostSpec('2026-12-06-p0', '2026-12-06', { images: { 'hero.png': { content: 'HERO' } } }),
        makePostSpec('2026-12-05-p1', '2026-12-05'),
        makePostSpec('2026-12-04-p2', '2026-12-04')
    ];
    writeBundledPost(bundledNewsDir, '2026-12-04-p2', '2026-12-04');
    const fixture = makeRemoteFixture(specs);

    // Simulate initial sync where post #0 failed 404 on hero.png and post #1 was NOT cached yet
    // (e.g., post #1 also absent from downloaded cache), while catalog.json knows [p0, p1, p2].
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture, { failPaths: new Set(['2026-12-06-p0/hero.png', '2026-12-05-p1/post.json']) }),
        paths,
        logger: silentLogger
    });

    // Now post #0 still 404s on hero.png, while post #1 is healthy remotely and post #2 is bundled.
    const partial = await loadNewsPage({
        offset: 0,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture, { failPaths: new Set(['2026-12-06-p0/hero.png']) }),
        logger: silentLogger
    });
    assert.deepEqual(partial.posts.map(p => p.id), ['2026-12-05-p1', '2026-12-04-p2']);
    assert.equal(partial.offline, true);
    assert.equal(partial.nextOffset, 0);
    assert.equal(partial.hasMore, true);

    // Retry from offset 0 once post #0 recovers returns all 3 posts cleanly.
    const recovered = await loadNewsPage({
        offset: partial.nextOffset,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture),
        logger: silentLogger
    });
    assert.deepEqual(recovered.posts.map(p => p.id), ['2026-12-06-p0', '2026-12-05-p1', '2026-12-04-p2']);
    assert.equal(recovered.nextOffset, 3);
    assert.equal(recovered.hasMore, false);
    assert.equal(recovered.offline, false);
});

test('staging directory inside downloadedNewsDir/.staging is completely ignored by post scans and cleaned up after sync', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    const stagingPostDir = path.join(paths.downloadedNewsPath, '.staging', '2026-12-16-tip-temp');
    fs.mkdirSync(stagingPostDir, { recursive: true });
    fs.writeFileSync(path.join(stagingPostDir, 'post.json'), JSON.stringify({ title: 'Staged', date: '2026-12-16' }), 'utf8');
    fs.writeFileSync(path.join(stagingPostDir, 'content.html'), '<p>Temp</p>', 'utf8');

    assert.deepEqual(listPostIdsInDir(paths.downloadedNewsPath), []);
    assert.deepEqual(readPostsFromDir(paths.downloadedNewsPath), []);
    assert.deepEqual(readAvailableLocalPosts({ paths, bundledNewsDir }), []);
    assert.deepEqual(getMergedCatalogEntries({ paths, bundledNewsDir }), []);

    const specs = [makePostSpec('2026-12-15-live', '2026-12-15')];
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specs)),
        paths,
        logger: silentLogger
    });

    assert.deepEqual(listPostIdsInDir(paths.downloadedNewsPath), ['2026-12-15-live']);
    // Pre-existing leftover subfolder keeps .staging intact while sync's own staging folder is removed.
    assert.ok(fs.existsSync(stagingPostDir));

    // When .staging has no leftover siblings, syncNews cleans up .staging itself.
    fs.rmSync(path.join(paths.downloadedNewsPath, '.staging'), { recursive: true, force: true });
    const specsV2 = [makePostSpec('2026-12-18-new', '2026-12-18')];
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(specsV2)),
        paths,
        logger: silentLogger
    });
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '.staging')), false);
});

test('authoritative catalog.json prevents deleted GitHub posts from resurrecting out of bundledNewsDir while fresh offline install keeps bundled posts', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    writeBundledPost(bundledNewsDir, '2026-12-10-deleted-remote', '2026-12-10', { notify: true });
    writeBundledPost(bundledNewsDir, '2026-12-05-kept', '2026-12-05', { notify: false });

    // Before first sync (no catalog.json): bundled posts are visible offline.
    assert.deepEqual(
        getMergedCatalogEntries({ paths, bundledNewsDir }).map(e => e.id),
        ['2026-12-10-deleted-remote', '2026-12-05-kept']
    );
    assert.deepEqual(
        readAvailableLocalPosts({ paths, bundledNewsDir }).map(p => p.id),
        ['2026-12-10-deleted-remote', '2026-12-05-kept']
    );

    // Remote repo deleted 2026-12-10-deleted-remote, keeping only 2026-12-05-kept.
    const remoteKept = [makePostSpec('2026-12-05-kept', '2026-12-05', { notify: false })];
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(remoteKept)),
        paths,
        logger: silentLogger
    });

    assert.deepEqual(getMergedCatalogEntries({ paths, bundledNewsDir }).map(e => e.id), ['2026-12-05-kept']);
    assert.deepEqual(readAvailableLocalPosts({ paths, bundledNewsDir }).map(p => p.id), ['2026-12-05-kept']);
    const pageAfterDelete = await loadNewsPage({
        offset: 0,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture(remoteKept)),
        logger: silentLogger
    });
    assert.deepEqual(pageAfterDelete.posts.map(p => p.id), ['2026-12-05-kept']);

    // Even when remote deletes all posts (catalog.posts === []), bundled posts stay hidden.
    await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture([])),
        paths,
        logger: silentLogger
    });
    assert.deepEqual(getMergedCatalogEntries({ paths, bundledNewsDir }), []);
    assert.deepEqual(readAvailableLocalPosts({ paths, bundledNewsDir }), []);
    const emptyPage = await loadNewsPage({
        offset: 0,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(makeRemoteFixture([])),
        logger: silentLogger
    });
    assert.deepEqual(emptyPage.posts, []);
});

test('syncNews skips stray folder with space in GitHub tree while syncing valid posts', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    const validSpec = makePostSpec('2026-12-19-valid', '2026-12-19');
    const fixture = makeRemoteFixture([validSpec]);
    const parsedTree = JSON.parse(fixture.treeJson);
    parsedTree.tree.push(
        { path: 'PhotoshopHelper/news/2026-12-20 my draft/post.json', type: 'blob', sha: 's1', size: 10 },
        { path: 'PhotoshopHelper/news/2026-12-20 my draft/content.html', type: 'blob', sha: 's2', size: 10 }
    );
    fixture.treeJson = JSON.stringify(parsedTree);

    const res = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture),
        paths,
        logger: silentLogger
    });
    assert.equal(res.status, 'updated');
    assert.deepEqual(res.postIds, ['2026-12-19-valid']);

    const page = await loadNewsPage({
        offset: 0,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture),
        logger: silentLogger
    });
    assert.deepEqual(page.posts.map(p => p.id), ['2026-12-19-valid']);
});

test('syncNews rejects a remote post whose post.json.date mismatches its folder date prefix without breaking valid posts', async t => {
    const { paths, bundledNewsDir } = makeTempDirs(t);
    const mismatchSpec = makePostSpec('2026-12-20-mismatch', '2026-12-19');
    const validSpec = makePostSpec('2026-12-18-valid', '2026-12-18');
    const fixture = makeRemoteFixture([mismatchSpec, validSpec]);
    const warnings = [];

    const res = await syncNews({
        treeUrl: 'https://api.github.test/trees/main',
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture),
        paths,
        logger: { info() {}, warn: msg => warnings.push(msg), error() {}, debug() {} }
    });

    assert.equal(res.status, 'updated');
    assert.deepEqual(res.postIds, ['2026-12-18-valid']);
    assert.ok(warnings.some(w => /2026-12-20-mismatch/.test(w) && /does not match folder date/.test(w)));
    assert.equal(fs.existsSync(path.join(paths.downloadedNewsPath, '2026-12-20-mismatch')), false);

    const page = await loadNewsPage({
        offset: 0,
        limit: 3,
        paths,
        bundledNewsDir,
        rawBaseUrl: 'https://raw.github.test/PhotoshopHelper/news',
        fetchImpl: makeFetch(fixture),
        logger: silentLogger
    });
    assert.deepEqual(page.posts.map(p => p.id), ['2026-12-18-valid']);
});
