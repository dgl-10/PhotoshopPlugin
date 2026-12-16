'use strict';

/**
 * Pure-JS allowlist HTML sanitizer for What's New post content fragments.
 *
 * Zero external dependencies. Strips dangerous tags (`script`, `iframe`, `style`,
 * `svg`, `object`, etc.) and their content, strips all `on*` event handlers, inline
 * `style` attributes, and non-allowlisted CSS classes, allows only `https://` links,
 * rejects external image URLs, and maps safe relative post images to `whats-new-media://`.
 */

const ALLOWED_TAGS = new Set([
    'p', 'h2', 'h3', 'h4', 'h5', 'h6',
    'strong', 'b', 'em', 'i', 'u', 's',
    'code', 'pre',
    'ul', 'ol', 'li', 'blockquote', 'br', 'hr',
    'a', 'img', 'figure', 'figcaption',
    'div', 'span', 'section',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'small'
]);

const VOID_TAGS = new Set(['br', 'hr', 'img']);

const DROP_WITH_CONTENT_TAGS = new Set([
    'script', 'style', 'iframe', 'object', 'embed',
    'svg', 'math', 'noscript', 'template',
    'textarea', 'title', 'xmp', 'noembed',
    'applet', 'base', 'frame', 'frameset',
    'form', 'input', 'button', 'select', 'option'
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

// Curated strictly visual/typographic Spectre.css classes verified in spectre.min.css.
// Positioning, overlay, modal, button, form, and app-internal classes are intentionally excluded.
const ALLOWED_SPECTRE_CLASSES = new Set([
    // Callout / Toast
    'toast', 'toast-primary', 'toast-success', 'toast-warning', 'toast-error',
    // Labels / Pills & Chips
    'label', 'label-rounded', 'label-primary', 'label-secondary', 'label-success', 'label-warning', 'label-error',
    'chip',
    // Cards & Panels
    'card', 'card-header', 'card-body', 'card-footer',
    // Grid
    'columns', 'column', 'col-gapless', 'col-oneline', 'col-mx-auto', 'col-ml-auto', 'col-mr-auto',
    'col-1', 'col-2', 'col-3', 'col-4', 'col-5', 'col-6', 'col-7', 'col-8', 'col-9', 'col-10', 'col-11', 'col-12', 'col-auto',
    'col-sm-12', 'col-sm-6', 'col-sm-4', 'col-sm-3', 'col-sm-auto',
    'col-xs-12', 'col-xs-6', 'col-xs-4', 'col-xs-3', 'col-xs-auto',
    'col-md-12', 'col-md-6', 'col-md-4', 'col-md-3', 'col-md-auto',
    // Tables & Dividers
    'table', 'table-striped', 'table-hover', 'table-scroll', 'divider',
    // Tiles, Avatars & Steps
    'tile', 'tile-icon', 'tile-content', 'tile-title', 'tile-subtitle', 'tile-action', 'tile-centered',
    'avatar', 'avatar-xs', 'avatar-sm', 'avatar-lg',
    'step', 'step-item',
    // Code blocks
    'code',
    // Backgrounds & Text utilities
    'bg-gray', 'bg-secondary',
    'text-gray', 'text-muted', 'text-primary', 'text-secondary', 'text-success', 'text-warning', 'text-error',
    'text-small', 'text-large', 'text-bold', 'text-italic', 'text-uppercase',
    'text-left', 'text-center', 'text-right', 'text-break',
    // Heading utilities
    'h4', 'h5', 'h6',
    // Spacing utilities
    'p-0', 'p-1', 'p-2', 'px-2', 'py-1', 'py-2', 'pt-1', 'pt-2', 'pb-1', 'pb-2', 'pl-1', 'pl-2', 'pr-1', 'pr-2',
    'm-0', 'm-1', 'm-2', 'mt-0', 'mt-1', 'mt-2', 'mb-0', 'mb-1', 'mb-2', 'my-1', 'my-2', 'mx-1', 'mx-2', 'mr-1', 'mr-2', 'ml-1', 'ml-2'
]);

const AVATAR_INITIAL_RE = /^[A-Za-z0-9!?+.-]{1,3}$/;
const MAX_DIVIDER_CONTENT_LEN = 40;

/**
 * Validate a short Spectre `.avatar` `data-initial` label (e.g. step numbers or initials).
 *
 * @param {unknown} rawValue
 * @returns {string|null} Sanitized 1-3 character value, or null when invalid.
 */
function sanitizeAvatarInitial(rawValue) {
    if (typeof rawValue !== 'string') return null;
    const trimmed = rawValue.trim();
    return AVATAR_INITIAL_RE.test(trimmed) ? trimmed : null;
}

/**
 * Validate a short Spectre `.divider` `data-content` label on `<hr>`.
 *
 * @param {unknown} rawValue
 * @returns {string|null} Trimmed non-empty string without control characters, or null.
 */
function sanitizeDividerContent(rawValue) {
    if (typeof rawValue !== 'string') return null;
    if (/[\u0000-\u001F\u007F]/.test(rawValue)) return null;
    const trimmed = rawValue.trim();
    if (!trimmed || trimmed.length > MAX_DIVIDER_CONTENT_LEN) return null;
    return trimmed;
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: '\u00A0',
    ldquo: '\u201C',
    rdquo: '\u201D',
    lsquo: '\u2018',
    rsquo: '\u2019',
    mdash: '\u2014',
    ndash: '\u2013',
    hellip: '\u2026',
    copy: '\u00A9',
    reg: '\u00AE',
    trade: '\u2122',
    bull: '\u2022',
    middot: '\u00B7',
    rarr: '\u2192',
    larr: '\u2190',
    times: '\u00D7',
    deg: '\u00B0',
    laquo: '\u00AB',
    raquo: '\u00BB'
};

/**
 * Check whether a single path segment (post ID or filename) is strictly safe.
 *
 * @param {unknown} segment
 * @returns {boolean}
 */
function isSafePathSegment(segment) {
    if (typeof segment !== 'string') return false;
    if (!SAFE_SEGMENT_RE.test(segment)) return false;
    if (segment === '.' || segment === '..' || segment.includes('..')) return false;
    return true;
}

/**
 * Check whether a filename is a safe allowed image file.
 *
 * @param {unknown} filename
 * @returns {boolean}
 */
function isAllowedImageFilename(filename) {
    if (!isSafePathSegment(filename)) return false;
    const dot = filename.lastIndexOf('.');
    if (dot <= 0) return false;
    const ext = filename.slice(dot).toLowerCase();
    return ALLOWED_IMAGE_EXTENSIONS.has(ext);
}

/**
 * Build a locked `whats-new-media://` URL for an image inside a post folder.
 *
 * @param {string} postId
 * @param {string} filename
 * @returns {string}
 */
function buildWhatsNewMediaUrl(postId, filename) {
    if (!isSafePathSegment(postId)) {
        throw new Error(`Unsafe post ID for media URL: ${String(postId)}`);
    }
    if (!isAllowedImageFilename(filename)) {
        throw new Error(`Unsafe image filename for media URL: ${String(filename)}`);
    }
    return `whats-new-media://post/${encodeURIComponent(postId)}/${encodeURIComponent(filename)}`;
}

/**
 * Decode common HTML entities cleanly without executing or expanding nested tags.
 * Control characters (except tab/newline) are stripped.
 *
 * @param {string} text
 * @returns {string}
 */
function decodeHtmlEntities(text, allowMissingSemicolon = false) {
    const pattern = allowMissingSemicolon
        ? /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);?/g
        : /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g;
    return String(text || '').replace(pattern, (match, entity) => {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16);
            if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF) return '';
            if (code >= 0xD800 && code <= 0xDFFF) return '';
            if (code < 0x20 && code !== 0x09 && code !== 0x0A) return '';
            if (code === 0x7F) return '';
            return String.fromCodePoint(code);
        }
        if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10);
            if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF) return '';
            if (code >= 0xD800 && code <= 0xDFFF) return '';
            if (code < 0x20 && code !== 0x09 && code !== 0x0A) return '';
            if (code === 0x7F) return '';
            return String.fromCodePoint(code);
        }
        const key = entity.toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key)
            ? NAMED_ENTITIES[key]
            : match;
    });
}

