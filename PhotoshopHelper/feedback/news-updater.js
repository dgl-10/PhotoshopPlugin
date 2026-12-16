'use strict';

/**
 * Background news updater and on-demand lazy loader backed by the GitHub repository.
 *
 * Strategy (mirrors kb-updater.js security & atomic-write patterns):
 * 1. Query GitHub Git Trees API for the repository `main` branch (`recursive=1`),
 *    rejecting truncated responses and any unsafe/traversal paths.
 * 2. Discover all valid post folders under `PhotoshopHelper/news/<post-id>/`
 *    (requiring both `post.json` and `content.html`, plus optional images),
 *    sort newest-first, and persist lightweight catalog metadata (`catalog.json`).
 * 3. Eager top-3 only: background sync downloads ONLY the 3 newest posts, using a
 *    Git blob SHA manifest (`manifest.json`) so unchanged files download 0 bytes.
 * 4. Older posts (`offset >= 3`) are downloaded into `userData/news/` on demand via
 *    `loadNewsPage({ offset, limit: 3 })`, with bundled `PhotoshopHelper/news/` as
 *    offline fallback.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const packageJson = require('../package.json');
const { writeFileAtomic } = require('../atomic-write');
const { getConfigPaths } = require('../setup/config-paths');
const { isAllowedImageFilename } = require('./html-sanitizer');
const {
    isValidPostId,
    extractDateFromPostId,
    validatePostMetadata,
    comparePostsNewestFirst,
    listPostIdsInDir,
    readPostFromDir,
    readPostsFromDir
} = require('./whats-new-content');

const NEWS_REPO_PREFIX = 'PhotoshopHelper/news/';
const DEFAULT_TIMEOUT_MS = 60 * 1000;
const ON_DEMAND_TIMEOUT_MS = 15 * 1000;
const DEFAULT_MAX_TREE_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_TEXT_BYTES = 512 * 1024;
const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const EAGER_POST_COUNT = 3;
const DEFAULT_PAGE_SIZE = 3;
const CATALOG_FILENAME = 'catalog.json';
const MANIFEST_FILENAME = 'manifest.json';
const STAGING_DIRNAME = '.staging';
const GIT_SHA1_RE = /^[0-9a-f]{40}$/i;

/**
 * Compute the Git blob SHA-1 digest of a buffer (`sha1("blob <len>\0" + bytes)`).
 *
 * @param {Buffer|Uint8Array|string} input
 * @returns {string} 40-char lowercase hex SHA-1 digest.
 */
function computeGitBlobSha(input) {
    const buf = Buffer.isBuffer(input)
        ? input
        : (typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input));
    const header = Buffer.from(`blob ${buf.length}\0`, 'utf8');
    return crypto.createHash('sha1').update(header).update(buf).digest('hex');
}

// Keep the Git tree and raw file URLs on the same branch so downloaded files match the catalog SHAs.
function getDefaultTreeUrl() {
    const owner = packageJson.build?.publish?.owner || 'dgl-10';
    const repo = packageJson.build?.publish?.repo || 'PhotoshopPlugin';
    return `https://api.github.com/repos/${owner}/${repo}/git/trees/main?recursive=1`;
}

function getDefaultRawBaseUrl() {
    const owner = packageJson.build?.publish?.owner || 'dgl-10';
    const repo = packageJson.build?.publish?.repo || 'PhotoshopPlugin';
    return `https://raw.githubusercontent.com/${owner}/${repo}/main/${NEWS_REPO_PREFIX.replace(/\/$/, '')}`;
}

function getDefaultBundledNewsDir() {
    return path.join(__dirname, '..', 'news');
}

function assertHttpsUrl(url, label) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        throw new Error(`${label} is not a valid URL: ${url}`);
    }
    if (parsed.protocol !== 'https:') {
        throw new Error(`${label} must use https: ${url}`);
    }
}

/**
 * Fetch a remote resource over HTTPS with timeout and strict byte-size enforcement.
 *
 * @param {string} url
 * @param {Function} fetchImpl
 * @param {number} timeoutMs
 * @param {number} maxBytes
 * @param {object} [headers]
 * @returns {Promise<Buffer>}
 */
