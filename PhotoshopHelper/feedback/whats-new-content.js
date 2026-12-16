'use strict';

/**
 * Loads, validates, sorts, and sanitizes "What's New" posts stored under a news directory.
 *
 * Each post lives in `<newsDir>/<post-id>/` with:
 * - `post.json`: `{ title, date, tag?, tags?, notify?, images? }`
 * - `content.html`: sanitized HTML body fragment
 * - optional image files (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`)
 */

const fs = require('node:fs');
const path = require('node:path');

const {
    isSafePathSegment,
    isAllowedImageFilename,
    buildWhatsNewMediaUrl,
    sanitizePostHtml
} = require('./html-sanitizer');

const DEFAULT_MAX_TEXT_BYTES = 512 * 1024;
const ALLOWED_TAG_TYPES = new Set(['primary', 'secondary', 'success', 'warning', 'error']);

const MEDIA_MIME_TYPES = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif'
};

/**
 * Extract a `YYYY-MM-DD` date prefix from a post folder ID when present.
 *
 * @param {unknown} postId
 * @returns {string} Date string or empty string.
 */
function extractDateFromPostId(postId) {
    if (typeof postId !== 'string') return '';
    const match = /^(\d{4}-\d{2}-\d{2})(?:-|$)/.exec(postId.trim());
    return match ? match[1] : '';
}

/**
 * Validate a `YYYY-MM-DD` calendar date string.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidDateString(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const probe = new Date(Date.UTC(year, month - 1, day));
    return (
        probe.getUTCFullYear() === year
        && probe.getUTCMonth() === month - 1
        && probe.getUTCDate() === day
    );
}

/**
 * Validate that a post folder ID is a safe path segment starting with a valid
 * `YYYY-MM-DD-` calendar date prefix followed by a non-empty slug.
 *
 * @param {unknown} postId
 * @returns {boolean}
 */
function isValidPostId(postId) {
    if (!isSafePathSegment(postId)) return false;
    const match = /^(\d{4}-\d{2}-\d{2})-(.+)$/.exec(postId);
    if (!match) return false;
    return isValidDateString(match[1]);
}

/**
 * Normalize a single entry from `post.json.tags` (string or `{ text, type? }`).
 *
 * @param {unknown} entry
 * @returns {{ text: string, type: string|null }|null}
 */
function normalizeTagEntry(entry) {
    if (typeof entry === 'string') {
        const text = entry.trim();
        return text ? { text, type: null } : null;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return null;
    }

    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    if (!text) return null;

    let type = null;
    if (entry.type !== undefined && entry.type !== null) {
        if (typeof entry.type !== 'string') return null;
        const normalizedType = entry.type.trim().toLowerCase();
        if (normalizedType) {
            if (!ALLOWED_TAG_TYPES.has(normalizedType)) return null;
            type = normalizedType;
        }
    }

    return { text, type };
}

/**
 * Validate and normalize parsed `post.json` metadata.
 *
 * @param {unknown} raw
 * @returns {{
 *   title: string,
 *   date: string,
 *   tag: string|null,
 *   tags: Array<{ text: string, type: string|null }>|null,
 *   notify: boolean,
 *   images: string[]|null
 * }|null}
 */
function validatePostMetadata(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) return null;

    const date = typeof raw.date === 'string' ? raw.date.trim() : '';
    if (!isValidDateString(date)) return null;

    const tag = typeof raw.tag === 'string' && raw.tag.trim() ? raw.tag.trim() : null;

    let tags = null;
    if (raw.tags !== undefined) {
        if (!Array.isArray(raw.tags)) return null;
        tags = [];
        const seen = new Set();
        for (const item of raw.tags) {
            const normalized = normalizeTagEntry(item);
            if (!normalized) return null;
            const dedupeKey = normalized.text.toLowerCase();
            if (!seen.has(dedupeKey)) {
                seen.add(dedupeKey);
                tags.push(normalized);
            }
        }
    }

    if (raw.notify !== undefined && typeof raw.notify !== 'boolean') return null;
    const notify = raw.notify !== false;

    let images = null;
    if (raw.images !== undefined) {
        if (!Array.isArray(raw.images)) return null;
        images = [];
        const seen = new Set();
        for (const item of raw.images) {
            if (typeof item !== 'string') return null;
            const trimmed = item.trim();
            if (!isAllowedImageFilename(trimmed)) return null;
            if (!seen.has(trimmed)) {
                seen.add(trimmed);
                images.push(trimmed);
            }
        }
    }

    return { title, date, tag, tags, notify, images };
}

/**
 * Compare two posts or catalog entries newest-first by date, then folder ID descending.
 *
 * @param {{id: string, date?: string|null}} a
 * @param {{id: string, date?: string|null}} b
 * @returns {number}
 */