function escapeHtmlText(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function escapeHtmlAttr(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * Filter a raw HTML `class` attribute down to deduplicated, allowlisted Spectre.css classes.
 *
 * @param {unknown} rawClassValue
 * @returns {string} Space-separated allowlisted class names, or empty string.
 */
function filterAllowedClasses(rawClassValue) {
    if (typeof rawClassValue !== 'string' || !rawClassValue.trim()) return '';
    const tokens = rawClassValue.trim().split(/\s+/);
    const seen = new Set();
    const kept = [];
    for (const token of tokens) {
        if (ALLOWED_SPECTRE_CLASSES.has(token) && !seen.has(token)) {
            seen.add(token);
            kept.push(token);
        }
    }
    return kept.join(' ');
}

/**
 * Validate an external URL for clicking or rendering as a link.
 * Only strict `https:` URLs without embedded credentials are accepted.
 *
 * @param {unknown} rawUrl
 * @returns {string|null} Normalized `https://...` URL, or null when rejected.
 */
function validateExternalHttpsUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    // Reject any ASCII control chars anywhere in the raw URL (defeats tab/newline obfuscation).
    if (/[\u0000-\u001F\u007F]/.test(rawUrl)) return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 2048) return null;

    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }

    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
}

/**
 * Resolve a relative post image reference (e.g. `shot.png` or `./shot.png`) to a
 * `whats-new-media://` URL. External URLs, data URIs, and traversal paths return null.
 *
 * @param {unknown} rawSrc
 * @param {object} options
 * @param {string} options.postId
 * @param {Set<string>|string[]|null} [options.availableImages]
 * @returns {{filename: string, url: string}|null}
 */