async function fetchBytes(url, fetchImpl, timeoutMs, maxBytes, headers = {}) {
    assertHttpsUrl(url, 'News URL');
    if (typeof fetchImpl !== 'function') {
        throw new Error('fetch implementation is not available');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let buffer;
    try {
        const response = await fetchImpl(url, {
            signal: controller.signal,
            headers: {
                'User-Agent': `PhotoshopHelper/${packageJson.version || '1.0.0'}`,
                ...headers
            }
        });
        if (!response.ok) {
            const httpErr = new Error(`Server responded with HTTP ${response.status}`);
            httpErr.httpStatus = response.status;
            throw httpErr;
        }
        const declaredLength = Number(response.headers?.get?.('content-length'));
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            throw new Error(`File too large (declared ${declaredLength} bytes): ${url}`);
        }
        if (typeof response.arrayBuffer === 'function') {
            buffer = Buffer.from(await response.arrayBuffer());
        } else if (typeof response.text === 'function') {
            buffer = Buffer.from(await response.text(), 'utf8');
        } else {
            throw new Error('Fetch response does not expose arrayBuffer() or text()');
        }
    } catch (error) {
        if (error && error.name === 'AbortError') {
            throw new Error(`No response within ${Math.round(timeoutMs / 1000)} s: ${url}`);
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }

    if (buffer.length > maxBytes) {
        throw new Error(`File too large (${buffer.length} bytes): ${url}`);
    }
    return buffer;
}

/**
 * Extract and validate post folders under `PhotoshopHelper/news/` from a GitHub Git Trees response.
 *
 * @param {Array<{path: string, type: string, sha?: string, size?: number}>} tree
 * @returns {Array<{id: string, files: Record<string, {sha: string|null, size: number|null}>}>}
 */
function extractNewsPostsFromTree(tree) {
    if (!Array.isArray(tree)) {
        throw new Error('Invalid GitHub tree response: "tree" array is missing');
    }

    const byPostId = new Map();

    for (const item of tree) {
        if (!item || item.type !== 'blob' || typeof item.path !== 'string') continue;
        if (!item.path.startsWith(NEWS_REPO_PREFIX)) continue;

        const relPath = item.path.slice(NEWS_REPO_PREFIX.length);
        if (!relPath.trim()) continue;

        if (relPath.includes('\\') || relPath.includes('\0') || relPath.startsWith('/')) {
            throw new Error(`News tree contains an unsafe path: ${relPath}`);
        }

        const rawParts = relPath.split('/');
        if (rawParts.some(part => part === '..' || part === '.')) {
            throw new Error(`News tree contains an unsafe path: ${relPath}`);
        }

        const normalized = path.posix.normalize(relPath);
        if (normalized.startsWith('..') || path.isAbsolute(normalized)) {
            throw new Error(`News tree contains an unsafe path: ${relPath}`);
        }

        const parts = rawParts.filter(Boolean);
        // Ignore top-level files like README or .gitkeep directly inside PhotoshopHelper/news/
        if (parts.length !== 2) continue;

        const [postId, fileName] = parts;
        if (!isValidPostId(postId)) continue;

        const isAllowedFile = (
            fileName === 'post.json'
            || fileName === 'content.html'
            || isAllowedImageFilename(fileName)
        );
        if (!isAllowedFile) continue;

        if (!byPostId.has(postId)) {
            byPostId.set(postId, { id: postId, files: {} });
        }

        byPostId.get(postId).files[fileName] = {
            sha: typeof item.sha === 'string' && item.sha ? item.sha : null,
            size: Number.isFinite(item.size) ? item.size : null
        };
    }

    const posts = [];
    for (const entry of byPostId.values()) {
        if (entry.files['post.json'] && entry.files['content.html']) {
            posts.push(entry);
        }
    }

    posts.sort(comparePostsNewestFirst);
    return posts;
}

function readJsonFileSafe(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
        return fallback;
    }
}

