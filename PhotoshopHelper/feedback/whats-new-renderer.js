'use strict';

/**
 * Renderer script for the "What's New" feed window.
 *
 * Security invariants:
 * - Zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.
 * - Sanitized HTML arrives from the main process and is parsed via inert `DOMParser`
 *   and reconstructed node-by-node against an allowlist.
 * - External `https://` links open only via `window.whatsNewBridge.openExternalLink`.
 * - Zero timers (`setTimeout`/`setInterval`).
 */

const ALLOWED_RENDER_TAGS = new Set([
    'p', 'h2', 'h3', 'h4', 'h5', 'h6',
    'strong', 'b', 'em', 'i', 'u', 's',
    'code', 'pre',
    'ul', 'ol', 'li', 'blockquote', 'br', 'hr',
    'a', 'img', 'figure', 'figcaption',
    'div', 'span', 'section',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'small'
]);

// Keep in exact sync with ALLOWED_SPECTRE_CLASSES in html-sanitizer.js.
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
const ALLOWED_POST_TAG_TYPES = new Set(['primary', 'secondary', 'success', 'warning', 'error']);

/**
 * Validate a short Spectre `.avatar` `data-initial` label.
 *
 * @param {unknown} rawValue
 * @returns {string|null}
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
 * @returns {string|null}
 */