function resolveRelativePostImage(rawSrc, { postId, availableImages = null } = {}) {
    if (typeof rawSrc !== 'string' || !isSafePathSegment(postId)) return null;
    if (/[\u0000-\u001F\u007F]/.test(rawSrc)) return null;

    let candidate = rawSrc.trim();
    if (!candidate) return null;
    if (candidate.startsWith('./')) {
        candidate = candidate.slice(2);
    }
    if (!isAllowedImageFilename(candidate)) return null;

    if (availableImages) {
        const set = availableImages instanceof Set ? availableImages : new Set(availableImages);
        if (!set.has(candidate)) return null;
    }

    return {
        filename: candidate,
        url: buildWhatsNewMediaUrl(postId, candidate)
    };
}

/**
 * Parse raw tag attributes string into a lowercased map of decoded string values.
 *
 * @param {string} attrSource
 * @returns {Record<string, string>}
 */
function parseAttributes(attrSource) {
    const attrs = {};
    let i = 0;
    const len = attrSource.length;

    while (i < len) {
        while (i < len && /[\s/]/.test(attrSource[i])) i++;
        if (i >= len) break;

        const nameStart = i;
        while (i < len && !/[\s=/>]/.test(attrSource[i])) i++;
        const rawName = attrSource.slice(nameStart, i).toLowerCase();
        if (!rawName) {
            i++;
            continue;
        }

        while (i < len && /\s/.test(attrSource[i])) i++;

        let value = '';
        if (i < len && attrSource[i] === '=') {
            i++;
            while (i < len && /\s/.test(attrSource[i])) i++;
            if (i < len && (attrSource[i] === '"' || attrSource[i] === "'")) {
                const quote = attrSource[i];
                i++;
                const valStart = i;
                while (i < len && attrSource[i] !== quote) i++;
                value = attrSource.slice(valStart, i);
                if (i < len && attrSource[i] === quote) i++;
            } else {
                const valStart = i;
                while (i < len && !/[\s>]/.test(attrSource[i])) i++;
                value = attrSource.slice(valStart, i);
            }
        }

        if (!Object.prototype.hasOwnProperty.call(attrs, rawName)) {
            attrs[rawName] = decodeHtmlEntities(value, true);
        }
    }

    return attrs;
}