function readCatalog(downloadedNewsDir) {
    if (!downloadedNewsDir) return null;
    const raw = readJsonFileSafe(path.join(downloadedNewsDir, CATALOG_FILENAME), null);
    if (!raw || !Array.isArray(raw.posts)) return null;

    const posts = [];
    for (const entry of raw.posts) {
        if (!entry || !isValidPostId(entry.id) || !entry.files || typeof entry.files !== 'object') continue;
        const cleanFiles = {};
        for (const [name, meta] of Object.entries(entry.files)) {
            if (name !== 'post.json' && name !== 'content.html' && !isAllowedImageFilename(name)) continue;
            cleanFiles[name] = {
                sha: meta && typeof meta.sha === 'string' ? meta.sha : null,
                size: meta && Number.isFinite(meta.size) ? meta.size : null
            };
        }
        if (cleanFiles['post.json'] && cleanFiles['content.html']) {
            posts.push({
                id: entry.id,
                date: typeof entry.date === 'string' ? entry.date : null,
                files: cleanFiles
            });
        }
    }

    posts.sort(comparePostsNewestFirst);
    return {
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
        posts
    };
}

function readManifest(downloadedNewsDir) {
    if (!downloadedNewsDir) return { posts: {} };
    const raw = readJsonFileSafe(path.join(downloadedNewsDir, MANIFEST_FILENAME), null);
    if (!raw || !raw.posts || typeof raw.posts !== 'object' || Array.isArray(raw.posts)) {
        return { posts: {} };
    }
    const posts = {};
    for (const [postId, entry] of Object.entries(raw.posts)) {
        if (!isValidPostId(postId) || !entry || typeof entry !== 'object') continue;
        const files = {};
        if (entry.files && typeof entry.files === 'object') {
            for (const [name, sha] of Object.entries(entry.files)) {
                if (typeof sha === 'string' && sha) {
                    files[name] = sha;
                }
            }
        }
        posts[postId] = { files };
    }
    return { posts };
}

function writeManifest(downloadedNewsDir, manifest) {
    fs.mkdirSync(downloadedNewsDir, { recursive: true });
    writeFileAtomic(
        path.join(downloadedNewsDir, MANIFEST_FILENAME),
        JSON.stringify(manifest, null, 2)
    );
}

function writeCatalog(downloadedNewsDir, posts) {
    fs.mkdirSync(downloadedNewsDir, { recursive: true });
    writeFileAtomic(
        path.join(downloadedNewsDir, CATALOG_FILENAME),
        JSON.stringify({
            updatedAt: new Date().toISOString(),
            posts
        }, null, 2)
    );
}

/**
 * Determine whether all files of a remote post are already cached locally with matching SHAs.
 *
 * @param {string} downloadedNewsDir
 * @param {object} remotePost
 * @param {object} manifest
 * @returns {boolean}
 */
function isPostCachedUpToDate(downloadedNewsDir, remotePost, manifest) {
    const manifestFiles = manifest.posts[remotePost.id]?.files || {};
    const remoteFileNames = Object.keys(remotePost.files);
    if (Object.keys(manifestFiles).length !== remoteFileNames.length) {
        return false;
    }

    const postDir = path.join(downloadedNewsDir, remotePost.id);
    if (!fs.existsSync(postDir)) return false;

    for (const [fileName, fileMeta] of Object.entries(remotePost.files)) {
        if (!fileMeta.sha || manifestFiles[fileName] !== fileMeta.sha) {
            return false;
        }
        if (!fs.existsSync(path.join(postDir, fileName))) {
            return false;
        }
    }

    try {
        const localEntries = fs.readdirSync(postDir);
        for (const entryName of localEntries) {
            if (!Object.prototype.hasOwnProperty.call(remotePost.files, entryName)) {
                return false;
            }
        }
    } catch {
        return false;
    }

    return true;
}

/**
 * Download only missing or SHA-changed files for a single post into a staging folder
 * and apply them atomically to `downloadedNewsDir/<postId>/`.
 *
 * @returns {Promise<{updated: boolean, downloadedBytes: number, downloadedFiles: number, date: string|null}>}
 */