function sanitizeDividerContent(rawValue) {
    if (typeof rawValue !== 'string') return null;
    if (/[\u0000-\u001F\u007F]/.test(rawValue)) return null;
    const trimmed = rawValue.trim();
    if (!trimmed || trimmed.length > MAX_DIVIDER_CONTENT_LEN) return null;
    return trimmed;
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

const feedScrollEl = document.getElementById('feed-scroll');
const feedPostsEl = document.getElementById('feed-posts');
const feedStatusEl = document.getElementById('feed-status');
const titleEl = document.getElementById('title');
const badgeEl = document.getElementById('badge');
const dontOpenEl = document.getElementById('dont-open');

const lightboxEl = document.getElementById('lightbox');
const lightboxImgEl = document.getElementById('lightbox-img');
const lightboxViewportEl = document.getElementById('lightbox-viewport');
const lightboxCounterEl = document.getElementById('lightbox-counter');
const lightboxCloseEl = document.getElementById('lightbox-close');
const lightboxPrevEl = document.getElementById('lightbox-prev');
const lightboxNextEl = document.getElementById('lightbox-next');

const state = {
    nextOffset: 0,
    hasMore: false,
    isLoading: false,
    offline: false,
    renderedIds: new Set(),
    lightboxImages: [],
    lightboxIndex: 0
};

function updateLightboxView() {
    const images = state.lightboxImages;
    if (!images.length) return;
    const item = images[state.lightboxIndex];
    // Start every image at its leading edges and size it when its dimensions are available.
    lightboxViewportEl.scrollLeft = 0;
    lightboxViewportEl.scrollTop = 0;
    lightboxImgEl.removeAttribute('data-orientation');
    lightboxImgEl.src = item.url;
    lightboxImgEl.alt = item.filename || 'Post image';
    lightboxCounterEl.textContent = images.length > 1
        ? `Image ${state.lightboxIndex + 1} / ${images.length}`
        : 'Image preview';
    const showNav = images.length > 1;
    lightboxPrevEl.hidden = !showNav;
    lightboxNextEl.hidden = !showNav;
}

/**
 * Open the article's shared gallery at the clicked image, regardless of how
 * the image is displayed in the article.
 */
function openLightbox(postImages, imageUrl) {
    const images = [...postImages.values()];
    const startIndex = images.findIndex(image => image.url === imageUrl);
    if (startIndex === -1) return;
    state.lightboxImages = images;
    state.lightboxIndex = startIndex;
    updateLightboxView();
    lightboxEl.hidden = false;
    lightboxEl.classList.add('active');
    lightboxCloseEl.focus();
}

function closeLightbox() {
    if (lightboxEl.hidden) return;
    lightboxEl.classList.remove('active');
    lightboxEl.hidden = true;
    lightboxImgEl.removeAttribute('src');
    state.lightboxImages = [];
    state.lightboxIndex = 0;
}

function stepLightbox(delta) {
    const count = state.lightboxImages.length;
    if (count <= 1) return;
    state.lightboxIndex = (state.lightboxIndex + delta + count) % count;
    updateLightboxView();
}

/**
 * Reconstruct sanitized HTML safely into real DOM nodes without touching `innerHTML`.
 *
 * @param {HTMLElement} parent
 * @param {string} sanitizedHtml
 */
function appendSanitizedHtml(parent, sanitizedHtml) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(sanitizedHtml || ''), 'text/html');

    function cloneSafeNode(node) {
        if (node.nodeType === Node.TEXT_NODE) {
            return document.createTextNode(node.textContent || '');
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        const tag = node.tagName.toLowerCase();
        if (!ALLOWED_RENDER_TAGS.has(tag)) {
            const frag = document.createDocumentFragment();
            for (const child of node.childNodes) {
                const cloned = cloneSafeNode(child);
                if (cloned) frag.appendChild(cloned);
            }
            return frag;
        }

        if (tag === 'img') {
            const src = node.getAttribute('src') || '';
            if (!src.startsWith('whats-new-media://post/')) return null;
            const img = document.createElement('img');
            img.className = 'img-responsive img-fit-contain p-centered c-hand my-2';
            img.src = src;
            img.alt = node.getAttribute('alt') || '';
            const title = node.getAttribute('title');
            if (title) img.title = title;
            img.loading = 'lazy';
            return img;
        }

        if (tag === 'a') {
            const href = node.getAttribute('href') || '';
            if (!href.startsWith('https://')) {
                const frag = document.createDocumentFragment();
                for (const child of node.childNodes) {
                    const cloned = cloneSafeNode(child);
                    if (cloned) frag.appendChild(cloned);
                }
                return frag;
            }
            const link = document.createElement('a');
            link.href = href;
            link.rel = 'noopener noreferrer';
            const title = node.getAttribute('title');
            if (title) link.title = title;
            link.addEventListener('click', event => {
                event.preventDefault();
                window.whatsNewBridge.openExternalLink(href);
            });
            for (const child of node.childNodes) {
                const cloned = cloneSafeNode(child);
                if (cloned) link.appendChild(cloned);
            }
            return link;
        }

        const el = document.createElement(tag);
        if (tag !== 'br') {
            const filtered = filterAllowedClasses(node.getAttribute('class'));
            const finalClasses = filtered ? filtered.split(' ') : [];
            if (tag === 'table' && !finalClasses.includes('table')) {
                finalClasses.unshift('table');
            } else if (tag === 'hr' && !finalClasses.includes('divider')) {
                finalClasses.unshift('divider');
            }
            if (finalClasses.length > 0) {
                el.className = finalClasses.join(' ');
            }
            if (finalClasses.includes('avatar')) {
                const safeInitial = sanitizeAvatarInitial(node.getAttribute('data-initial'));
                if (safeInitial) el.setAttribute('data-initial', safeInitial);
            }
            if (tag === 'hr') {
                const safeContent = sanitizeDividerContent(node.getAttribute('data-content'));
                if (safeContent) el.setAttribute('data-content', safeContent);
            }
        }
        if (tag === 'th' || tag === 'td') {
            for (const spanAttr of ['colspan', 'rowspan']) {
                const raw = node.getAttribute(spanAttr);
                if (raw && /^[1-9]\d{0,1}$/.test(raw)) {
                    const n = Number.parseInt(raw, 10);
                    if (n >= 1 && n <= 20) el.setAttribute(spanAttr, String(n));
                }
            }
        }

        for (const child of node.childNodes) {
            const cloned = cloneSafeNode(child);
            if (cloned) el.appendChild(cloned);
        }
        return el;
    }

    for (const child of doc.body.childNodes) {
        const cloned = cloneSafeNode(child);
        if (cloned) parent.appendChild(cloned);
    }
}

/**
 * Build a clean single-image frame or an interactive X/Instagram-style carousel.
 *
 * @param {Array<{filename: string, url: string}>} images
 * @param {string} postTitle
 * @param {Map<string, {filename: string, url: string}>} postImages - The article's full preview gallery.
 * @returns {HTMLElement|null}
 */