/**
 * Find the end index (`>`) of an HTML tag starting after `<`, respecting quoted strings.
 *
 * @param {string} html
 * @param {number} startAfterLt
 * @returns {number} Index of closing `>`, or -1 if truncated before EOF.
 */
function findTagEnd(html, startAfterLt) {
    let i = startAfterLt;
    let quote = null;
    while (i < html.length) {
        const ch = html[i];
        if (quote) {
            if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '>') {
            return i;
        }
        i++;
    }
    return -1;
}

/**
 * Sanitize an HTML body fragment using an explicit allowlist of safe structural/formatting
 * tags and attributes.
 *
 * @param {unknown} rawHtml
 * @param {object} [options]
 * @param {string} [options.postId] - Post ID used to rewrite relative `<img src>` to `whats-new-media://`.
 * @param {Set<string>|string[]|null} [options.availableImages] - Known image filenames in the post folder.
 * @returns {{html: string, inlineImages: string[]}}
 */
function sanitizePostHtml(rawHtml, { postId = '', availableImages = null } = {}) {
    const input = typeof rawHtml === 'string' ? rawHtml : '';
    const out = [];
    const stack = [];
    const inlineImages = [];
    const inlineSeen = new Set();

    let dropTagName = null;
    let dropDepth = 0;
    let i = 0;

    while (i < input.length) {
        const lt = input.indexOf('<', i);
        if (lt === -1) {
            if (!dropTagName) {
                out.push(escapeHtmlText(decodeHtmlEntities(input.slice(i))));
            }
            break;
        }

        if (lt > i && !dropTagName) {
            out.push(escapeHtmlText(decodeHtmlEntities(input.slice(i, lt))));
        }

        // Skip HTML comments <!-- ... -->
        if (input.startsWith('<!--', lt)) {
            const endComment = input.indexOf('-->', lt + 4);
            i = endComment === -1 ? input.length : endComment + 3;
            continue;
        }

        // Skip declarations and processing instructions <!...> or <?...>
        const nextCh = input[lt + 1];
        if (nextCh === '!' || nextCh === '?') {
            const endDecl = input.indexOf('>', lt + 2);
            i = endDecl === -1 ? input.length : endDecl + 1;
            continue;
        }

        const gt = findTagEnd(input, lt + 1);
        if (gt === -1) {
            // Incomplete trailing tag at EOF: drop safely.
            break;
        }

        const rawInside = input.slice(lt + 1, gt).trim();
        i = gt + 1;
        if (!rawInside) continue;

        const isClosing = rawInside.startsWith('/');
        const tagSlice = isClosing ? rawInside.slice(1).trim() : rawInside;
        const nameMatch = /^([A-Za-z][A-Za-z0-9-]*)/.exec(tagSlice);
        if (!nameMatch) continue;

        const tagName = nameMatch[1].toLowerCase();

        // While inside a dropped block (e.g. <script>...</script>), skip everything until matching end tag.
        if (dropTagName) {
            if (tagName === dropTagName) {
                if (isClosing) {
                    dropDepth--;
                    if (dropDepth <= 0) {
                        dropTagName = null;
                        dropDepth = 0;
                    }
                } else if (!rawInside.endsWith('/')) {
                    dropDepth++;
                }
            }
            continue;
        }

        if (isClosing) {
            // Close matching tag on the stack (ignoring unallowlisted or stray closing tags).
            if (!ALLOWED_TAGS.has(tagName) || VOID_TAGS.has(tagName)) continue;
            const idx = stack.lastIndexOf(tagName);
            if (idx !== -1) {
                while (stack.length > idx) {
                    const popped = stack.pop();
                    out.push(`</${popped}>`);
                }
            }
            continue;
        }

        if (DROP_WITH_CONTENT_TAGS.has(tagName)) {
            if (!rawInside.endsWith('/')) {
                dropTagName = tagName;
                dropDepth = 1;
            }
            continue;
        }

        if (!ALLOWED_TAGS.has(tagName)) {
            // Strip disallowed wrapper tag itself while keeping inner safe content.
            continue;
        }

        const attrStr = tagSlice.slice(nameMatch[0].length);
        const attrs = parseAttributes(attrStr);

        if (tagName === 'img') {
            const resolved = resolveRelativePostImage(attrs.src, { postId, availableImages });
            if (!resolved) continue;

            if (!inlineSeen.has(resolved.filename)) {
                inlineSeen.add(resolved.filename);
                inlineImages.push(resolved.filename);
            }

            const imgAttrs = [`src="${escapeHtmlAttr(resolved.url)}"`];
            if (typeof attrs.alt === 'string') {
                imgAttrs.push(`alt="${escapeHtmlAttr(attrs.alt)}"`);
            } else {
                imgAttrs.push('alt=""');
            }
            if (typeof attrs.title === 'string' && attrs.title.trim()) {
                imgAttrs.push(`title="${escapeHtmlAttr(attrs.title.trim())}"`);
            }
            out.push(`<img ${imgAttrs.join(' ')} />`);
            continue;
        }

        if (VOID_TAGS.has(tagName)) {
            if (tagName === 'hr') {
                const hrAttrs = [];
                const safeClass = filterAllowedClasses(attrs.class);
                if (safeClass) hrAttrs.push(`class="${escapeHtmlAttr(safeClass)}"`);
                const safeContent = sanitizeDividerContent(attrs['data-content']);
                if (safeContent) hrAttrs.push(`data-content="${escapeHtmlAttr(safeContent)}"`);
                out.push(hrAttrs.length ? `<hr ${hrAttrs.join(' ')} />` : '<hr />');
            } else {
                out.push(`<${tagName} />`);
            }
            continue;
        }

        if (tagName === 'a') {
            const safeHref = validateExternalHttpsUrl(attrs.href);
            if (!safeHref) {
                // Non-https or invalid link: strip the anchor wrapper, keep inner content.
                continue;
            }
            const linkAttrs = [
                `href="${escapeHtmlAttr(safeHref)}"`,
                'rel="noopener noreferrer"'
            ];
            if (typeof attrs.title === 'string' && attrs.title.trim()) {
                linkAttrs.push(`title="${escapeHtmlAttr(attrs.title.trim())}"`);
            }
            stack.push('a');
            out.push(`<a ${linkAttrs.join(' ')}>`);
            continue;
        }

        const safeAttrs = [];
        const safeClass = filterAllowedClasses(attrs.class);
        if (safeClass) {
            safeAttrs.push(`class="${escapeHtmlAttr(safeClass)}"`);
            if (safeClass.split(' ').includes('avatar')) {
                const safeInitial = sanitizeAvatarInitial(attrs['data-initial']);
                if (safeInitial) {
                    safeAttrs.push(`data-initial="${escapeHtmlAttr(safeInitial)}"`);
                }
            }
        }
        if (tagName === 'th' || tagName === 'td') {
            for (const spanAttr of ['colspan', 'rowspan']) {
                if (typeof attrs[spanAttr] === 'string' && /^[1-9]\d{0,1}$/.test(attrs[spanAttr].trim())) {
                    const num = Number.parseInt(attrs[spanAttr].trim(), 10);
                    if (num >= 1 && num <= 20) {
                        safeAttrs.push(`${spanAttr}="${num}"`);
                    }
                }
            }
        }

        const selfClosing = rawInside.endsWith('/');
        if (selfClosing) {
            out.push(safeAttrs.length ? `<${tagName} ${safeAttrs.join(' ')}></${tagName}>` : `<${tagName}></${tagName}>`);
        } else {
            stack.push(tagName);
            out.push(safeAttrs.length ? `<${tagName} ${safeAttrs.join(' ')}>` : `<${tagName}>`);
        }
    }

    while (stack.length > 0) {
        out.push(`</${stack.pop()}>`);
    }

    return {
        html: out.join(''),
        inlineImages
    };
}

module.exports = {
    isSafePathSegment,
    isAllowedImageFilename,
    buildWhatsNewMediaUrl,
    validateExternalHttpsUrl,
    sanitizePostHtml,
    // Exported for testing only:
    ALLOWED_SPECTRE_CLASSES,
    filterAllowedClasses
};