async function syncSinglePostFiles({
    remotePost,
    downloadedNewsDir,
    manifest,
    rawBaseUrl,
    fetchImpl,
    timeoutMs,
    maxTextBytes,
    maxImageBytes
}) {
    const postId = remotePost.id;
    const postDir = path.join(downloadedNewsDir, postId);
    const prevManifestFiles = manifest.posts[postId]?.files || {};
    const remoteFileNames = Object.keys(remotePost.files);
    const remoteFileSet = new Set(remoteFileNames);

    const filesToFetch = [];
    for (const fileName of remoteFileNames) {
        const remoteSha = remotePost.files[fileName].sha;
        const localFile = path.join(postDir, fileName);
        const matchesSha = Boolean(remoteSha) && prevManifestFiles[fileName] === remoteSha;
        if (!matchesSha || !fs.existsSync(localFile)) {
            filesToFetch.push(fileName);
        }
    }

    let extraLocalFiles = [];
    if (fs.existsSync(postDir)) {
        try {
            extraLocalFiles = fs.readdirSync(postDir).filter(name => !remoteFileSet.has(name));
        } catch {
            extraLocalFiles = [];
        }
    }

    const existingPost = fs.existsSync(path.join(postDir, 'post.json'))
        ? readJsonFileSafe(path.join(postDir, 'post.json'), null)
        : null;
    const existingMeta = validatePostMetadata(existingPost);
    const existingDate = (existingMeta && existingMeta.date === extractDateFromPostId(postId))
        ? existingMeta.date
        : null;

    if (filesToFetch.length === 0 && extraLocalFiles.length === 0) {
        return { updated: false, downloadedBytes: 0, downloadedFiles: 0, date: existingDate };
    }

    let downloadedBytes = 0;
    let downloadedFiles = 0;
    let resolvedDate = existingDate;

    fs.mkdirSync(downloadedNewsDir, { recursive: true });
    const stagingRoot = path.join(downloadedNewsDir, STAGING_DIRNAME);
    const stageDir = path.join(
        stagingRoot,
        `${postId}-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    );

    try {
        if (filesToFetch.length > 0) {
            fs.mkdirSync(stageDir, { recursive: true });

            for (const fileName of filesToFetch) {
                const isText = fileName === 'post.json' || fileName === 'content.html';
                const limit = isText ? maxTextBytes : maxImageBytes;
                const url = `${rawBaseUrl}/${encodeURIComponent(postId)}/${encodeURIComponent(fileName)}`;
                const buf = await fetchBytes(url, fetchImpl, timeoutMs, limit);

                const expectedSha = remotePost.files[fileName]?.sha;
                if (typeof expectedSha === 'string' && GIT_SHA1_RE.test(expectedSha)) {
                    const actualSha = computeGitBlobSha(buf);
                    if (actualSha !== expectedSha.toLowerCase()) {
                        const shaError = new Error(
                            `Content SHA mismatch for "${postId}/${fileName}" (expected ${expectedSha.toLowerCase()}, got ${actualSha})`
                        );
                        shaError.isPostContentError = true;
                        throw shaError;
                    }
                }

                downloadedBytes += buf.length;
                downloadedFiles++;

                if (fileName === 'post.json') {
                    let parsedMeta;
                    try {
                        parsedMeta = JSON.parse(buf.toString('utf8'));
                    } catch (error) {
                        const parseErr = new Error(`Post "${postId}" has invalid post.json: ${error.message}`);
                        parseErr.isPostContentError = true;
                        parseErr.isInvalidPostMetadata = true;
                        throw parseErr;
                    }
                    const validated = validatePostMetadata(parsedMeta);
                    if (!validated) {
                        const metaErr = new Error(`Post "${postId}" failed post.json metadata validation`);
                        metaErr.isPostContentError = true;
                        metaErr.isInvalidPostMetadata = true;
                        throw metaErr;
                    }
                    const folderDate = extractDateFromPostId(postId);
                    if (validated.date !== folderDate) {
                        const dateErr = new Error(
                            `Post "${postId}" post.json date "${validated.date}" does not match folder date "${folderDate}"`
                        );
                        dateErr.isPostContentError = true;
                        dateErr.isInvalidPostMetadata = true;
                        throw dateErr;
                    }
                    resolvedDate = validated.date;
                }

                fs.writeFileSync(path.join(stageDir, fileName), buf);
            }
        }

        fs.mkdirSync(postDir, { recursive: true });
        for (const fileName of filesToFetch) {
            const src = path.join(stageDir, fileName);
            const dest = path.join(postDir, fileName);
            if (fs.existsSync(dest)) {
                fs.rmSync(dest, { force: true });
            }
            fs.renameSync(src, dest);
        }

        for (const extra of extraLocalFiles) {
            fs.rmSync(path.join(postDir, extra), { recursive: true, force: true });
        }

        const nextShas = {};
        for (const fileName of remoteFileNames) {
            if (remotePost.files[fileName].sha) {
                nextShas[fileName] = remotePost.files[fileName].sha;
            }
        }
        manifest.posts[postId] = { files: nextShas };

        return {
            updated: true,
            downloadedBytes,
            downloadedFiles,
            date: resolvedDate
        };
    } finally {
        if (fs.existsSync(stageDir)) {
            try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
        if (fs.existsSync(stagingRoot)) {
            try { fs.rmdirSync(stagingRoot); } catch { /* ignore ENOTEMPTY/ENOENT */ }
        }
    }
}

/**
 * Compare two normalized catalog post lists by ID, date, and every file name + SHA.
 *
 * @param {Array<{id: string, date?: string|null, files?: Record<string, {sha?: string|null}>}>} prevPosts
 * @param {Array<{id: string, date?: string|null, files?: Record<string, {sha?: string|null}>}>} nextPosts
 * @returns {boolean}
 */
function areCatalogEntriesEqual(prevPosts, nextPosts) {
    if (!Array.isArray(prevPosts) || !Array.isArray(nextPosts)) return false;
    if (prevPosts.length !== nextPosts.length) return false;

    for (let i = 0; i < nextPosts.length; i++) {
        const prev = prevPosts[i];
        const next = nextPosts[i];
        if (!prev || !next) return false;
        if (prev.id !== next.id) return false;
        if ((prev.date || null) !== (next.date || null)) return false;

        const prevFiles = prev.files || {};
        const nextFiles = next.files || {};
        const prevNames = Object.keys(prevFiles);
        const nextNames = Object.keys(nextFiles);
        if (prevNames.length !== nextNames.length) return false;

        for (const fileName of nextNames) {
            if (!Object.prototype.hasOwnProperty.call(prevFiles, fileName)) return false;
            const prevSha = prevFiles[fileName]?.sha || null;
            const nextSha = nextFiles[fileName]?.sha || null;
            if (prevSha !== nextSha) return false;
        }
    }

    return true;
}

/**
 * Sync the news catalog and eagerly cache ONLY the top 3 newest posts in `userData/news/`.
 *
 * @param {object} [options]
 * @returns {Promise<{
 *   status: 'updated'|'unchanged',
 *   downloadedBytes: number,
 *   downloadedFiles: number,
 *   totalPosts: number,
 *   postIds: string[]
 * }>}
 */
async function syncNews(options = {}) {
    const treeUrl = options.treeUrl || getDefaultTreeUrl();
    const rawBaseUrl = (options.rawBaseUrl || getDefaultRawBaseUrl()).replace(/\/+$/, '');
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const paths = options.paths || getConfigPaths();
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxTreeBytes = options.maxTreeBytes ?? DEFAULT_MAX_TREE_BYTES;
    const maxTextBytes = options.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES;
    const maxImageBytes = options.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
    const eagerCount = options.eagerCount ?? EAGER_POST_COUNT;
    const logger = options.logger || console;

    if (!paths.downloadedNewsPath) {
        throw new Error('News downloads are disabled in development');
    }

    assertHttpsUrl(treeUrl, 'News tree URL');
    assertHttpsUrl(rawBaseUrl, 'News raw base URL');

    const treeBuf = await fetchBytes(
        treeUrl,
        fetchImpl,
        timeoutMs,
        maxTreeBytes,
        { 'Accept': 'application/vnd.github+json' }
    );

    let parsedTree;
    try {
        parsedTree = JSON.parse(treeBuf.toString('utf8'));
    } catch (error) {
        throw new Error(`News tree response is damaged or incomplete: ${error.message}`);
    }

    if (parsedTree && parsedTree.truncated === true) {
        throw new Error('GitHub returned a truncated repository tree; news cache not updated');
    }

    const discoveredPosts = extractNewsPostsFromTree(parsedTree.tree);
    const downloadedNewsDir = paths.downloadedNewsPath;
    const manifest = readManifest(downloadedNewsDir);
    const prevCatalog = readCatalog(downloadedNewsDir);

    const discoveredById = new Map(discoveredPosts.map(p => [p.id, p]));
    let anyChanged = false;
    let totalDownloadedBytes = 0;
    let totalDownloadedFiles = 0;

    // Remove locally cached posts that were deleted from the repository.
    if (fs.existsSync(downloadedNewsDir)) {
        for (const existingId of listPostIdsInDir(downloadedNewsDir)) {
            if (!discoveredById.has(existingId)) {
                fs.rmSync(path.join(downloadedNewsDir, existingId), { recursive: true, force: true });
                delete manifest.posts[existingId];
                anyChanged = true;
            }
        }
    }
    for (const manifestId of Object.keys(manifest.posts)) {
        if (!discoveredById.has(manifestId)) {
            delete manifest.posts[manifestId];
            anyChanged = true;
        }
    }

    // For cached older posts beyond the top 3, invalidate stale caches if their remote SHAs changed
    // or extra local files exist so lazy load downloads the fresh copy on demand.
    const eagerPosts = discoveredPosts.slice(0, eagerCount);
    for (const remotePost of discoveredPosts.slice(eagerCount)) {
        const hasCachedDir = fs.existsSync(path.join(downloadedNewsDir, remotePost.id));
        if ((manifest.posts[remotePost.id] || hasCachedDir) && !isPostCachedUpToDate(downloadedNewsDir, remotePost, manifest)) {
            fs.rmSync(path.join(downloadedNewsDir, remotePost.id), { recursive: true, force: true });
            delete manifest.posts[remotePost.id];
            anyChanged = true;
        }
    }

    // Eagerly download/update only the top 3 newest posts, isolating per-post content/SHA errors.
    const resolvedDates = new Map();
    const eagerErrors = [];
    const invalidPostIds = new Set();
    for (const remotePost of eagerPosts) {
        try {
            const res = await syncSinglePostFiles({
                remotePost,
                downloadedNewsDir,
                manifest,
                rawBaseUrl,
                fetchImpl,
                timeoutMs,
                maxTextBytes,
                maxImageBytes
            });
            totalDownloadedBytes += res.downloadedBytes;
            totalDownloadedFiles += res.downloadedFiles;
            if (res.updated) anyChanged = true;
            if (res.date) resolvedDates.set(remotePost.id, res.date);
        } catch (error) {
            eagerErrors.push(error);
            if (error && error.isInvalidPostMetadata) {
                invalidPostIds.add(remotePost.id);
            }
            if (logger && typeof logger.warn === 'function') {
                logger.warn(`[whats-new] Could not sync post "${remotePost.id}": ${error.message}`);
            }
        }
    }

    if (
        eagerPosts.length > 0
        && eagerErrors.length === eagerPosts.length
        && eagerErrors.some(err => !(err && err.isPostContentError))
    ) {
        throw eagerErrors.find(err => !(err && err.isPostContentError));
    }

    const catalogPosts = [];
    for (const entry of discoveredPosts) {
        let date = resolvedDates.get(entry.id) || null;
        if (!date) {
            const cachedMetaPath = path.join(downloadedNewsDir, entry.id, 'post.json');
            const cachedMeta = validatePostMetadata(readJsonFileSafe(cachedMetaPath, null));
            if (cachedMeta && cachedMeta.date === extractDateFromPostId(entry.id)) {
                date = cachedMeta.date;
            }
        }
        if (invalidPostIds.has(entry.id) && !date) {
            continue;
        }
        catalogPosts.push({
            id: entry.id,
            ...(date ? { date } : {}),
            files: entry.files
        });
    }
    catalogPosts.sort(comparePostsNewestFirst);

    const catalogChanged = !prevCatalog || !areCatalogEntriesEqual(prevCatalog.posts, catalogPosts);
    if (catalogChanged) anyChanged = true;

    if (anyChanged || !prevCatalog) {
        writeManifest(downloadedNewsDir, manifest);
        writeCatalog(downloadedNewsDir, catalogPosts);
    }

    return {
        status: anyChanged ? 'updated' : 'unchanged',
        downloadedBytes: totalDownloadedBytes,
        downloadedFiles: totalDownloadedFiles,
        totalPosts: catalogPosts.length,
        postIds: catalogPosts.map(p => p.id)
    };
}

/**
 * Assemble the merged ordered list of all known post entries across the cached catalog,
 * local cache folders, and bundled fallback folder.
 *
 * @param {object} [options]
 * @returns {Array<{id: string, date: string|null, files: object|null}>}
 */
function getMergedCatalogEntries({ paths = getConfigPaths(), bundledNewsDir = getDefaultBundledNewsDir() } = {}) {
    const downloadedNewsDir = paths.downloadedNewsPath || null;
    const byId = new Map();

    const catalog = readCatalog(downloadedNewsDir);
    if (catalog !== null) {
        // Once remote sync has produced catalog.json, treat it as authoritative so
        // remotely deleted posts do not resurrect from the bundled fallback folder.
        for (const entry of catalog.posts) {
            byId.set(entry.id, {
                id: entry.id,
                date: entry.date || null,
                files: entry.files
            });
        }

        for (const dir of [downloadedNewsDir, bundledNewsDir]) {
            if (!dir) continue;
            for (const entry of byId.values()) {
                if (entry.date) continue;
                const meta = validatePostMetadata(readJsonFileSafe(path.join(dir, entry.id, 'post.json'), null));
                if (meta && meta.date === extractDateFromPostId(entry.id)) {
                    entry.date = meta.date;
                }
            }
        }
    } else {
        for (const dir of [downloadedNewsDir, bundledNewsDir]) {
            for (const postId of listPostIdsInDir(dir)) {
                const meta = validatePostMetadata(readJsonFileSafe(path.join(dir, postId, 'post.json'), null));
                if (!meta || meta.date !== extractDateFromPostId(postId)) continue;
                if (!byId.has(postId)) {
                    byId.set(postId, {
                        id: postId,
                        date: meta.date,
                        files: null
                    });
                } else if (!byId.get(postId).date) {
                    byId.get(postId).date = meta.date;
                }
            }
        }
    }

    const entries = [...byId.values()];
    entries.sort(comparePostsNewestFirst);
    return entries;
}

/**
 * Read all posts currently available locally on disk without triggering network fetches.
 * Downloaded cache takes precedence over bundled fallback for the same post ID.
 * When `catalog.json` exists, only posts present in the authoritative remote catalog are returned.
 *
 * @param {object} [options]
 * @returns {object[]}
 */
function readAvailableLocalPosts({
    paths = getConfigPaths(),
    bundledNewsDir = getDefaultBundledNewsDir(),
    maxTextBytes = DEFAULT_MAX_TEXT_BYTES,
    logger = null
} = {}) {
    const downloadedNewsDir = paths.downloadedNewsPath || null;
    const catalog = readCatalog(downloadedNewsDir);
    const allowedIds = catalog !== null
        ? new Set(catalog.posts.map(entry => entry.id))
        : null;
    const byId = new Map();

    for (const post of readPostsFromDir(bundledNewsDir, { maxTextBytes, logger })) {
        if (allowedIds && !allowedIds.has(post.id)) continue;
        byId.set(post.id, post);
    }
    if (downloadedNewsDir) {
        for (const post of readPostsFromDir(downloadedNewsDir, { maxTextBytes, logger })) {
            if (allowedIds && !allowedIds.has(post.id)) continue;
            byId.set(post.id, post);
        }
    }

    const merged = [...byId.values()];
    merged.sort(comparePostsNewestFirst);
    return merged;
}

/**
 * Load a page of posts (`limit` defaults to 3). Returns cached/bundled/dev posts immediately,
 * and downloads uncached older remote posts on demand into `userData/news/`.
 * Never throws on network failures; returns `{ posts, hasMore, totalCount, offline }`.
 *
 * @param {object} [options]
 * @returns {Promise<{posts: object[], hasMore: boolean, totalCount: number, offline: boolean}>}
 */
async function loadNewsPage({
    offset = 0,
    limit = DEFAULT_PAGE_SIZE,
    paths = getConfigPaths(),
    bundledNewsDir = getDefaultBundledNewsDir(),
    rawBaseUrl = getDefaultRawBaseUrl(),
    fetchImpl = globalThis.fetch,
    timeoutMs = ON_DEMAND_TIMEOUT_MS,
    maxTextBytes = DEFAULT_MAX_TEXT_BYTES,
    maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
    logger = console
} = {}) {
    const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 20) : DEFAULT_PAGE_SIZE;
    const downloadedNewsDir = paths.downloadedNewsPath || null;
    const cleanRawBaseUrl = rawBaseUrl.replace(/\/+$/, '');

    const entries = getMergedCatalogEntries({ paths, bundledNewsDir });
    const totalCount = entries.length;
    const slice = entries.slice(safeOffset, safeOffset + safeLimit);
    const manifest = readManifest(downloadedNewsDir);

    let networkOffline = false;
    let offline = false;
    let manifestDirty = false;
    let firstFailedOffset = null;
    const posts = [];

    for (let i = 0; i < slice.length; i++) {
        const entry = slice[i];
        if (downloadedNewsDir && entry.files && !isPostCachedUpToDate(downloadedNewsDir, entry, manifest)) {
            if (!networkOffline) {
                try {
                    const res = await syncSinglePostFiles({
                        remotePost: entry,
                        downloadedNewsDir,
                        manifest,
                        rawBaseUrl: cleanRawBaseUrl,
                        fetchImpl,
                        timeoutMs,
                        maxTextBytes,
                        maxImageBytes
                    });
                    if (res.updated) manifestDirty = true;
                } catch (error) {
                    offline = true;
                    const isSinglePostError = Boolean(
                        error && (error.isPostContentError || error.httpStatus === 404 || error.httpStatus === 410)
                    );
                    if (!isSinglePostError) {
                        networkOffline = true;
                    }
                    if (logger && typeof logger.warn === 'function') {
                        logger.warn(`[whats-new] Could not fetch post "${entry.id}" on demand: ${error.message}`);
                    }
                }
            }
        }

        let post = null;
        if (downloadedNewsDir) {
            post = readPostFromDir(path.join(downloadedNewsDir, entry.id), entry.id, { maxTextBytes, logger });
        }
        if (!post && bundledNewsDir) {
            post = readPostFromDir(path.join(bundledNewsDir, entry.id), entry.id, { maxTextBytes, logger });
        }
        if (!post) {
            if (firstFailedOffset === null) {
                firstFailedOffset = safeOffset + i;
            }
            continue;
        }
        posts.push(post);
    }

    if (manifestDirty && downloadedNewsDir) {
        try {
            writeManifest(downloadedNewsDir, manifest);
        } catch (error) {
            if (logger && typeof logger.warn === 'function') {
                logger.warn(`[whats-new] Could not persist news manifest: ${error.message}`);
            }
        }
    }

    const nextOffset = firstFailedOffset !== null ? firstFailedOffset : safeOffset + slice.length;
    const hasMore = firstFailedOffset !== null || nextOffset < totalCount;
    return {
        posts,
        nextOffset,
        hasMore,
        totalCount,
        offline
    };
}

/**
 * Create a scheduled news updater sharing the same pattern as kb-updater.js and providers-updater.js.
 *
 * @param {object} [options]
 * @returns {{checkNow: Function}}
 */
function createNewsUpdater(options = {}) {
    const {
        onResult,
        logger = console,
        ...syncOptions
    } = options;

    let running = null;

    function report(result) {
        if (typeof onResult !== 'function') return;
        try {
            onResult(result);
        } catch (error) {
            logger.error('[whats-new] News update callback failed:', error);
        }
    }

    function checkNow() {
        if (running) return running;

        running = syncNews(syncOptions)
            .then(result => {
                logger.info(`[whats-new] News sync: ${result.status} (${result.totalPosts} post(s))`);
                return result;
            })
            .catch(error => {
                logger.warn(`[whats-new] News sync failed: ${error.message}`);
                return { status: 'error', error: error.message };
            })
            .then(result => {
                running = null;
                report(result);
                return result;
            });

        return running;
    }

    return { checkNow };
}

module.exports = {
    createNewsUpdater,
    syncNews,
    loadNewsPage,
    getMergedCatalogEntries,
    readAvailableLocalPosts,
    getDefaultBundledNewsDir,
    // Exported for testing only:
    computeGitBlobSha,
    extractNewsPostsFromTree,
    getDefaultTreeUrl,
    getDefaultRawBaseUrl,
    DEFAULT_MAX_TEXT_BYTES,
    DEFAULT_MAX_IMAGE_BYTES,
    EAGER_POST_COUNT
};