function buildMediaWidget(images, postTitle, postImages) {
    if (images.length === 0) return null;

    const wrapper = document.createElement('div');
    wrapper.className = 'mt-2 whats-new-post-media';

    const frame = document.createElement('div');
    frame.className = 'whats-new-carousel-frame bg-gray s-rounded';

    const img = document.createElement('img');
    img.className = 'img-responsive img-fit-contain c-hand whats-new-carousel-img';
    img.loading = 'lazy';
    img.addEventListener('click', () => openLightbox(postImages, img.getAttribute('src')));
    frame.appendChild(img);

    if (images.length === 1) {
        img.src = images[0].url;
        img.alt = postTitle || images[0].filename;
        wrapper.appendChild(frame);
        return wrapper;
    }

    let activeIndex = 0;
    frame.tabIndex = 0;
    frame.setAttribute('aria-roledescription', 'carousel');

    const counter = document.createElement('span');
    counter.className = 'label label-rounded bg-dark text-light whats-new-carousel-counter';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'btn btn-action s-circle whats-new-carousel-nav whats-new-carousel-prev';
    prevBtn.setAttribute('aria-label', 'Previous image');
    const prevIcon = document.createElement('i');
    prevIcon.className = 'icon icon-arrow-left';
    prevBtn.appendChild(prevIcon);

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn btn-action s-circle whats-new-carousel-nav whats-new-carousel-next';
    nextBtn.setAttribute('aria-label', 'Next image');
    const nextIcon = document.createElement('i');
    nextIcon.className = 'icon icon-arrow-right';
    nextBtn.appendChild(nextIcon);

    const dotsRow = document.createElement('div');
    dotsRow.className = 'whats-new-carousel-dots mt-2';
    const dotGroup = document.createElement('div');
    dotGroup.className = 'btn-group';
    const dotButtons = images.map((_, idx) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'btn btn-sm';
        dot.textContent = String(idx + 1);
        dot.setAttribute('aria-label', `Show image ${idx + 1} of ${images.length}`);
        dot.addEventListener('click', () => setSlide(idx));
        dotGroup.appendChild(dot);
        return dot;
    });
    dotsRow.appendChild(dotGroup);

    function setSlide(nextIdx) {
        activeIndex = (nextIdx + images.length) % images.length;
        const current = images[activeIndex];
        img.src = current.url;
        img.alt = `${postTitle} — image ${activeIndex + 1} of ${images.length}`;
        counter.textContent = `${activeIndex + 1} / ${images.length}`;
        dotButtons.forEach((dot, idx) => {
            const active = idx === activeIndex;
            dot.classList.toggle('btn-primary', active);
            dot.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

    prevBtn.addEventListener('click', event => {
        event.stopPropagation();
        setSlide(activeIndex - 1);
    });
    nextBtn.addEventListener('click', event => {
        event.stopPropagation();
        setSlide(activeIndex + 1);
    });
    frame.addEventListener('keydown', event => {
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            setSlide(activeIndex - 1);
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            setSlide(activeIndex + 1);
        }
    });

    setSlide(0);
    frame.append(counter, prevBtn, nextBtn);
    wrapper.append(frame, dotsRow);
    return wrapper;
}

/**
 * Collect and deduplicate post tags from legacy `post.tag` and optional `post.tags`.
 *
 * @param {{ tag?: string|null, tags?: Array<string|{ text: string, type?: string|null }>|null }} post
 * @returns {Array<{ text: string, type: string|null }>}
 */
function resolvePostTags(post) {
    const collected = [];
    const seen = new Set();

    const addEntry = (rawText, rawType) => {
        if (typeof rawText !== 'string') return;
        const text = rawText.trim();
        if (!text) return;
        const key = text.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);

        const normalizedType = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
        const type = ALLOWED_POST_TAG_TYPES.has(normalizedType) ? normalizedType : null;
        collected.push({ text, type });
    };

    if (post && typeof post.tag === 'string') {
        addEntry(post.tag, null);
    }
    if (post && Array.isArray(post.tags)) {
        for (const item of post.tags) {
            if (typeof item === 'string') {
                addEntry(item, null);
            } else if (item && typeof item === 'object') {
                addEntry(item.text, item.type);
            }
        }
    }

    return collected;
}