function comparePostsNewestFirst(a, b) {
    const dateA = isValidDateString(a && a.date) ? a.date.trim() : extractDateFromPostId(a && a.id);
    const dateB = isValidDateString(b && b.date) ? b.date.trim() : extractDateFromPostId(b && b.id);

    if (dateA !== dateB) {
        if (!dateA) return 1;
        if (!dateB) return -1;
        return dateB < dateA ? -1 : 1;
    }

    const idA = String((a && a.id) || '');
    const idB = String((b && b.id) || '');
    if (idA === idB) return 0;
    return idB < idA ? -1 : 1;
}

/**
 * List allowed image files directly inside a post directory, sorted alphabetically.
 *
 * @param {string} postDir
 * @returns {string[]}
 */
function listPostImageFiles(postDir) {
    if (!fs.existsSync(postDir)) return [];
    let entries;
    try {
        entries = fs.readdirSync(postDir);
    } catch {
        return [];
    }

    const images = [];
    for (const entry of entries) {
        if (!isAllowedImageFilename(entry)) continue;
        try {
            const stat = fs.statSync(path.join(postDir, entry));
            if (stat.isFile()) images.push(entry);
        } catch {
            // Skip unreadable entry.
        }
    }
    return images.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Resolve final carousel images for a post.
 *
 * - Explicit `post.json.images` keeps the caller's exact order (filtered to existing files).
 * - Otherwise, auto-discovers folder images in alphabetical order excluding inline `<img src>` ones.
 *
 * @param {object} options
 * @param {string} options.postId
 * @param {string[]|null} options.explicitImages
 * @param {string[]} options.discoveredImages
 * @param {string[]} options.inlineImages
 * @returns {{filename: string, url: string}[]}
 */
function resolveCarouselImages({ postId, explicitImages, discoveredImages, inlineImages }) {
    const availableSet = new Set(discoveredImages);
    const inlineSet = new Set(inlineImages);

    let chosen;
    if (Array.isArray(explicitImages)) {
        chosen = explicitImages.filter(name => availableSet.has(name));
    } else {
        chosen = discoveredImages.filter(name => !inlineSet.has(name));
    }

    return chosen.map(filename => ({
        filename,
        url: buildWhatsNewMediaUrl(postId, filename)
    }));
}

/**
 * Read and sanitize a single post directory from disk.
 *
 * @param {string} postDir
 * @param {string} postId
 * @param {object} [options]
 * @param {number} [options.maxTextBytes]
 * @param {{warn?: Function}} [options.logger]
 * @returns {object|null}
 */
function readPostFromDir(postDir, postId, { maxTextBytes = DEFAULT_MAX_TEXT_BYTES, logger = null } = {}) {
    if (!isValidPostId(postId)) return null;

    const metaPath = path.join(postDir, 'post.json');
    const contentPath = path.join(postDir, 'content.html');
    if (!fs.existsSync(metaPath) || !fs.existsSync(contentPath)) return null;

    try {
        const metaStat = fs.statSync(metaPath);
        const contentStat = fs.statSync(contentPath);
        if (!metaStat.isFile() || !contentStat.isFile()) return null;
        if (metaStat.size > maxTextBytes || contentStat.size > maxTextBytes) {
            if (logger && typeof logger.warn === 'function') {
                logger.warn(`[whats-new] Post "${postId}" exceeds text size limit; skipping.`);
            }
            return null;
        }

        const rawMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const meta = validatePostMetadata(rawMeta);
        if (!meta) {
            if (logger && typeof logger.warn === 'function') {
                logger.warn(`[whats-new] Post "${postId}" has invalid post.json; skipping.`);
            }
            return null;
        }

        const folderDate = extractDateFromPostId(postId);
        if (meta.date !== folderDate) {
            if (logger && typeof logger.warn === 'function') {
                logger.warn(`[whats-new] Post "${postId}" date "${meta.date}" does not match folder date "${folderDate}"; skipping.`);
            }
            return null;
        }

        const rawHtml = fs.readFileSync(contentPath, 'utf8');
        const discoveredImages = listPostImageFiles(postDir);
        const { html, inlineImages } = sanitizePostHtml(rawHtml, {
            postId,
            availableImages: new Set(discoveredImages)
        });
        const images = resolveCarouselImages({
            postId,
            explicitImages: meta.images,
            discoveredImages,
            inlineImages
        });

        return {
            id: postId,
            title: meta.title,
            date: meta.date,
            tag: meta.tag,
            tags: meta.tags,
            notify: meta.notify,
            html,
            images
        };
    } catch (error) {
        if (logger && typeof logger.warn === 'function') {
            logger.warn(`[whats-new] Failed to read post "${postId}": ${error.message}`);
        }
        return null;
    }
}

/**
 * List valid post IDs present in a directory without loading full HTML.
 *
 * @param {string|null|undefined} newsDir
 * @returns {string[]}
 */
function listPostIdsInDir(newsDir) {
    if (!newsDir || !fs.existsSync(newsDir)) return [];
    let entries;
    try {
        entries = fs.readdirSync(newsDir);
    } catch {
        return [];
    }

    const ids = [];
    for (const entry of entries) {
        if (!isValidPostId(entry)) continue;
        const postDir = path.join(newsDir, entry);
        try {
            if (!fs.statSync(postDir).isDirectory()) continue;
            if (fs.existsSync(path.join(postDir, 'post.json')) && fs.existsSync(path.join(postDir, 'content.html'))) {
                ids.push(entry);
            }
        } catch {
            // Skip unreadable entry.
        }
    }
    return ids;
}

/**
 * Read all valid posts in a directory, sorted newest-first.
 *
 * @param {string|null|undefined} newsDir
 * @param {object} [options]
 * @returns {object[]}
 */
function readPostsFromDir(newsDir, options = {}) {
    const ids = listPostIdsInDir(newsDir);
    const posts = [];
    for (const id of ids) {
        const post = readPostFromDir(path.join(newsDir, id), id, options);
        if (post) posts.push(post);
    }
    posts.sort(comparePostsNewestFirst);
    return posts;
}

/**
 * Clone the static "About FromPS / ToPS" base text so callers cannot mutate it.
 *
 * @param {object|null|undefined} base
 * @returns {{heading: string, paragraphs: string[]}}
 */
function normalizeBaseText(base) {
    return {
        heading: String((base && base.heading) || ''),
        paragraphs: Array.isArray(base && base.paragraphs) ? base.paragraphs.map(String) : []
    };
}

/**
 * Resolve a `whats-new-media://post/<postId>/<filename>` request to an existing image file
 * inside the active news directories, blocking any path traversal or symlink escape.
 *
 * @param {string} requestUrl
 * @param {object} options
 * @param {string|null} [options.downloadedNewsDir]
 * @param {string|null} [options.bundledNewsDir]
 * @returns {{filePath: string, mimeType: string}|null}
 */
function resolveWhatsNewMediaPath(requestUrl, { downloadedNewsDir = null, bundledNewsDir = null } = {}) {
    if (typeof requestUrl !== 'string') return null;

    let parsed;
    try {
        parsed = new URL(requestUrl);
    } catch {
        return null;
    }

    if (parsed.protocol !== 'whats-new-media:' || parsed.hostname !== 'post') return null;
    if (parsed.search || parsed.hash) return null;

    const rawSegments = parsed.pathname.split('/').filter(Boolean);
    if (rawSegments.length !== 2) return null;

    let postId;
    let filename;
    try {
        postId = decodeURIComponent(rawSegments[0]);
        filename = decodeURIComponent(rawSegments[1]);
    } catch {
        return null;
    }

    if (!isSafePathSegment(postId) || !isAllowedImageFilename(filename)) return null;

    const ext = path.extname(filename).toLowerCase();
    const mimeType = MEDIA_MIME_TYPES[ext];
    if (!mimeType) return null;

    const searchDirs = [downloadedNewsDir, bundledNewsDir].filter(Boolean);
    for (const rootDir of searchDirs) {
        const resolvedRoot = path.resolve(rootDir);
        const candidate = path.resolve(resolvedRoot, postId, filename);
        if (!candidate.startsWith(resolvedRoot + path.sep)) continue;

        try {
            if (!fs.existsSync(candidate)) continue;
            const stat = fs.statSync(candidate);
            if (!stat.isFile()) continue;

            // Electron's asar virtual filesystem does not always support realpathSync across asar boundaries.
            if (!resolvedRoot.toLowerCase().includes('.asar')) {
                const realRoot = fs.realpathSync(resolvedRoot);
                const realCandidate = fs.realpathSync(candidate);
                if (!realCandidate.startsWith(realRoot + path.sep)) continue;
            }

            return { filePath: candidate, mimeType };
        } catch {
            continue;
        }
    }

    return null;
}

module.exports = {
    isValidPostId,
    extractDateFromPostId,
    validatePostMetadata,
    comparePostsNewestFirst,
    readPostFromDir,
    listPostIdsInDir,
    readPostsFromDir,
    normalizeBaseText,
    resolveWhatsNewMediaPath,
    // Exported for testing only:
    listPostImageFiles,
    resolveCarouselImages
};