function createPostElement(post) {
    const article = document.createElement('article');
    article.className = 'whats-new-post mb-2';
    article.dataset.postId = post.id;
    article.dataset.postDate = post.date || '';

    const meta = document.createElement('div');
    meta.className = 'whats-new-post-meta mb-1';

    const dateEl = document.createElement('span');
    dateEl.className = 'text-gray text-small';
    dateEl.textContent = post.date || '';
    meta.appendChild(dateEl);

    for (const entry of resolvePostTags(post)) {
        const tagEl = document.createElement('span');
        tagEl.className = entry.type
            ? `label label-rounded label-${entry.type}`
            : 'label label-rounded';
        tagEl.textContent = entry.text;
        meta.appendChild(tagEl);
    }

    const heading = document.createElement('h3');
    heading.className = 'h4 mb-2';
    heading.textContent = post.title || post.id;

    const body = document.createElement('div');
    body.className = 'whats-new-post-body';
    appendSanitizedHtml(body, post.html);

    article.append(meta, heading, body);

    // The gallery follows the article's reading order: inline images first,
    // then carousel images. An image used in both places has one preview.
    const postImages = new Map();
    for (const img of body.querySelectorAll('img')) {
        const url = img.getAttribute('src');
        if (!postImages.has(url)) postImages.set(url, { filename: img.alt || 'Image', url });
        img.addEventListener('click', () => openLightbox(postImages, url));
    }

    const carouselImages = Array.isArray(post.images) ? post.images : [];
    for (const image of carouselImages) {
        if (!postImages.has(image.url)) postImages.set(image.url, image);
    }
    const media = buildMediaWidget(carouselImages, post.title || post.id, postImages);
    if (media) article.appendChild(media);

    const divider = document.createElement('div');
    divider.className = 'divider whats-new-post-divider';
    article.appendChild(divider);

    return article;
}

function extractDateKey(dateValue, idValue) {
    if (typeof dateValue === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateValue.trim())) {
        return dateValue.trim();
    }
    if (typeof idValue === 'string') {
        const match = /^(\d{4}-\d{2}-\d{2})(?:-|$)/.exec(idValue.trim());
        if (match) return match[1];
    }
    return '';
}

function comparePostOrderNewestFirst(a, b) {
    const dateA = extractDateKey(a && a.date, a && a.id);
    const dateB = extractDateKey(b && b.date, b && b.id);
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

function appendPosts(posts, { reset = false } = {}) {
    if (reset) {
        feedPostsEl.textContent = '';
        state.renderedIds.clear();
        state.nextOffset = 0;
    }

    if (Array.isArray(posts)) {
        for (const post of posts) {
            if (!post || !post.id || state.renderedIds.has(post.id)) continue;
            if (state.renderedIds.size === 0) {
                feedPostsEl.textContent = '';
            }
            state.renderedIds.add(post.id);
            const article = createPostElement(post);
            const existingArticles = feedPostsEl.querySelectorAll('article');
            let insertBeforeNode = null;
            for (const existing of existingArticles) {
                const cmp = comparePostOrderNewestFirst(post, {
                    date: existing.dataset.postDate || '',
                    id: existing.dataset.postId || ''
                });
                if (cmp < 0) {
                    insertBeforeNode = existing;
                    break;
                }
            }
            if (insertBeforeNode) {
                feedPostsEl.insertBefore(article, insertBeforeNode);
            } else {
                feedPostsEl.appendChild(article);
            }
        }
    }

    if (state.renderedIds.size === 0 && !state.hasMore) {
        feedPostsEl.textContent = '';
        const empty = document.createElement('p');
        empty.className = 'text-muted';
        empty.textContent = 'No updates to display yet.';
        feedPostsEl.appendChild(empty);
    }
}

function renderStatus() {
    feedStatusEl.textContent = '';

    if (state.isLoading) {
        const row = document.createElement('div');
        row.className = 'whats-new-loading-row text-gray text-small my-2';
        const spinner = document.createElement('div');
        spinner.className = 'loading';
        const label = document.createElement('span');
        label.textContent = 'Loading earlier posts…';
        row.append(spinner, label);
        feedStatusEl.appendChild(row);
        return;
    }

    if (state.offline && state.hasMore) {
        const box = document.createElement('div');
        box.className = 'toast my-2 whats-new-offline';
        const text = document.createElement('span');
        text.textContent = state.renderedIds.size === 0
            ? 'Offline — posts could not be downloaded right now.'
            : 'Offline — earlier posts could not be downloaded right now.';
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'btn btn-sm';
        retryBtn.id = 'btn-retry-more';
        retryBtn.textContent = 'Retry';
        retryBtn.addEventListener('click', () => void loadNextBatch());
        box.append(text, retryBtn);
        feedStatusEl.appendChild(box);
        return;
    }

    if (state.hasMore) {
        const row = document.createElement('div');
        row.className = 'text-center my-2';
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'btn btn-sm';
        moreBtn.id = 'btn-load-more';
        moreBtn.textContent = 'Load earlier posts';
        moreBtn.addEventListener('click', () => void loadNextBatch());
        row.appendChild(moreBtn);
        feedStatusEl.appendChild(row);
    }
}

async function loadNextBatch() {
    if (state.isLoading || !state.hasMore) return;
    state.isLoading = true;
    state.offline = false;
    renderStatus();

    try {
        const result = await window.whatsNewBridge.loadMore(state.nextOffset, 3);
        const batch = Array.isArray(result && result.posts) ? result.posts : [];
        state.nextOffset = Number.isInteger(result && result.nextOffset) && result.nextOffset >= 0
            ? result.nextOffset
            : state.nextOffset + batch.length;
        state.hasMore = Boolean(result && result.hasMore);
        state.offline = Boolean(result && result.offline);
        appendPosts(batch);
    } catch {
        state.offline = true;
    } finally {
        state.isLoading = false;
        renderStatus();
    }
}

window.whatsNewBridge.onInit(({ posts, nextOffset, hasMore, offline, preview, dontOpenAutomatically }) => {
    closeLightbox();
    titleEl.textContent = "PhotoshopHelper What's New";
    badgeEl.hidden = !preview;
    dontOpenEl.checked = Boolean(dontOpenAutomatically);

    const initialPosts = Array.isArray(posts) ? posts : [];
    state.hasMore = Boolean(hasMore);
    state.offline = Boolean(offline);
    state.isLoading = false;

    appendPosts(initialPosts, { reset: true });
    state.nextOffset = Number.isInteger(nextOffset) && nextOffset >= 0
        ? nextOffset
        : initialPosts.length;
    renderStatus();
    feedScrollEl.scrollTop = 0;
});

feedScrollEl.addEventListener('scroll', () => {
    if (state.isLoading || !state.hasMore || state.offline) return;
    const distanceFromBottom = feedScrollEl.scrollHeight - (feedScrollEl.scrollTop + feedScrollEl.clientHeight);
    if (distanceFromBottom <= 120) {
        void loadNextBatch();
    }
});

document.getElementById('btn-x-badge').addEventListener('click', () => {
    window.whatsNewBridge.openX();
});
document.getElementById('btn-feedback').addEventListener('click', () => {
    window.whatsNewBridge.openFeedback();
});
document.getElementById('btn-github').addEventListener('click', () => {
    window.whatsNewBridge.openGitHub();
});
document.getElementById('btn-close').addEventListener('click', () => {
    window.whatsNewBridge.close();
});
dontOpenEl.addEventListener('change', event => {
    window.whatsNewBridge.setDontOpenAutomatically(event.target.checked);
});

lightboxCloseEl.addEventListener('click', closeLightbox);
document.getElementById('lightbox-overlay').addEventListener('click', closeLightbox);
lightboxPrevEl.addEventListener('click', () => stepLightbox(-1));
lightboxNextEl.addEventListener('click', () => stepLightbox(1));
lightboxImgEl.addEventListener('load', () => {
    // CSS fits the short side and lets the other axis scroll if it needs more space.
    const { naturalWidth, naturalHeight } = lightboxImgEl;
    lightboxImgEl.dataset.orientation = naturalHeight > naturalWidth ? 'portrait' : 'landscape';
});

document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        if (!lightboxEl.hidden) {
            event.preventDefault();
            closeLightbox();
        } else {
            window.whatsNewBridge.close();
        }
        return;
    }

    if (!lightboxEl.hidden) {
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            stepLightbox(-1);
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            stepLightbox(1);
        }
    }
});
