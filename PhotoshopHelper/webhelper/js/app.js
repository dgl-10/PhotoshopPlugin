/**
 * WebHelper v2 — compact SPA. Talks to the existing Helper API.
 * Classic UI remains at /webhelper.
 */

import * as api from './api.js';
import { bindStrip, tryElectronDrag } from './dnd.js';
import * as P from './providers.js';
import {
    STORAGE_COMBO,
    STORAGE_FAVS,
    STORAGE_PREVIEW_H,
    TASK_COLORS,
    clipboardImageFiles,
    escapeHtml,
    downloadNameFromUrl,
    filenameFromUrl,
    filesToDataUrls,
    fileToDataUrl,
    getPreviewUrl,
    imageAspectRatioLabel,
    readStorageJson,
    resultImageUrl,
    shortTaskId,
    stageBgIndexFromColor,
    urlToDataUrl,
    writeStorageJson
} from './util.js';

const DEFAULT_NUM_IMAGES = 1;
const MAX_RECENT_PROVIDERS = 7;

function errorMessageHtml(message) {
    const text = message || 'Unknown error';
    const escaped = escapeHtml(text);
    // Provider HTML stays text. A message with breaks or tags is easier to read in a scrolling block.
    const looksLikeHtml = /<!doctype/i.test(text) || /<\/?[a-z][^>\n]*>/i.test(text);
    if (text.includes('\n') || looksLikeHtml) return `<pre class="card-error-pre">${escaped}</pre>`;
    return `<p>${escaped}</p>`;
}

/** Viewer display options for error/pending generation slots. */
export const VIEWER_CONFIG = {
    includeErrors: false,
    includeGenerating: false
};

function isViewableResult(res, config = VIEWER_CONFIG) {
    if (!res) return false;
    if (res.status === 'error') return Boolean(config.includeErrors);
    if (res.status === 'generating') return Boolean(config.includeGenerating);
    return Boolean(res.image);
}

class App {
    constructor() {
        this.env = window.envInfo;
        this.providers = [];
        this.tasks = new Map();
        this.taskOrder = [];
        this.activeId = null;
        this.globalImages = [];
        this.sharedState = P.createSharedState(DEFAULT_NUM_IMAGES);
        this.colorIndex = 0;
        this.favs = new Set(readStorageJson(STORAGE_FAVS, []));
        // Recents belong to this page instance, just like the in-memory provider settings.
        this.recents = [];
        try {
            // Remove history left by the earlier persistent implementation without restoring it.
            localStorage.removeItem('wh_v2_recents');
        } catch {
            // Recents still work when browser storage is unavailable.
        }
        const savedCombo = readStorageJson(STORAGE_COMBO, {});
        this.combo = {
            query: '',
            tags: { provider: [], family: [], other: [] },
            favOnly: false,
            providerId: '',
            ...savedCombo,
            // Start a new session in the normal list instead of an empty Recents view.
            recentOnly: false
        };
        this.combo.tags = this.normalizeComboTags(this.combo.tags);
        // The obsolete Name/Tag control no longer determines the normal list's ordering.
        delete this.combo.sort;
        this.comboOpen = false;
        this.comboPositionFrame = null;
        this.pollTimer = null;
        this.stripCleanups = [];
        this.appEl = document.getElementById('app');
        this.paneSource = document.getElementById('pane-source');
        this.paneResults = document.getElementById('pane-results');
        this.stageEl = document.getElementById('global-stage');
        this.stageStrip = document.getElementById('stage-strip');
        this.statusEl = document.getElementById('connection-status');
        this.taskSelect = document.getElementById('task-select');
        this.taskPick = document.getElementById('task-pick');
        this.taskDot = document.getElementById('task-dot');
        this.toastsEl = document.getElementById('toasts');
        this.fileTask = document.getElementById('file-task');
        this.fileRefs = document.getElementById('file-refs');
        this.fileStage = document.getElementById('file-stage');
        // Results and Full Size share one comparison preference for the current page session.
        // Each result still supplies its own immutable source captured at generation time.
        this.sourceOverlay = { enabled: false, opacity: 50 };
        // A failed source is unavailable only for results using that URL, never for the whole list.
        this.failedOverlaySources = new Set();
        // Measure each original source once; explicit aspect choices need its intrinsic ratio.
        this.comparisonSourceSizes = new Map();
        this.viewerState = {
            open: false,
            index: 0,
            scale: 'fit',
            isDragging: false,
            panX: 0,
            panY: 0,
            startX: 0,
            startY: 0,
            touchStartX: 0,
            touchStartY: 0,
            lastTap: 0,
            token: 0,
            overlaySource: null
        };
        this.previewMaxH = readStorageJson(STORAGE_PREVIEW_H, 380);
        document.documentElement.style.setProperty('--preview-max-h', `${this.previewMaxH}px`);
    }

    task() {
        return this.tasks.get(this.activeId) || null;
    }

    provider(task = this.task()) {
        if (!task) return null;
        return this.providers.find((p) => p.id === task.state.selectedProviderId) || null;
    }

    normalizeComboTags(raw) {
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            return {
                provider: Array.isArray(raw.provider) ? raw.provider : [],
                family: Array.isArray(raw.family) ? raw.family : [],
                other: Array.isArray(raw.other) ? raw.other : []
            };
        }
        return { provider: [], family: [], other: [] };
    }

    persistCombo() {
        // The Recents toggle is session-only; normal provider-list preferences still persist.
        const savedCombo = { ...this.combo };
        delete savedCombo.recentOnly;
        writeStorageJson(STORAGE_COMBO, savedCombo);
    }

    persistFavs() {
        writeStorageJson(STORAGE_FAVS, [...this.favs]);
    }

    /** Record a submitted request immediately, even if the provider later returns an error. */
    rememberProvider(provider, task) {
        const entry = {
            providerId: provider.id,
            settings: P.captureRecentProviderSettings(provider, task.state.formState, this.paneSource)
        };
        this.recents = [entry, ...this.recents.filter(recent => recent.providerId !== provider.id)]
            .slice(0, MAX_RECENT_PROVIDERS);
    }

    toast(msg, type = 'error') {
        const el = document.createElement('div');
        el.className = `toast ${type}`;
        el.textContent = msg;
        this.toastsEl.appendChild(el);
        setTimeout(() => el.remove(), 5000);
    }

    setConnection(ok, custom) {
        const text = custom || (ok ? 'Connected' : 'Disconnected');
        this.statusEl.textContent = text;
        this.statusEl.title = text;
        this.statusEl.classList.toggle('ok', ok);
        this.statusEl.classList.toggle('bad', !ok);
    }

    async init() {
        this.bindShell();
        try {
            const env = await api.loadEnvironmentInfo();
            this.env.isLocal = env.isLocal;
            this.env.isMobile = env.isMobile;
            this.env.threadId = env.threadId;
            window.envInfo = this.env;
        } catch (err) {
            console.error('Environment check failed', err);
        }
        try {
            const data = await api.loadProviders();
            this.providers = data.providers || [];
        } catch (err) {
            console.error(err);
            this.toast('Failed to load configuration. Check server connection.');
        }
        this.startPolling();
        this.render();
    }

    bindShell() {
        this.mountViewer();
        // Observe only result images and their stages, never the absolutely positioned sources.
        // Rebuilding the cards reconnects these observations without retaining detached images.
        this.resultsResizeObserver = new ResizeObserver(() => this.syncResultsOverlayGeometry());
        this.paneResults.addEventListener('load', (e) => {
            if (e.target.matches('.result-image, .result-source-overlay')) this.syncResultsOverlayGeometry();
        }, true);
        this.paneResults.addEventListener('error', (e) => {
            if (!e.target.matches('.result-source-overlay')) return;
            this.handleSourceOverlayError(e.target);
        }, true);
        this.paneResults.addEventListener('click', (e) => this.onResultsClick(e));
        this.paneResults.addEventListener('dblclick', (e) => {
            const card = e.target.closest('[data-card]');
            if (card && e.target.closest('.card-stage')) {
                this.openViewer(parseInt(card.dataset.card, 10));
            }
        });
        this.paneResults.addEventListener('mousedown', (e) => {
            const card = e.target.closest('[data-card]');
            const filmItem = e.target.closest('[data-go]');
            let index = -1;
            if (card) index = parseInt(card.dataset.card, 10);
            else if (filmItem) index = parseInt(filmItem.dataset.go, 10);
            if (index === -1) return;
            const task = this.task();
            const res = task?.results?.[index];
            if (res) this.ensureResultData(res).catch(() => {});
        });
        this.paneResults.addEventListener('dragstart', (e) => {
            const card = e.target.closest('[data-card]');
            const filmItem = e.target.closest('[data-go]');
            let index = -1;
            if (card && !e.target.closest('button, a, input, select, textarea')) {
                index = parseInt(card.dataset.card, 10);
            } else if (filmItem) {
                index = parseInt(filmItem.dataset.go, 10);
            }
            if (index === -1) return;
            const task = this.task();
            const res = task?.results?.[index];
            if (!res || !res.image) return;

            e.dataTransfer.setData('text/plain', `res:${task.id}:${index}`);
            if (res._dataUrl) {
                e.dataTransfer.setData('wh/ref-image', res._dataUrl);
            }
            e.dataTransfer.effectAllowed = 'copy';

            if (this.env.isLocal && e.altKey && res._dataUrl) {
                if (tryElectronDrag(e, res._dataUrl)) {
                    e.preventDefault();
                }
            }
        });
        document.addEventListener('keydown', (e) => this.onResultsKey(e));
        document.getElementById('btn-t2i').addEventListener('click', () => this.createTextTask());
        document.getElementById('btn-image').addEventListener('click', () => this.fileTask.click());
        this.fileTask.addEventListener('change', async (e) => {
            await this.processExternalFiles(e.target.files);
            this.fileTask.value = '';
        });
        this.fileRefs.addEventListener('change', async (e) => {
            await this.addRefsFromFiles(e.target.files);
            this.fileRefs.value = '';
        });
        this.fileStage.addEventListener('change', async (e) => {
            const urls = await filesToDataUrls(e.target.files);
            this.globalImages.push(...urls);
            this.fileStage.value = '';
            this.renderStage();
            this.bindDnd();
        });
        this.taskSelect.addEventListener('change', (e) => this.activate(e.target.value));

        document.body.addEventListener('dragover', (e) => {
            e.preventDefault();
        });
        document.body.addEventListener('drop', (e) => {
            if (e.target.closest('#global-stage') || e.target.closest('#prompt-input')) return;
            // An open source pane owns the drop (refs). Empty source should create a task,
            // same as dropping on the results pane.
            if (e.target.closest('#pane-source') && this.task()) return;
            e.preventDefault();
            // Ordinary Stage drags carry image data instead of File objects. On Results they
            // create an independent task through the same API path as an external image drop.
            const stageToken = e.dataTransfer?.getData('text/plain').match(/^glb:(\d+)$/);
            if (stageToken && e.target.closest('#pane-results')) {
                const image = e.dataTransfer.getData('wh/ref-image') || this.globalImages[Number(stageToken[1])];
                if (image) this.createImageTask(image);
                return;
            }
            if (e.dataTransfer?.files?.length) this.processExternalFiles(e.dataTransfer.files);
        });

        document.addEventListener('paste', (e) => {
            const files = clipboardImageFiles(e.clipboardData);
            if (!files.length) return;
            if (this.tasks.size > 0) {
                e.preventDefault();
                e.stopPropagation();
                this.addRefsFromFiles(files);
            } else {
                this.processExternalFiles(files);
            }
        }, true);

        document.addEventListener('click', (e) => {
            if (this.comboOpen && !e.target.closest('.combo')) {
                this.comboOpen = false;
                this.renderSource(true);
                this.bindDnd();
            }
        });

        // Keep an open popup anchored when the page, source pane, or mobile keyboard moves.
        window.addEventListener('resize', () => this.scheduleComboPosition());
        document.addEventListener('scroll', (e) => {
            // Scrolling the popup's own lists must not move the popup or its parent pane.
            if (e.target instanceof Element && e.target.closest('.combo-panel')) return;
            this.scheduleComboPosition();
        }, true);
        window.visualViewport?.addEventListener('resize', () => this.scheduleComboPosition());
        window.visualViewport?.addEventListener('scroll', () => this.scheduleComboPosition());
        document.fonts?.addEventListener('loadingdone', () => this.scheduleComboPosition());

        this.stageEl.addEventListener('dragover', (e) => {
            const types = [...(e.dataTransfer?.types || [])];
            if (types.includes('Files') || types.includes('wh/ref-image') || types.includes('text/plain')) {
                e.preventDefault();
                this.stageEl.classList.add('drag-over');
            }
        });
        this.stageEl.addEventListener('dragleave', (e) => {
            if (!this.stageEl.contains(e.relatedTarget)) this.stageEl.classList.remove('drag-over');
        });
        this.stageEl.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.stageEl.classList.remove('drag-over');
            this.handleStageDrop(e);
        });
    }

    startPolling() {
        if (!this.env.isLocal) {
            this.pollOnce();
            return;
        }
        if (this.pollTimer) clearInterval(this.pollTimer);
        this.pollTimer = setInterval(() => this.pollOnce(), 2000);
        this.pollOnce();
    }

    async pollOnce() {
        try {
            const data = await api.pollQueue(this.env.threadId);
            const ids = data.tasks || [];
            if (ids.length) await this.handleNewTasks(ids);
            this.setConnection(true, this.env.isLocal ? null : 'Remote Access');
        } catch (err) {
            this.setConnection(false);
            if (err.name !== 'AbortError') console.warn('Polling failed', err);
        }
    }

    async handleNewTasks(taskIds) {
        try {
            await api.markOpened(taskIds);
        } catch (err) {
            console.error('mark_opened failed', err);
        }
        for (const id of taskIds) {
            if (this.tasks.has(id)) continue;
            try {
                const data = await api.getTask(id);
                this.mountTask(id, data);
            } catch (err) {
                console.error(`Failed to load task ${id}`, err);
            }
        }
    }

    mountTask(id, data, activate = true) {
        const color = TASK_COLORS[this.colorIndex % TASK_COLORS.length];
        this.colorIndex += 1;
        const isImg2Img = Boolean(data?.sourceImage);
        // Any I2I task starts at Match Input and one image; T2I tasks inherit the
        // last T2I aspect ratio and image count from the shared state.
        const initialAspectRatio = isImg2Img ? '' : this.sharedState.t2i.aspect_ratio;
        const initialNumImages = isImg2Img ? DEFAULT_NUM_IMAGES : this.sharedState.t2i.num_images;
        const task = {
            id,
            data,
            color,
            createdAt: new Date(),
            state: {
                selectedProviderId: null,
                // Fixed at creation: adding a reference later does not change it.
                // Only 't2i' tasks write aspect ratio / image count to the shared state.
                origin: isImg2Img ? 'i2i' : 't2i',
                formState: {
                    prompt: '',
                    num_images: initialNumImages,
                    aspect_ratio: initialAspectRatio
                },
                aspectRatioIntent: initialAspectRatio,
                references: [],
                useMask: true,
                viewMode: 'overlay'
            },
            results: [],
            selectedResult: 0
        };
        const preferred = this.providers.find((p) => p.id === this.combo.providerId);
        if (preferred && P.providerSupportsMode(preferred, P.effectiveGenerationMode(task))) {
            task.state.selectedProviderId = preferred.id;
        }
        this.tasks.set(id, task);
        this.taskOrder.unshift(id);
        if (activate) this.activate(id);
        else this.render();
    }

    activate(id) {
        this.activeId = id;
        this.comboOpen = false;
        this.closeViewer();
        this.render();
    }

    async createTextTask() {
        try {
            await api.createTask({ threadId: this.env.threadId });
            await this.pollOnce();
        } catch (err) {
            this.toast('Error creating task: ' + err.message);
        }
    }

    /** Create and activate an image task identically for uploaded files and Stage copies. */
    async createImageTask(image) {
        try {
            await api.createTask({ image, threadId: this.env.threadId });
            await this.pollOnce();
        } catch (err) {
            this.toast('Error creating task: ' + err.message);
        }
    }

    async processExternalFiles(fileList) {
        const file = Array.from(fileList || []).find((f) => f.type && f.type.startsWith('image/'));
        if (!file) {
            this.toast('No image found in the selection or clipboard.');
            return;
        }
        try {
            const image = await fileToDataUrl(file);
            await this.createImageTask(image);
        } catch (err) {
            this.toast('Error creating task: ' + err.message);
        }
    }

    async addRefsFromFiles(fileList) {
        const task = this.task();
        if (!task) {
            await this.processExternalFiles(fileList);
            return;
        }
        const urls = await filesToDataUrls(fileList);
        if (!urls.length) return;
        task.state.references.push(...urls);
        this.renderSource();
        this.bindDnd();
    }

    async ensureSourceData(task) {
        if (!task?.data?.sourceImage) return null;
        if (task._sourceDataUrl) return task._sourceDataUrl;
        task._sourceDataUrl = await urlToDataUrl(task.data.sourceImage);
        return task._sourceDataUrl;
    }

    async ensureResultData(res) {
        if (!res?.image) return null;
        if (res._dataUrl) return res._dataUrl;
        if (typeof res.image === 'string' && res.image.startsWith('data:')) {
            res._dataUrl = res.image;
            return res._dataUrl;
        }
        res._dataUrl = await urlToDataUrl(res.image);
        return res._dataUrl;
    }

    async handleStageDrop(e) {
        const plain = e.dataTransfer.getData('text/plain');
        const refImage = e.dataTransfer.getData('wh/ref-image');
        if (plain && plain.startsWith('ref:')) {
            const idx = parseInt(plain.slice(4), 10);
            const task = this.task();
            if (task?.state.references[idx]) {
                this.globalImages.push(task.state.references[idx]);
                this.renderStage();
                this.bindDnd();
            }
            return;
        }
        if (plain && plain.startsWith('src:')) {
            const task = this.tasks.get(plain.slice(4)) || this.task();
            try {
                const data = await this.ensureSourceData(task);
                if (data) {
                    this.globalImages.push(data);
                    this.renderStage();
                    this.bindDnd();
                }
            } catch (err) {
                this.toast('Could not add source to Stage');
            }
            return;
        }
        if (plain && plain.startsWith('res:')) {
            const parts = plain.slice(4).split(':');
            const taskId = parts[0];
            const resIdx = parseInt(parts[1], 10);
            const task = this.tasks.get(taskId) || this.task();
            const res = task?.results?.[resIdx];
            if (res?.image) {
                try {
                    const data = await this.ensureResultData(res);
                    if (data) {
                        this.globalImages.push(data);
                        this.renderStage();
                        this.bindDnd();
                    }
                } catch (err) {
                    this.toast('Could not add result to Stage');
                }
            }
            return;
        }
        if (refImage) {
            this.globalImages.push(refImage);
            this.renderStage();
            this.bindDnd();
            return;
        }
        if (plain && (plain.startsWith('data:image/') || plain.startsWith('http://') || plain.startsWith('https://') || plain.startsWith('/api/'))) {
            try {
                const data = plain.startsWith('data:') ? plain : await urlToDataUrl(plain);
                if (data) {
                    this.globalImages.push(data);
                    this.renderStage();
                    this.bindDnd();
                }
            } catch (err) {
                // fall through
            }
            return;
        }
        if (e.dataTransfer.files?.length) {
            const urls = await filesToDataUrls(e.dataTransfer.files);
            this.globalImages.push(...urls);
            this.renderStage();
            this.bindDnd();
        }
    }

    render() {
        const task = this.task();
        const hasResults = Boolean(task && task.results.length);
        this.appEl.classList.toggle('no-results', !hasResults);
        this.renderTopbar();
        this.renderStage();
        this.renderSource();
        this.renderResults();
        this.bindDnd();
    }

    renderTopbar() {
        if (!this.taskOrder.length) {
            this.taskPick.classList.add('hidden');
            this.taskSelect.innerHTML = '';
            return;
        }
        this.taskPick.classList.remove('hidden');
        this.taskSelect.innerHTML = this.taskOrder.map((id) => {
            const t = this.tasks.get(id);
            const t2i = t?.data?.sourceImage ? '' : '[T2I] ';
            const time = t?.createdAt ? t.createdAt.toLocaleTimeString() : '';
            return `<option value="${escapeHtml(id)}" ${id === this.activeId ? 'selected' : ''} style="color:${t.color}">${t2i}[Task ${escapeHtml(shortTaskId(id))}] @ ${escapeHtml(time)}</option>`;
        }).join('');
        const color = this.task()?.color || '#333';
        this.taskDot.style.background = color;
        this.taskSelect.style.color = color;
        this.appEl.style.borderTop = `3px solid ${color}`;
    }

    renderStage() {
        const localHint = this.env.isLocal ? ', Alt+Drag out' : '';
        const items = this.globalImages.map((img, i) => `
            <div class="thumb" draggable="true" data-index="${i}">
                <div class="thumb-badge">@glb${i + 1}</div>
                <img src="${img}" alt="" draggable="false">
                <button class="thumb-remove" type="button" data-remove-glb="${i}" aria-label="Remove">×</button>
            </div>
        `).join('');
        this.stageStrip.innerHTML = `
            ${items}
            <label class="thumb-add" title="Add to dump">+
                <input type="file" accept="image/*" multiple data-stage-upload>
            </label>
            ${this.globalImages.length === 0
                ? `<span class="stage-hint">Drop images here</span>`
                : `<span class="stage-hint">Drag into a task${escapeHtml(localHint)}</span>`}
        `;
        this.stageStrip.querySelectorAll('[data-remove-glb]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.globalImages.splice(parseInt(btn.dataset.removeGlb, 10), 1);
                this.renderStage();
                this.bindDnd();
            });
        });
        const upload = this.stageStrip.querySelector('[data-stage-upload]');
        if (upload) {
            upload.addEventListener('change', async (e) => {
                const urls = await filesToDataUrls(e.target.files);
                this.globalImages.push(...urls);
                this.renderStage();
                this.bindDnd();
            });
        }
    }

    filteredProviders(task) {
        const mode = task ? P.effectiveGenerationMode(task) : 't2i';
        // Recents are usage history, so every normal-list filter and sort is bypassed.
        // Keep those preferences untouched so leaving Recents restores the normal view.
        if (this.combo.recentOnly) {
            return this.recents.flatMap(recent => {
                const p = this.providers.find(provider => provider.id === recent.providerId);
                return p ? [{ p, recent, available: !task || P.providerSupportsMode(p, mode) }] : [];
            });
        }
        let list = this.providers.map(p => ({ p }));
        const q = String(this.combo.query || '').trim().toLowerCase();
        const tagsState = this.normalizeComboTags(this.combo.tags);

        if (this.combo.favOnly) list = list.filter(({ p }) => this.favs.has(p.id));
        if (q) {
            list = list.filter(({ p }) => (`${p.name} ${p.id} ${P.providerTags(p).join(' ')}`).toLowerCase().includes(q));
        }

        const selProviders = tagsState.provider;
        const selFamilies = tagsState.family;
        const selOther = tagsState.other;

        if (selProviders.length || selFamilies.length || selOther.length) {
            list = list.filter(({ p }) => {
                const cat = P.providerCategorizedTags(p);
                // OR within each group; AND across active groups
                const matchProvider = selProviders.length === 0 || selProviders.some((t) => cat.provider.includes(t));
                const matchFamily = selFamilies.length === 0 || selFamilies.some((t) => cat.family.includes(t));
                const matchOther = selOther.length === 0 || selOther.some((t) => cat.other.includes(t));
                return matchProvider && matchFamily && matchOther;
            });
        }

        const favRank = (p) => (this.favs.has(p.id) ? 0 : 1);
        list.sort(({ p: a }, { p: b }) => favRank(a) - favRank(b) || a.name.localeCompare(b.name));
        return list.map(row => ({ ...row, available: !task || P.providerSupportsMode(row.p, mode) }));
    }

    renderCombo(task, provider) {
        const selected = provider;
        const label = selected ? selected.name : 'Select a provider…';
        const starred = selected && this.favs.has(selected.id);
        const catTags = P.allCategorizedProviderTags(this.providers);
        const tagsState = this.normalizeComboTags(this.combo.tags);
        const rows = this.filteredProviders(task);

        const renderTagRow = (groupKey, groupLabel, list) => {
            if (!list || list.length === 0) return '';
            const selectedList = tagsState[groupKey] || [];
            const chips = list.map((t) => {
                const on = selectedList.includes(t);
                return `<button type="button" class="tag ${on ? 'on' : ''}" data-group="${groupKey}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`;
            }).join('');
            return `<div class="combo-tag-row">
                <span class="combo-tag-label">${escapeHtml(groupLabel)}</span>
                <div class="combo-tag-chips">${chips}</div>
            </div>`;
        };

        const tagRowsHtml = [
            renderTagRow('provider', 'Host', catTags.provider),
            renderTagRow('family', 'Family', catTags.family),
            renderTagRow('other', 'Other', catTags.other)
        ].filter(Boolean).join('');

        const items = rows.map(({ p, recent, available }) => {
            const isOn = task.state.selectedProviderId === p.id;
            const fav = this.favs.has(p.id);
            const pTags = P.providerTags(p).join(' · ');
            const suffix = available ? '' : ` · unavailable for ${P.effectiveGenerationMode(task).toUpperCase()}`;
            const settingsLabel = recent ? P.recentProviderSettingsLabel(p, recent.settings) : '';
            return `<li class="combo-item ${isOn ? 'is-on' : ''} ${available ? '' : 'is-off'}" data-provider="${escapeHtml(p.id)}" data-available="${available ? '1' : '0'}">
                <button type="button" class="star-btn ${fav ? 'on' : ''}" data-star="${escapeHtml(p.id)}" aria-label="Favorite">★</button>
                <div class="meta">
                    <div class="title">${escapeHtml(p.name)}</div>
                    ${settingsLabel ? `<div class="sub recent-settings" title="${escapeHtml(settingsLabel)}">${escapeHtml(settingsLabel)}</div>` : ''}
                    <div class="sub">${escapeHtml(pTags)}${escapeHtml(suffix)}</div>
                </div>
            </li>`;
        }).join('') || `<li class="combo-item"><div class="meta"><div class="sub">${this.combo.recentOnly && !this.recents.length ? 'No recent providers yet. Generate to add one.' : 'No models match.'}</div></div></li>`;

        return `
            <div class="combo ${this.comboOpen ? 'open' : ''}" id="provider-combo">
                <button type="button" class="combo-trigger" id="combo-trigger">
                    <span class="name">${escapeHtml(label)}</span>
                    ${starred ? '<span class="star">★</span>' : ''}
                </button>
                <div class="combo-panel">
                    <div class="combo-tools ${this.combo.recentOnly ? 'is-recents' : ''}">
                        ${this.combo.recentOnly ? '' : `<input type="search" id="combo-query" placeholder="Filter…" value="${escapeHtml(this.combo.query || '')}">
                        <label class="check"><input type="checkbox" id="combo-favs" ${this.combo.favOnly ? 'checked' : ''}> Fav</label>`}
                        <label class="check"><input type="checkbox" id="combo-recents" ${this.combo.recentOnly ? 'checked' : ''}> Recents</label>
                    </div>
                    ${!this.combo.recentOnly && tagRowsHtml ? `<div class="combo-tags">${tagRowsHtml}</div>` : ''}
                    <ul class="combo-list">${items}</ul>
                </div>
            </div>
        `;
    }

    renderDynamicParams(task, provider, position = 'before_prompt') {
        if (!provider) return '';
        let html = '';
        for (const p of provider.parameters || []) {
            if (p.alias === 'prompt' || p.alias === 'num_images') continue;
            // PRIVATE RUNTIME CONTRACT: `ui_position` is emitted only by the in-memory
            // CLI provider so its prompt-preservation toggle sits beside the prompt. It is
            // intentionally not part of the public disk-backed provider schema.
            const parameterPosition = p.ui_position === 'after_prompt'
                ? 'after_prompt'
                : 'before_prompt';
            if (parameterPosition !== position) continue;
            const val = P.resolveParamDefault(p, this.sharedState, task.state.formState, provider.id);
            task.state.formState[P.paramStateKey(p)] = val;
            if (p.alias === 'negative_prompt') continue;
            const attrs = `data-param-name="${escapeHtml(p.name)}" data-alias="${escapeHtml(p.alias || '')}"`;
            html += `<div class="field">`;
            if (p.type !== 'boolean') {
                html += `<label>${escapeHtml(p.label || p.name)}</label>`;
            }
            if (p.type === 'dropdown') {
                const vis = P.visibleDropdownOptions(p, val);
                html += `<select ${attrs}>`;
                vis.options.forEach((opt, i) => {
                    html += `<option value="${escapeHtml(opt.value)}" ${i === vis.selectedIndex ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`;
                });
                html += `</select>`;
            } else if (p.type === 'slider') {
                html += `<div class="slider-row"><input type="range" min="${p.min}" max="${p.max}" step="${p.step}" value="${val}" ${attrs}><span data-val="${escapeHtml(p.name)}">${escapeHtml(val)}</span></div>`;
            } else if (p.type === 'boolean') {
                html += `<label class="check"><input type="checkbox" ${val ? 'checked' : ''} ${attrs}> ${escapeHtml(p.label || p.name)}</label>`;
            } else if (p.type === 'string' && p.multiline) {
                html += `<textarea rows="3" ${attrs}>${escapeHtml(val ?? '')}</textarea>`;
            } else {
                const type = (p.type === 'integer' || p.type === 'number') ? 'number' : 'text';
                html += `<input type="${type}" value="${escapeHtml(val ?? '')}" ${attrs}>`;
            }
            html += `</div>`;
        }
        return html;
    }

    renderSource(preserveScroll = false) {
        // Combo interactions rebuild this pane; retain its scroll position while doing so.
        const scrollTop = preserveScroll ? this.paneSource.querySelector('.source-scroll')?.scrollTop || 0 : 0;
        // Restore the focused search before positioning its replacement popup. Otherwise filtering
        // while the keyboard covers the trigger would look like an unfocused, detached popup.
        const focusedQuery = preserveScroll && this.comboOpen && document.activeElement?.id === 'combo-query'
            ? { start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd }
            : null;
        const task = this.task();
        if (!task) {
            this.paneSource.innerHTML = `
                <div class="empty-board">
                    <h2>No task yet</h2>
                    <p>Waiting for Photoshop, or drop an image here.</p>
                    <div class="empty-actions">
                        <button class="btn btn-primary" type="button" data-act="t2i">New T2I</button>
                        <button class="btn" type="button" data-act="image">Select image</button>
                    </div>
                </div>`;
            this.paneSource.querySelector('[data-act="t2i"]').onclick = () => this.createTextTask();
            this.paneSource.querySelector('[data-act="image"]').onclick = () => this.fileTask.click();
            this.paneSource.ondragover = (e) => {
                if ([...(e.dataTransfer?.types || [])].includes('Files')) {
                    e.preventDefault();
                    this.paneSource.classList.add('drag-over');
                }
            };
            this.paneSource.ondragleave = (e) => {
                if (!this.paneSource.contains(e.relatedTarget)) this.paneSource.classList.remove('drag-over');
            };
            this.paneSource.ondrop = (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.paneSource.classList.remove('drag-over');
                if (e.dataTransfer?.files?.length) this.processExternalFiles(e.dataTransfer.files);
            };
            return;
        }

        const provider = this.provider(task);
        P.seedForceSeparate(task, this.sharedState);
        const paramsHtml = this.renderDynamicParams(task, provider);
        const afterPromptParamsHtml = this.renderDynamicParams(task, provider, 'after_prompt');
        const mode = P.effectiveGenerationMode(task);
        const ar = P.resolveAspectRatio(task, provider);
        const mask = P.maskCheckboxState(provider, task);
        const maxRefs = P.effectiveMaxRefs(provider, task);
        const refs = task.state.references || [];
        const overRefs = P.isRefLimitExceeded(provider, task);
        const hasSource = Boolean(task.data?.sourceImage);
        const hideToggles = !mask.use || !task.data?.maskImage;
        const hideOverlay = task.state.viewMode === 'source' || !mask.use;

        const preview = hasSource ? `
            <div class="preview-wrap ${this.sourceBgClass(task)}" id="source-preview">
                <div class="preview-inner">
                    <img class="source" id="source-img" draggable="true"
                        src="${getPreviewUrl(task.data.sourceImage)}"
                        style="visibility:${task.state.viewMode === 'mask' ? 'hidden' : 'visible'}">
                    ${task.data.maskImage ? `<img class="mask ${task.state.viewMode === 'overlay' ? 'overlay-mode' : ''}" src="${task.data.maskImage}" style="display:${hideOverlay ? 'none' : 'block'}">` : ''}
                </div>
            </div>
            <div class="preview-resizer" id="preview-resizer" title="Drag up/down to adjust height">
                <span class="resizer-bar"></span>
            </div>` : '';

        const modeUnsupported = Boolean(provider) && !P.providerSupportsMode(provider, mode);
        const notes = [
            { id: 'note-prompt-empty', t: 'Prompt is empty.', error: false, hide: !P.isPromptEmpty(task) },
            { id: 'note-ref-limit', t: `Too many references (${refs.length}/${maxRefs}). Server will only receive the first ${maxRefs}.`, error: false, hide: !overRefs },
            { id: 'note-mask', t: 'Provider requires a mask.', error: true, hide: !P.isMaskMissing(provider, task) },
            { id: 'note-mode', t: `Provider does not support ${mode.toUpperCase()} generation.`, error: true, hide: !modeUnsupported },
            { id: 'note-ar', t: 'Aspect ratio is required for Text-to-Image generation.', error: true, hide: !P.isAspectRatioMissing(task, provider) }
        ];

        const forceSingle = provider ? provider.single_image_per_request === true : false;
        const separateOn = forceSingle || !!task.state.formState.force_separate_requests;
        const numImages = task.state.formState.num_images || 1;
        const blocked = P.isGenerateBlocked(provider, task);

        this.paneSource.innerHTML = `
            <div class="source-scroll">
                <div class="row-tools" style="${hasSource ? '' : 'display:none'}">
                    <label class="check" style="visibility:${mask.show ? 'visible' : 'hidden'}">
                        <input type="checkbox" id="use-mask" ${mask.checked ? 'checked' : ''} ${mask.disabled ? 'disabled' : ''}> Use mask
                    </label>
                    <div class="seg" style="visibility:${hideToggles ? 'hidden' : 'visible'}">
                        <button type="button" data-view="source" class="${task.state.viewMode === 'source' ? 'active' : ''}">Image</button>
                        <button type="button" data-view="mask" class="${task.state.viewMode === 'mask' ? 'active' : ''}" ${task.data.maskImage ? '' : 'disabled'}>Mask</button>
                        <button type="button" data-view="overlay" class="${task.state.viewMode === 'overlay' ? 'active' : ''}" ${task.data.maskImage ? '' : 'disabled'}>Overlay</button>
                    </div>
                </div>
                ${preview}
                <div class="thumbs-box" id="ref-box" data-drop-target="refs">
                    <div class="thumbs-head ${overRefs ? 'is-over' : ''}">
                        <span id="refs-head">Refs ${maxRefs > 0 ? `(${refs.length}/${maxRefs})` : `(${refs.length})`}</span>
                        <span class="mode-chip" id="refs-mode">${mode === 'i2i' ? 'I2I' : 'T2I'}</span>
                    </div>
                    <p class="refs-hint" id="refs-hint"${hasSource ? ' hidden' : ''}>${escapeHtml(this.refsHintText(task))}</p>
                    <div class="thumb-strip" id="ref-strip">
                        ${refs.map((ref, i) => `
                            <div class="thumb" draggable="true" data-index="${i}">
                                <div class="thumb-badge">@image${i + 1}</div>
                                <img src="${ref}" alt="">
                                <button class="thumb-remove" type="button" data-remove-ref="${i}">×</button>
                            </div>`).join('')}
                        <label class="thumb-add">+<input type="file" accept="image/*" multiple id="ref-upload"></label>
                    </div>
                </div>
                <div class="field">
                    <label>Model - Provider</label>
                    ${this.renderCombo(task, provider)}
                </div>
                <div class="params ${paramsHtml ? '' : 'is-empty'}" id="dynamic-params">${paramsHtml}</div>
                <div class="field">
                    <label>Prompt</label>
                    <textarea id="prompt-input" rows="3" placeholder="Describe what you want…">${escapeHtml(task.state.formState.prompt || '')}</textarea>
                </div>
                <div class="params ${afterPromptParamsHtml ? '' : 'is-empty'}" id="after-prompt-params">${afterPromptParamsHtml}</div>
                <div class="field" id="neg-wrap" style="display:${provider?.supports_negative_prompt ? 'block' : 'none'}">
                    <label>Negative prompt</label>
                    <textarea id="neg-prompt-input" rows="2" placeholder="Avoid…">${escapeHtml(task.state.formState.negative_prompt || '')}</textarea>
                </div>
                <div class="notes" id="notes">${notes.map((n) => `<div class="note ${n.error ? 'error' : ''}"${n.id ? ` id="${n.id}"` : ''}${n.hide ? ' hidden' : ''}>${escapeHtml(n.t)}</div>`).join('')}</div>
                ${provider?.remarks ? `<div class="remarks">${provider.remarks}</div>` : ''}
            </div>
            <div class="generate-bar">
                <div class="field">
                    <!-- <label>Aspect</label> -->
                    <select id="aspect-ratio-select" ${ar.allowed.length === 0 ? 'disabled' : ''}>
                        ${ar.allowEmpty ? `<option value="" ${ar.effective === '' ? 'selected' : ''}>${ar.isT2I ? 'Auto' : 'Match Input'}</option>` : ''}
                        ${ar.allowed.map((r) => `<option value="${escapeHtml(r)}" ${ar.effective === r ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('')}
                    </select>
                </div>
                <div class="gen-cluster ${numImages > 1 ? 'is-multi' : ''}" id="gen-cluster">
                    <div class="gen-run">
                        <input type="number" id="num-images-input" class="gen-count" min="1" max="10"
                            value="${escapeHtml(numImages)}" title="Images to generate" aria-label="Number of images">
                        <button class="btn btn-primary" id="btn-generate" ${blocked ? 'disabled' : ''}><div style="display: flex; align-items: center; justify-content: center; margin: auto; gap: 4px;">${this.getMaskIcon(mask.show ? (mask.use ? 2 : 1) : 0)}<span>${numImages > 1 ? `Generate ×${escapeHtml(numImages)}` : 'Generate'}</span></div></button>
                    </div>
                    <label class="check gen-split" id="force-separate-row" ${numImages > 1 ? '' : 'hidden'}>
                        <input type="checkbox" id="force-separate" ${separateOn ? 'checked' : ''} ${forceSingle ? 'disabled' : ''}>
                        Each image in a separate request
                    </label>
                </div>
            </div>
        `;
        if (preserveScroll) this.paneSource.querySelector('.source-scroll').scrollTop = scrollTop;
        if (focusedQuery) {
            const query = this.paneSource.querySelector('#combo-query');
            query?.focus({ preventScroll: true });
            query?.setSelectionRange(focusedQuery.start, focusedQuery.end);
        }
        this.bindSourceEvents(task);
    }

    syncSourceWarnings(task) {
        const provider = this.provider(task);
        const mode = P.effectiveGenerationMode(task);
        const maxRefs = P.effectiveMaxRefs(provider, task);
        const count = task.state.references?.length ?? 0;
        const overRefs = P.isRefLimitExceeded(provider, task);
        const modeUnsupported = Boolean(provider) && !P.providerSupportsMode(provider, mode);

        const setNote = (id, hide, text) => {
            const el = this.paneSource.querySelector(`#${id}`);
            if (!el) return;
            el.hidden = hide;
            if (text != null) el.textContent = text;
        };
        setNote('note-prompt-empty', !P.isPromptEmpty(task));
        setNote(
            'note-ref-limit',
            !overRefs,
            `Too many references (${count}/${maxRefs}). Server will only receive the first ${maxRefs}.`
        );
        setNote('note-mask', !P.isMaskMissing(provider, task));
        setNote(
            'note-mode',
            !modeUnsupported,
            `Provider does not support ${mode.toUpperCase()} generation.`
        );
        setNote('note-ar', !P.isAspectRatioMissing(task, provider));

        const gen = this.paneSource.querySelector('#btn-generate');
        if (gen) gen.disabled = P.isGenerateBlocked(provider, task);
        this.syncGenerateCluster(task);

        const head = this.paneSource.querySelector('#refs-head');
        const headWrap = this.paneSource.querySelector('.thumbs-head');
        if (head) {
            if (headWrap) headWrap.classList.toggle('is-over', overRefs);
            head.textContent = maxRefs > 0 ? `Refs (${count}/${maxRefs})` : `Refs (${count})`;
        }
        const chip = this.paneSource.querySelector('#refs-mode');
        if (chip) chip.textContent = mode === 'i2i' ? 'I2I' : 'T2I';
        const hint = this.paneSource.querySelector('#refs-hint');
        if (hint) {
            const text = this.refsHintText(task);
            hint.hidden = !text;
            if (text) hint.textContent = text;
        }
    }

    refsHintText(task) {
        if (task.data?.sourceImage) return '';
        const n = task.state.references?.length ?? 0;
        if (n === 0) return 'Add one ref to switch this task to image-to-image.';
        return 'Image-to-image — the first ref is the source.';
    }

    getMaskIcon(maskState) {
        if (maskState === 2) {
            return `<svg class="icon mask-icon" viewBox="0 0 24 24"><path d="M2 12a5 5 0 0 0 5 5 8 8 0 0 1 5 2 8 8 0 0 1 5-2 5 5 0 0 0 5-5V7h-5a8 8 0 0 0-8 0H2v5z"/><path d="M6 11c1.5 0 3 .5 3 2-2 0-3 0-3-2z"/><path d="M18 11c-1.5 0-3 .5-3 2 2 0 3 0 3-2z"/></svg>`;
        } else if (maskState === 1) {
            return `<svg class="icon mask-icon" viewBox="0 0 24 24"><path d="M2 12a5 5 0 0 0 5 5 8 8 0 0 1 5 2 8 8 0 0 1 5-2 5 5 0 0 0 5-5V7h-5a8 8 0 0 0-8 0H2v5z"/><path d="M6 11c1.5 0 3 .5 3 2-2 0-3 0-3-2z"/><path d="M18 11c-1.5 0-3 .5-3 2 2 0 3 0 3-2z"/><line x1="3" y1="3" x2="21" y2="21"/></svg>`;
        }
        //return `<svg class="icon" viewBox="0 0 24 24" style="visibility: hidden;"></svg>`;
        return '';
    }

    syncGenerateCluster(task) {
        const n = Math.min(10, Math.max(1, task.state.formState.num_images || 1));
        const cluster = this.paneSource.querySelector('#gen-cluster');
        if (cluster) cluster.classList.toggle('is-multi', n > 1);

        const provider = this.provider(task);
        const mask = P.maskCheckboxState(provider, task);
        const maskState = mask.show ? (mask.use ? 2 : 1) : 0;
        const btnText = n > 1 ? `Generate ×${n}` : 'Generate';
        const iconSvg = this.getMaskIcon(maskState);

        const btn = this.paneSource.querySelector('#btn-generate');
        if (btn) {
            const blocked = btn.disabled;
            btn.innerHTML = `<div style="display: flex; align-items: center; justify-content: center; margin: auto; gap: 4px;">${iconSvg}<span>${btnText}</span></div>`;
            btn.disabled = blocked;
        }
        const splitRow = this.paneSource.querySelector('#force-separate-row');
        if (splitRow) splitRow.hidden = n <= 1;
        const num = this.paneSource.querySelector('#num-images-input');
        if (num && Number(num.value) !== n) num.value = n;
    }

    bindSourceEvents(task) {
        this.paneSource.querySelectorAll('[data-view]').forEach((btn) => {
            btn.onclick = () => {
                task.state.viewMode = btn.dataset.view;
                this.renderSource();
                this.bindDnd();
            };
        });
        const maskCb = this.paneSource.querySelector('#use-mask');
        if (maskCb) {
            maskCb.onchange = () => {
                task.state.useMask = maskCb.checked;
                this.renderSource();
                this.bindDnd();
            };
        }
        const prompt = this.paneSource.querySelector('#prompt-input');
        if (prompt) {
            prompt.oninput = () => {
                task.state.formState.prompt = prompt.value;
                this.syncSourceWarnings(task);
            };
        }
        const neg = this.paneSource.querySelector('#neg-prompt-input');
        if (neg) {
            neg.oninput = () => { task.state.formState.negative_prompt = neg.value; };
        }
        const num = this.paneSource.querySelector('#num-images-input');
        if (num) {
            num.oninput = () => {
                let n = parseInt(num.value, 10) || 1;
                if (n < 1) n = 1;
                if (n > 10) n = 10;
                task.state.formState.num_images = n;
                if (task.state.origin === 't2i') this.sharedState.t2i.num_images = n;
                this.syncGenerateCluster(task);
            };
        }
        const arSel = this.paneSource.querySelector('#aspect-ratio-select');
        if (arSel) {
            arSel.onchange = () => {
                task.state.formState.aspect_ratio = arSel.value;
                task.state.aspectRatioIntent = arSel.value;
                if (task.state.origin === 't2i') this.sharedState.t2i.aspect_ratio = arSel.value;
                this.syncSourceWarnings(task);
            };
        }
        const sep = this.paneSource.querySelector('#force-separate');
        if (sep) {
            sep.onchange = () => {
                task.state.formState.force_separate_requests = sep.checked;
                this.sharedState.force_separate_requests = sep.checked;
            };
        }
        const gen = this.paneSource.querySelector('#btn-generate');
        if (gen) gen.onclick = () => this.handleGenerate();

        this.paneSource.querySelectorAll('[data-remove-ref]').forEach((btn) => {
            btn.onclick = () => {
                task.state.references.splice(parseInt(btn.dataset.removeRef, 10), 1);
                this.renderSource();
                this.bindDnd();
            };
        });
        const refUpload = this.paneSource.querySelector('#ref-upload');
        if (refUpload) {
            refUpload.onchange = (e) => this.addRefsFromFiles(e.target.files);
        }

        this.paneSource.oninput = (e) => {
            const t = e.target;
            if (!t.dataset?.paramName) return;
            const alias = t.dataset.alias;
            let val = t.type === 'checkbox' ? t.checked : (t.type === 'number' || t.type === 'range' ? parseFloat(t.value) : t.value);
            P.applyParamValue(task, this.sharedState, task.state.selectedProviderId, t.dataset.paramName, alias || '', val);
            if (t.type === 'range') {
                const lab = this.paneSource.querySelector(`[data-val="${t.dataset.paramName}"]`);
                if (lab) lab.textContent = val;
            }
            const provider = this.provider(task);
            const hitsDepends = (config) => config && typeof config === 'object'
                && (config.depends_on === alias || config.depends_on === t.dataset.paramName);
            if (hitsDepends(provider?.max_reference_images) || hitsDepends(provider?.allowed_aspect_ratios)) {
                this.renderSource();
                this.bindDnd();
                return;
            }
            this.syncSourceWarnings(task);
        };

        const srcImg = this.paneSource.querySelector('#source-img');
        if (srcImg) {
            // A late source-image load can shift the combo button without resizing the window.
            srcImg.addEventListener('load', () => this.scheduleComboPosition());
            srcImg.addEventListener('mousedown', () => { this.ensureSourceData(task).catch(() => { }); });
            srcImg.addEventListener('dragstart', (e) => {
                e.dataTransfer.setData('text/plain', `src:${task.id}`);
                e.dataTransfer.effectAllowed = 'copy';
                if (this.env.isLocal && e.altKey && task._sourceDataUrl) {
                    if (tryElectronDrag(e, task._sourceDataUrl)) {
                        e.preventDefault();
                    }
                }
            });
        }

        const resizer = this.paneSource.querySelector('#preview-resizer');
        if (resizer) {
            resizer.onpointerdown = (e) => {
                e.preventDefault();
                resizer.setPointerCapture(e.pointerId);
                resizer.classList.add('is-dragging');
                const startY = e.clientY;
                const img = this.paneSource.querySelector('#source-img');
                const startH = img ? img.offsetHeight : (this.previewMaxH || 380);

                const onPointerMove = (moveEvt) => {
                    const delta = moveEvt.clientY - startY;
                    const newH = Math.max(160, Math.min(560, Math.round(startH + delta)));
                    this.previewMaxH = newH;
                    document.documentElement.style.setProperty('--preview-max-h', `${newH}px`);
                };

                const onPointerUp = (upEvt) => {
                    try {
                        resizer.releasePointerCapture(upEvt.pointerId);
                    } catch (_) { }
                    resizer.classList.remove('is-dragging');
                    window.removeEventListener('pointermove', onPointerMove);
                    window.removeEventListener('pointerup', onPointerUp);
                    window.removeEventListener('pointercancel', onPointerUp);
                    writeStorageJson(STORAGE_PREVIEW_H, this.previewMaxH);
                };

                window.addEventListener('pointermove', onPointerMove);
                window.addEventListener('pointerup', onPointerUp);
                window.addEventListener('pointercancel', onPointerUp);
            };
        }

        this.bindCombo(task);

        this.paneSource.classList.remove('drag-over');
        this.paneSource.ondragleave = null;
        this.paneSource.ondragover = (e) => {
            const types = [...(e.dataTransfer?.types || [])];
            if (types.includes('Files') || types.includes('wh/ref-image')) {
                e.preventDefault();
            }
        };
        this.paneSource.ondrop = (e) => {
            if (e.target.closest('#ref-strip') || e.target.closest('#prompt-input')) return;
            const types = [...(e.dataTransfer?.types || [])];
            const refImage = e.dataTransfer.getData('wh/ref-image');
            if (types.includes('Files') || refImage) {
                e.preventDefault();
                e.stopPropagation();
                if (refImage) {
                    task.state.references.push(refImage);
                    this.renderSource();
                    this.bindDnd();
                } else if (e.dataTransfer.files?.length) {
                    this.addRefsFromFiles(e.dataTransfer.files);
                }
            }
        };

        const refBox = this.paneSource.querySelector('#ref-box');
        if (refBox) {
            ['dragenter', 'dragover'].forEach((n) => {
                refBox.addEventListener(n, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    refBox.classList.add('drag-over');
                });
            });
            refBox.addEventListener('dragleave', (e) => {
                if (!refBox.contains(e.relatedTarget)) refBox.classList.remove('drag-over');
            });
            refBox.addEventListener('drop', (e) => {
                const internal = e.dataTransfer.getData('text/plain');
                if (internal && internal.startsWith('ref:')) return;
                e.preventDefault();
                e.stopPropagation();
                refBox.classList.remove('drag-over');
                const refImage = e.dataTransfer.getData('wh/ref-image');
                if (refImage) {
                    task.state.references.push(refImage);
                    this.renderSource();
                    this.bindDnd();
                    return;
                }
                if (internal && internal.startsWith('res:')) {
                    const parts = internal.slice(4).split(':');
                    const taskId = parts[0];
                    const resIdx = parseInt(parts[1], 10);
                    const t = this.tasks.get(taskId) || this.task();
                    const res = t?.results?.[resIdx];
                    if (res?.image) {
                        this.ensureResultData(res).then((data) => {
                            if (data) {
                                task.state.references.push(data);
                                this.renderSource();
                                this.bindDnd();
                            }
                        }).catch(() => {});
                    }
                    return;
                }
                if (e.dataTransfer.files?.length) this.addRefsFromFiles(e.dataTransfer.files);
            });
        }
    }

    /** Coalesce viewport and scrolling events into a single layout measurement per frame. */
    scheduleComboPosition() {
        if (!this.comboOpen || this.comboPositionFrame !== null) return;
        this.comboPositionFrame = requestAnimationFrame(() => {
            this.comboPositionFrame = null;
            this.positionProviderCombo();
        });
    }

    /**
     * Place the entire popup in the visible viewport without enlarging the source scroller.
     * Prefer the normal position below the button, then above, and shrink its internal lists
     * when neither side can hold the popup at its natural height.
     */
    positionProviderCombo() {
        if (!this.comboOpen) return;
        const combo = this.paneSource.querySelector('#provider-combo');
        const trigger = combo?.querySelector('#combo-trigger');
        const panel = combo?.querySelector('.combo-panel');
        if (!trigger || !panel) return;

        // Visual viewport bounds also account for a phone's on-screen keyboard and zoom.
        const viewport = window.visualViewport;
        const margin = 8;
        const gap = 4;
        const left = (viewport?.offsetLeft || 0) + margin;
        const top = (viewport?.offsetTop || 0) + margin;
        const width = Math.max(1, (viewport?.width || window.innerWidth) - margin * 2);
        const height = Math.max(1, (viewport?.height || window.innerHeight) - margin * 2);
        const right = left + width;
        const bottom = top + height;
        const anchor = trigger.getBoundingClientRect();
        const scroller = combo.closest('.source-scroll')?.getBoundingClientRect();
        const editingSearch = panel.querySelector('#combo-query') === document.activeElement;

        // A keyboard can hide the trigger while search remains usable above it. Keep editing
        // alive in that case, but still close an unfocused popup when its trigger scrolls away.
        if (!editingSearch && (anchor.bottom <= Math.max(top, scroller?.top ?? top)
            || anchor.top >= Math.min(bottom, scroller?.bottom ?? bottom))) {
            this.comboOpen = false;
            this.renderSource(true);
            this.bindDnd();
            return;
        }

        panel.style.width = `${Math.min(anchor.width, width)}px`;
        panel.style.left = `${Math.max(left, Math.min(anchor.left, right - Math.min(anchor.width, width)))}px`;
        // Reset the previous cap before measuring a filtered or resized popup's natural height.
        panel.style.maxHeight = 'none';
        const naturalHeight = panel.getBoundingClientRect().height;
        // An occluded trigger may sit beyond either viewport edge. Cap both candidate spaces
        // to the visible area so even a focused popup cannot extend behind the keyboard.
        const below = Math.max(0, bottom - Math.max(top, anchor.bottom + gap));
        const above = Math.max(0, Math.min(bottom, anchor.top - gap) - top);
        const openBelow = below >= naturalHeight || below >= above;
        let available = openBelow ? below : above;
        let panelTop = openBelow ? anchor.bottom + gap : anchor.top - gap - Math.min(naturalHeight, above);

        // In a very short viewport, allow overlap with the button to keep controls usable.
        if (available < Math.min(160, height)) {
            available = height;
            panelTop = Math.max(top, Math.min(anchor.bottom + gap, bottom - Math.min(naturalHeight, height)));
        }
        panel.style.maxHeight = `${available}px`;
        panel.style.top = `${Math.max(top, Math.min(panelTop, bottom - Math.min(naturalHeight, available)))}px`;
    }

    bindCombo(task) {
        const combo = this.paneSource.querySelector('#provider-combo');
        if (!combo) return;
        const trigger = combo.querySelector('#combo-trigger');
        trigger.onclick = (e) => {
            e.stopPropagation();
            this.comboOpen = !this.comboOpen;
            this.renderSource(true);
            this.bindDnd();
        };
        const query = combo.querySelector('#combo-query');
        if (query) {
            query.addEventListener('input', () => {
                this.combo.query = query.value;
                this.persistCombo();
                this.comboOpen = true;
                this.renderSource(true);
                this.bindDnd();
            });
        }
        const favOnly = combo.querySelector('#combo-favs');
        if (favOnly) {
            favOnly.onchange = () => {
                this.combo.favOnly = favOnly.checked;
                this.persistCombo();
                this.comboOpen = true;
                this.renderSource(true);
                this.bindDnd();
            };
        }
        const recents = combo.querySelector('#combo-recents');
        if (recents) {
            recents.onchange = () => {
                this.combo.recentOnly = recents.checked;
                this.persistCombo();
                this.comboOpen = true;
                this.renderSource(true);
                this.bindDnd();
            };
        }
        combo.querySelectorAll('[data-tag]').forEach((chip) => {
            chip.onclick = (e) => {
                e.stopPropagation();
                const group = chip.dataset.group || 'other';
                const t = chip.dataset.tag;
                const tagsState = this.normalizeComboTags(this.combo.tags);
                const set = new Set(tagsState[group] || []);
                if (set.has(t)) set.delete(t);
                else set.add(t);
                tagsState[group] = [...set];
                this.combo.tags = tagsState;
                this.persistCombo();
                this.comboOpen = true;
                this.renderSource(true);
                this.bindDnd();
            };
        });
        combo.querySelectorAll('[data-star]').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const id = btn.dataset.star;
                if (this.favs.has(id)) this.favs.delete(id);
                else this.favs.add(id);
                this.persistFavs();
                this.comboOpen = true;
                this.renderSource(true);
                this.bindDnd();
            };
        });
        combo.querySelectorAll('.combo-item[data-provider]').forEach((row) => {
            row.onclick = (e) => {
                if (e.target.closest('[data-star]')) return;
                if (row.dataset.available !== '1') return;
                task.state.selectedProviderId = row.dataset.provider;
                if (this.combo.recentOnly) {
                    const recent = this.recents.find(entry => entry.providerId === row.dataset.provider);
                    const provider = this.provider(task);
                    if (recent && provider) P.restoreRecentProviderSettings(provider, recent.settings, task, this.sharedState);
                }
                this.combo.providerId = row.dataset.provider;
                this.persistCombo();
                this.comboOpen = false;
                this.renderSource(true);
                this.bindDnd();
            };
        });
        this.positionProviderCombo();
    }

    onResultsClick(e) {
        const task = this.task();
        if (!task) return;
        const zoom = e.target.closest('[data-zoom]');
        if (zoom) {
            this.openViewer(parseInt(zoom.dataset.zoom, 10));
            return;
        }
        const go = e.target.closest('[data-go]');
        if (go) {
            this.selectResult(parseInt(go.dataset.go, 10));
            return;
        }
        const copy = e.target.closest('[data-copy]');
        if (copy) {
            this.handleCopy(task.results[parseInt(copy.dataset.copy, 10)], copy);
            return;
        }
        const regen = e.target.closest('[data-regen]');
        if (regen) {
            this.handleRegen(task.results[parseInt(regen.dataset.regen, 10)]);
            return;
        }
        const neu = e.target.closest('[data-newtask]');
        if (neu) {
            this.handleNewTaskFromResult(task.results[parseInt(neu.dataset.newtask, 10)], neu);
            return;
        }
        const paramsToggle = e.target.closest('[data-params-toggle]');
        if (paramsToggle) {
            const card = paramsToggle.closest('[data-card]');
            if (card) {
                // Keep the disclosure state and its accessible name in sync with the panel.
                const expanded = card.classList.toggle('params-open');
                const label = expanded ? 'Hide info' : 'Show info';
                paramsToggle.setAttribute('aria-expanded', String(expanded));
                paramsToggle.setAttribute('aria-label', label);
                paramsToggle.title = label;
            }
            return;
        }
        const card = e.target.closest('[data-card]');
        if (card && !e.target.closest('a, button')) {
            this.selectResult(parseInt(card.dataset.card, 10));
        }
    }

    onResultsKey(e) {
        if (this.viewerState?.open) {
            if (e.key === 'Escape') {
                e.preventDefault();
                this.closeViewer();
                return;
            }
            // Text fields retain all typing. A range retains native adjustment keys while
            // still allowing the viewer's F/1 scale shortcuts after opacity was changed.
            const onRange = e.target.matches('input[type="range"]');
            if (!onRange && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
            if (onRange && e.key.startsWith('Arrow')) return;
            if (e.key === 'ArrowLeft') {
                e.preventDefault();
                this.viewerNav(-1);
                return;
            }
            if (e.key === 'ArrowRight') {
                e.preventDefault();
                this.viewerNav(1);
                return;
            }
            if (e.key.toLowerCase() === 'f' || e.key === '1') {
                e.preventDefault();
                this.toggleViewerScale();
                return;
            }
            return;
        }
        if (this.comboOpen && e.key === 'Escape') {
            e.preventDefault();
            this.comboOpen = false;
            this.renderSource(true);
            this.bindDnd();
            this.paneSource.querySelector('#combo-trigger')?.focus({ preventScroll: true });
            return;
        }
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
        if (this.comboOpen) return;
        const task = this.task();
        if (!task?.results.length) return;
        e.preventDefault();
        const current = Number.isInteger(task.selectedResult) ? task.selectedResult : 0;
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        const next = Math.max(0, Math.min(task.results.length - 1, current + delta));
        this.selectResult(next);
    }

    /** Build identical comparison controls for the gallery and the Full Size toolbar. */
    sourceOverlayControlsHtml(prefix, extraClass = '') {
        return `<fieldset class="source-overlay-controls ${extraClass}" id="${prefix}-overlay-controls" aria-label="Source overlay controls" disabled>
            <button class="btn btn-sm source-overlay-btn" id="${prefix}-btn-overlay" type="button" aria-pressed="false" title="Overlay the source image">Source overlay</button>
            <label class="source-overlay-opacity" title="Source overlay opacity">
                <span>Opacity</span>
                <input id="${prefix}-overlay-opacity" type="range" min="0" max="100" value="50" aria-label="Source overlay opacity" disabled>
                <output id="${prefix}-overlay-value" for="${prefix}-overlay-opacity">50%</output>
            </label>
        </fieldset>`;
    }

    /** Both sets of controls edit the same state without rebuilding or reloading the cards. */
    bindSourceOverlayControls(prefix) {
        const controls = document.getElementById(`${prefix}-overlay-controls`);
        const range = document.getElementById(`${prefix}-overlay-opacity`);
        document.getElementById(`${prefix}-btn-overlay`).onclick = () => {
            if (controls.disabled) return;
            this.sourceOverlay.enabled = !this.sourceOverlay.enabled;
            this.updateSourceOverlay();
        };
        range.oninput = () => {
            this.sourceOverlay.opacity = Number(range.value);
            this.updateSourceOverlay();
        };
    }

    /** Availability is local to each surface; the saved toggle and opacity remain shared. */
    updateSourceOverlayControls(prefix, available, unavailableReason = "Source overlay requires an input image. Use Match Input or the input image's aspect ratio.") {
        const controls = document.getElementById(`${prefix}-overlay-controls`);
        if (!controls) return;
        const enabled = available && this.sourceOverlay.enabled;
        controls.disabled = !available;
        controls.title = available ? '' : unavailableReason;
        document.getElementById(`${prefix}-btn-overlay`).setAttribute('aria-pressed', String(enabled));
        const range = document.getElementById(`${prefix}-overlay-opacity`);
        range.disabled = !enabled;
        range.value = String(this.sourceOverlay.opacity);
        document.getElementById(`${prefix}-overlay-value`).value = `${this.sourceOverlay.opacity}%`;
    }

    updateSourceOverlay() {
        this.updateResultsOverlay();
        if (this.viewerState.open) this.updateViewerOverlay();
    }

    /**
     * Resolve comparison from the saved source and requested ratio, never the current form.
     * Match Input remains immediately eligible. Explicit ratios use the same global-list
     * classification as Info; exact and approximate labels such as "16:9" and "~16:9"
     * represent the same aspect for overlay availability.
     */
    comparisonSource(res) {
        const source = res?._comparisonSource;
        if (!source || this.failedOverlaySources.has(source)) return null;
        const aspect = res._comparisonAspectRatio;
        if (!aspect) return source;
        const ratio = String(aspect).trim().replace(/^~\s*/, '').match(/^([1-9]\d*):([1-9]\d*)$/);
        if (!ratio) return null;
        const [width, height] = ratio.slice(1).map(Number);
        if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
        const size = this.measureComparisonSource(source);
        // Normalize both sides through the established list, preserving equivalent fractions
        // and orientation while ignoring only the exact/approximate distinction shown by Info.
        const actual = imageAspectRatioLabel(size.width, size.height)?.replace(/^~/, '');
        const requested = imageAspectRatioLabel(width, height)?.replace(/^~/, '');
        return actual && actual === requested ? source : null;
    }

    /**
     * Load original dimensions in the background without delaying the generation request.
     * A shared cache covers batches and repeat requests using the same source. Once metadata
     * arrives, refresh controls and markers in place so selection and scrolling stay intact.
     */
    measureComparisonSource(source) {
        const cached = this.comparisonSourceSizes.get(source);
        if (cached) return cached;
        const size = { width: 0, height: 0 };
        this.comparisonSourceSizes.set(source, size);
        const image = new Image();
        image.onload = () => {
            size.width = image.naturalWidth;
            size.height = image.naturalHeight;
            this.updateSourceOverlay();
        };
        image.onerror = () => this.handleSourceOverlayError(image);
        // Never substitute filePreview: its resized pixels are not the source's dimensions.
        image.src = source;
        return size;
    }

    /** Suppress only the failed URL and report it once, even if several cards share its source. */
    handleSourceOverlayError(image) {
        const source = image.getAttribute('src');
        // A queued error from a previous request must not invalidate a new or cleared source.
        if (!source || !image.complete || image.naturalWidth || this.failedOverlaySources.has(source)) return;
        this.failedOverlaySources.add(source);
        this.updateSourceOverlay();
        this.toast('Could not load the source image for comparison.');
    }

    /** Keep the single toolbar outside the horizontally scrolling card layer. */
    resultsGalleryHtml(cards = '', thumbs = '') {
        return `<div class="results-gallery">
            <div class="carousel" id="carousel">${cards}</div>
            ${this.sourceOverlayControlsHtml('results', 'results-overlay-controls')}
        </div><div class="film" id="film" data-task-id="${escapeHtml(this.activeId || '')}">${thumbs}</div>`;
    }

    /** Remember the user's thumbnail position before appending or rebuilding the strip. */
    captureFilmScroll() {
        const film = this.paneResults.querySelector('#film');
        if (!film) return null;
        const remaining = film.scrollWidth - film.clientWidth - film.scrollLeft;
        return {
            taskId: film.dataset.taskId,
            left: film.scrollLeft,
            count: film.childElementCount,
            // Follow when the visible right edge is within the last 10% of the content.
            // A strip without overflow also follows as soon as new thumbnails make it scrollable.
            nearEnd: remaining <= Math.max(1, film.scrollWidth * 0.1)
        };
    }

    /** Reveal new thumbnails only for a user already following the end of this task's strip. */
    restoreFilmScroll(previous) {
        const film = this.paneResults.querySelector('#film');
        if (!previous || !film || previous.taskId !== film.dataset.taskId) return;
        const added = film.childElementCount > previous.count;
        // Set the position after layout, without a smooth animation that could lag behind a batch.
        // Replacing a pending slot preserves manual scrolling because its thumbnail count is unchanged.
        film.scrollLeft = added && previous.nearEnd ? film.scrollWidth : previous.left;
    }

    /** Reconnect geometry tracking after complete renders and incremental card replacement. */
    refreshResultsOverlay() {
        this.resultsResizeObserver.disconnect();
        this.paneResults.querySelectorAll('.result-image').forEach(image => {
            this.resultsResizeObserver.observe(image);
            this.resultsResizeObserver.observe(image.parentElement);
        });
        this.bindSourceOverlayControls('results');
        this.updateResultsOverlay();
    }

    /** A mixed history stays controllable while at least one completed result supports comparison. */
    updateResultsOverlay() {
        const results = this.task()?.results || [];
        const available = results.some(res => res.image && this.comparisonSource(res) && res.status !== 'error' && res.status !== 'generating');
        const hasFailedSource = results.some(res => this.failedOverlaySources.has(res._comparisonSource));
        this.updateSourceOverlayControls('results', available, hasFailedSource
            ? 'Source images could not be loaded.' : undefined);
        this.paneResults.querySelectorAll('.result-source-overlay').forEach(source => {
            const index = Number(source.closest('[data-card]').dataset.card);
            const url = this.comparisonSource(results[index]);
            if (this.sourceOverlay.enabled && url) {
                // Defer loading until comparison is requested and keep the same image while sliding opacity.
                if (source.getAttribute('src') !== url) source.src = url;
            } else {
                source.removeAttribute('src');
            }
        });
        this.syncResultsOverlayGeometry();
    }

    /** Match each source to its own rendered image, including letterboxing and viewport resizing. */
    syncResultsOverlayGeometry() {
        // Metadata can wrap independently of the viewport width. Keep Info above its entire
        // toolbar, including extra action rows, so the disclosure button remains reachable.
        this.paneResults.querySelectorAll('.card-meta').forEach(meta => {
            meta.closest('.card').style.setProperty('--card-meta-height', `${meta.getBoundingClientRect().height}px`);
        });
        this.paneResults.querySelectorAll('.result-source-overlay').forEach(source => {
            const stage = source.parentElement;
            const image = stage.querySelector('.result-image');
            const visible = this.sourceOverlay.enabled && source.hasAttribute('src')
                && source.complete && source.naturalWidth && image.complete && image.naturalWidth;
            source.hidden = !visible;
            const badge = stage.querySelector('.source-overlay-badge');
            // An enabled comparison at zero opacity has no visible source to mark.
            badge.hidden = !visible || this.sourceOverlay.opacity <= 0;
            if (!visible) return;
            const rect = image.getBoundingClientRect();
            const stageRect = stage.getBoundingClientRect();
            source.style.left = `${rect.left - stageRect.left}px`;
            source.style.top = `${rect.top - stageRect.top}px`;
            source.style.width = `${rect.width}px`;
            source.style.height = `${rect.height}px`;
            source.style.opacity = String(this.sourceOverlay.opacity / 100);
            this.positionOverlayBadge(badge, rect, stageRect);
        });
        // Film markers report the same applied state as the corresponding image, including
        // loading failures and zero opacity. Updating them in place preserves strip scrolling.
        this.paneResults.querySelectorAll('#film .film-overlay-badge').forEach(marker => {
            const index = marker.closest('[data-go]').dataset.go;
            const imageBadge = this.paneResults.querySelector(`[data-card="${index}"] .source-overlay-badge`);
            marker.hidden = !imageBadge || imageBadge.hidden;
        });
    }

    /**
     * Mark the lower-left corner of the image, rather than its surrounding letterbox.
     * Clamp to the stage's visible image area so Full Size keeps the badge in view at 100%.
     * The marker is independent of source opacity and never intercepts image gestures.
     */
    positionOverlayBadge(badge, imageRect, stageRect) {
        if (badge.hidden) return;
        const left = Math.max(imageRect.left, stageRect.left);
        const right = Math.min(imageRect.right, stageRect.right);
        const top = Math.max(imageRect.top, stageRect.top);
        const bottom = Math.min(imageRect.bottom, stageRect.bottom);
        if (right <= left || bottom <= top) {
            badge.hidden = true;
            return;
        }
        // CSS translates the marker upward by its own height from this bottom inset.
        badge.style.left = `${left - stageRect.left + 9}px`;
        badge.style.top = `${bottom - stageRect.top - 9}px`;
    }

    renderResults() {
        const task = this.task();
        const filmScroll = this.captureFilmScroll();
        this.resultsResizeObserver.disconnect();
        if (!task || !task.results.length) {
            this.paneResults.innerHTML = `
                <div class="empty-board">
                    <h2>Results</h2>
                    <p>Generate to fill this pane. The image stays on screen — no page scroll.</p>
                </div>`;
            return;
        }
        const isLocal = this.env.isLocal;
        const cards = task.results.map((res, i) => this.resultCard(res, i, i === task.selectedResult, isLocal)).join('');
        const thumbs = task.results.map((res, i) => this.filmThumb(res, i, i === task.selectedResult, isLocal)).join('');
        this.paneResults.innerHTML = this.resultsGalleryHtml(cards, thumbs);
        this.refreshResultsOverlay();
        this.scrollCarouselTo(task.selectedResult, 'auto');
        this.restoreFilmScroll(filmScroll);
    }

    ensureCarousel() {
        if (this.paneResults.querySelector('#carousel')) return;
        this.paneResults.innerHTML = this.resultsGalleryHtml();
        this.refreshResultsOverlay();
    }

    htmlToElement(html) {
        const template = document.createElement('template');
        template.innerHTML = html.trim();
        return template.content.firstElementChild;
    }

    filmThumb(res, index, active, isLocal) {
        const on = active ? 'on' : '';
        const label = `View result ${index + 1}`;
        if (res.status === 'generating') {
            return `<button type="button" class="${on}" data-go="${index}" aria-label="${label}"><span class="ph">…</span></button>`;
        }
        if (res.status === 'error') {
            return `<button type="button" class="${on}" data-go="${index}" aria-label="${label}"><span class="ph">!</span></button>`;
        }
        const src = resultImageUrl(res.image, isLocal);
        // Match the demo's compact layers mark without covering or intercepting the thumbnail.
        // It starts hidden and is revealed only after the matching source overlay is displayed.
        const overlayMark = res._comparisonSource ? `<span class="film-overlay-badge" role="img" aria-label="Source overlay applied" hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m12 3 10 5-10 5L2 8Z"/>
                <path d="m2 12 10 5 10-5M2 16l10 5 10-5"/>
            </svg>
        </span>` : '';
        return `<button type="button" class="${on}" data-go="${index}" aria-label="${label}"><img src="${src}" alt="">${overlayMark}</button>`;
    }

    appendResultSlot(task, index, { reveal = true } = {}) {
        if (this.activeId !== task.id) return;
        this.ensureCarousel();
        const carousel = document.getElementById('carousel');
        const film = document.getElementById('film');
        const filmScroll = this.captureFilmScroll();
        const isLocal = this.env.isLocal;
        const active = index === task.selectedResult;
        const card = this.htmlToElement(this.resultCard(task.results[index], index, active, isLocal));
        const thumb = this.htmlToElement(this.filmThumb(task.results[index], index, active, isLocal));
        if (reveal) card.classList.add('is-enter');
        carousel.appendChild(card);
        film.appendChild(thumb);
        this.refreshResultsOverlay();
        if (this.viewerState?.open && this.activeId === task.id) {
            this.updateViewerUI();
        }
        this.restoreFilmScroll(filmScroll);
    }

    patchResultSlot(task, index) {
        if (this.activeId !== task.id) return;
        this.ensureCarousel();
        const carousel = document.getElementById('carousel');
        const film = document.getElementById('film');
        const filmScroll = this.captureFilmScroll();
        let card = carousel.querySelector(`[data-card="${index}"]`);
        if (!card) {
            this.appendResultSlot(task, index, { reveal: false });
            return;
        }
        const isLocal = this.env.isLocal;
        const res = task.results[index];
        const active = index === task.selectedResult;
        const next = this.htmlToElement(this.resultCard(res, index, active, isLocal));
        card.className = next.className;
        card.innerHTML = next.innerHTML;
        const img = card.querySelector('.result-image');
        if (img) img.classList.add('is-reveal');
        const thumb = film.querySelector(`[data-go="${index}"]`);
        const nextThumb = this.htmlToElement(this.filmThumb(res, index, active, isLocal));
        if (thumb) {
            thumb.className = nextThumb.className;
            thumb.innerHTML = nextThumb.innerHTML;
        } else {
            film.appendChild(nextThumb);
        }
        this.refreshResultsOverlay();
        if (this.viewerState?.open && this.activeId === task.id) {
            this.updateViewerUI();
        }
        this.restoreFilmScroll(filmScroll);
    }

    highlightResult(index) {
        this.paneResults.querySelectorAll('[data-card]').forEach((el) => {
            el.classList.toggle('is-active', Number(el.dataset.card) === index);
        });
        this.paneResults.querySelectorAll('[data-go]').forEach((el) => {
            el.classList.toggle('on', Number(el.dataset.go) === index);
        });
    }

    stageBgClass(index) {
        return `stage-bg-${Math.abs(Number(index) || 0) % 6}`;
    }

    sourceBgClass(task) {
        const bg = stageBgIndexFromColor(task.color);
        const pos = Math.abs(String(task.id || '').length + bg) % 6;
        return `stage-bg-${bg} stage-pos-${pos}`;
    }

    generatingProviderLabel(res) {
        if (res?.nice_name) return String(res.nice_name);
        const provider = this.providers.find((p) => p.id === res?.providerId);
        const context = { ...(res?.params || {}) };
        if (res?.num_images !== undefined) context.num_images = res.num_images;
        if (res?.aspect_ratio !== undefined) context.aspect_ratio = res.aspect_ratio;
        const nice = provider ? P.resolveNiceName(provider, context) : '';
        return nice || res?.providerId || '';
    }

    resultTitle(res) {
        const providerLabel = res.nice_name || res.providerId || 'Unknown';
        const aspect = res.aspect_ratio || (res.params ? 'Match Input' : '');
        // The title describes the request; measured size and aspect belong in Info.
        return aspect ? `${providerLabel} | Aspect: ${aspect}` : providerLabel;
    }

    /** Keep the measured resolution and its aspect label together, including before load. */
    resultDimensionsText(res) {
        const aspect = imageAspectRatioLabel(res.width, res.height);
        return aspect ? `Size: ${res.width}×${res.height} | Aspect: ${aspect}` : 'Size: — | Aspect: —';
    }

    ensureResultDimensions(res) {
        if (!res || !res.image || (res.width && res.height)) return;
        const img = new Image();
        img.onload = () => {
            if (img.naturalWidth && img.naturalHeight) {
                res.width = img.naturalWidth;
                res.height = img.naturalHeight;
                this.syncResultInfoUI(res);
            }
        };
        // Measure the original even when a remote result card displays filePreview.
        img.src = res.image;
    }

    syncResultInfoUI(res) {
        const task = this.task();
        if (!task) return;
        const index = task.results.indexOf(res);
        if (index !== -1) {
            const title = this.resultTitle(res);
            const card = this.paneResults?.querySelector(`[data-card="${index}"]`);
            // Only update the text label; the separate Info button keeps its icon and name.
            const label = card?.querySelector('[data-result-title]');
            if (label) {
                label.textContent = title;
                label.title = title;
            }
            // Update just the size row, preserving an open panel's scroll and disclosure state.
            const dimensions = card?.querySelector('[data-result-dimensions]');
            if (dimensions) dimensions.textContent = this.resultDimensionsText(res);
            if (this.viewerState?.open && this.viewerState.index === index && this.viewerInfo) {
                this.viewerInfo.textContent = title;
                this.viewerInfo.title = title;
            }
        }
    }

    /**
     * Render result details, including a filename even when generation parameters are absent.
     * Only the sequence number in the server's generated-image naming format is emphasized.
     * Unrecognized names remain plain text, and every filename fragment is HTML-escaped.
     */
    resultInfoHtml(res) {
        let filename = res.image ? downloadNameFromUrl(res.image) : '';
        try {
            // Display readable names from encoded URLs without changing the download URL.
            filename = decodeURIComponent(filename);
        } catch {
            // A malformed escape sequence must not prevent the rest of Info from opening.
        }

        let fileBlock = '';
        if (filename) {
            // Match getUniqueFilename(): generated_image_YYYY-MM-DD_N.wh[.provider].ext.
            // Both anchors and the .wh delimiter prevent date/provider digits being selected.
            const match = filename.match(/^(generated_image_\d{4}-\d{2}-\d{2}_)([1-9]\d*)(\.wh(?:\.[^/\\]+)?\.(?:png|jpe?g|webp|gif))$/i);
            const nameHtml = match
                ? `${escapeHtml(match[1])}<strong>${escapeHtml(match[2])}</strong>${escapeHtml(match[3])}`
                : escapeHtml(filename);
            fileBlock = `<div class="card-info-file">File: <span>${nameHtml}</span></div>`;
        }

        // Populate this row again when the original finishes loading, even if Info is open.
        const dimensionsBlock = res.image
            ? `<div class="card-info-dimensions" data-result-dimensions>${escapeHtml(this.resultDimensionsText(res))}</div>`
            : '';
        // Preserve the provider text's line breaks and escape it for the Info panel.
        const enhancedPromptBlock = res.enhanced_prompt
            ? `<div class="card-info-enhanced-prompt"><strong>Enhanced prompt</strong><div>${escapeHtml(res.enhanced_prompt)}</div></div>`
            : '';
        // Keep the submitted generation parameters available below the result details.
        const paramsBlock = res.params
            ? `<pre class="card-params-json">${escapeHtml(JSON.stringify(res.params, null, 2))}</pre>`
            : '';
        return `${fileBlock}${dimensionsBlock}${enhancedPromptBlock}${paramsBlock}`;
    }

    resultCard(res, index, active, isLocal) {
        if (res.status === 'generating') {
            const providerLabel = this.generatingProviderLabel(res);
            const safeLabel = escapeHtml(providerLabel);
            const info = providerLabel ? safeLabel : 'Generating…';
            const status = providerLabel ? '<div class="card-actions"><span class="gen-status">Generating…</span></div>' : '';
            return `<article class="card ${active ? 'is-active' : ''}" data-card="${index}"><div class="card-stage ${this.stageBgClass(index)}"><div class="spinner"></div></div><div class="card-meta"><div class="info" title="${safeLabel}">${info}</div>${status}</div></article>`;
        }
        this.ensureResultDimensions(res);
        const title = this.resultTitle(res);
        const infoBlock = this.resultInfoHtml(res);
        // The title is plain text. Only the circular Info button controls the details panel.
        const infoHeading = `<div class="card-info-heading">
            ${infoBlock ? `<button type="button" class="btn btn-icon params-toggle" data-params-toggle="${index}" aria-controls="result-info-${index}" aria-expanded="false" aria-label="Show info" title="Show info"><span aria-hidden="true">i</span></button>` : ''}
            <div class="info" data-result-title title="${escapeHtml(title)}">${escapeHtml(title)}</div>
        </div>`;
        if (res.status === 'error') {
            return `<article class="card ${active ? 'is-active' : ''}" data-card="${index}">
                <div class="card-error">
                    <strong>Error</strong>
                    ${errorMessageHtml(res.error)}
                    ${res.fallback_url ? `<p><a href="${escapeHtml(res.fallback_url)}" target="_blank" rel="noopener">Download manually</a></p>` : ''}
                    ${infoBlock ? `${infoHeading}<div class="card-error-info" id="result-info-${index}">${infoBlock}</div>` : ''}
                    <div class="card-error-bar">
                        <button class="btn btn-ghost" type="button" data-regen="${index}">Again</button>
                    </div>
                </div>
            </article>`;
        }
        const src = resultImageUrl(res.image, isLocal);
        const dlLabel = isLocal ? 'Download' : 'Download full res';
        return `<article class="card ${active ? 'is-active' : ''}" data-card="${index}">
            <div class="card-stage ${this.stageBgClass(index)}">
                <img class="result-image" src="${src}" alt="">
                ${res._comparisonSource ? '<img class="result-source-overlay" alt="" draggable="false" hidden><span class="source-overlay-badge" hidden>Overlay</span>' : ''}
            </div>
            ${infoBlock ? `<div class="card-params-pop" id="result-info-${index}">${infoBlock}</div>` : ''}
            <div class="card-meta">
                ${infoHeading}
                <div class="card-actions">
                    <div class="card-btn-grp">
                        <button class="btn btn-fullsize" type="button" data-zoom="${index}" title="Open full size">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <polyline points="15 3 21 3 21 9"></polyline>
                                <polyline points="9 21 3 21 3 15"></polyline>
                                <line x1="21" y1="3" x2="14" y2="10"></line>
                                <line x1="3" y1="21" x2="10" y2="14"></line>
                            </svg>
                            <span>Full Size</span>
                        </button>
                    </div>
                    <span class="card-btn-sep" aria-hidden="true"></span>
                    <div class="card-btn-grp">
                        ${isLocal ? `<button class="btn" type="button" data-copy="${index}">Copy</button>` : ''}
                        <a class="btn btn-download" href="${escapeHtml(res.image)}" download>${dlLabel}</a>
                    </div>
                    <span class="card-btn-sep" aria-hidden="true"></span>
                    <div class="card-btn-grp">
                        <button class="btn btn-ghost" type="button" data-regen="${index}">Again</button>
                        <button class="btn" type="button" data-newtask="${index}">New task</button>
                    </div>
                </div>
            </div>
        </article>`;
    }

    selectResult(index) {
        const task = this.task();
        if (!task || index < 0 || index >= task.results.length) return;
        task.selectedResult = index;
        this.highlightResult(index);
        if (!this.isCardCentered(index)) this.scrollCarouselTo(index, 'smooth');
    }

    carouselTargetLeft(index) {
        const carousel = document.getElementById('carousel');
        const card = carousel && carousel.querySelector(`[data-card="${index}"]`);
        if (!carousel || !card) return null;
        const cardRect = card.getBoundingClientRect();
        const carouselRect = carousel.getBoundingClientRect();
        const cardLeft = cardRect.left - carouselRect.left + carousel.scrollLeft;
        return Math.max(0, cardLeft - (carousel.clientWidth - card.clientWidth) / 2);
    }

    isCardCentered(index) {
        const carousel = document.getElementById('carousel');
        const target = this.carouselTargetLeft(index);
        if (!carousel || target == null) return false;
        return Math.abs(carousel.scrollLeft - target) < 12;
    }

    scrollCarouselTo(index, behavior = 'auto') {
        const carousel = document.getElementById('carousel');
        const left = this.carouselTargetLeft(index);
        if (!carousel || left == null) return;
        carousel.scrollTo({ left, behavior: behavior === 'smooth' ? 'smooth' : 'auto' });
    }

    bindDnd() {
        this.stripCleanups.forEach((fn) => fn());
        this.stripCleanups = [];
        const task = this.task();
        const refStrip = this.paneSource.querySelector('#ref-strip');
        if (task && refStrip) {
            this.stripCleanups.push(bindStrip(refStrip, {
                itemSelector: '.thumb[data-index]',
                payloadPrefix: 'ref',
                getItems: () => task.state.references,
                setItems: (arr) => {
                    task.state.references = arr;
                    this.renderSource();
                    this.bindDnd();
                },
                onExternalFiles: (files) => this.addRefsFromFiles(files),
                onWhRefImage: (data) => {
                    task.state.references.push(data);
                    this.renderSource();
                    this.bindDnd();
                },
                onPromptTag: (promptEl, idx) => {
                    const tag = `@image${idx + 1}`;
                    const start = promptEl.selectionStart;
                    const end = promptEl.selectionEnd;
                    const current = promptEl.value;
                    promptEl.value = current.slice(0, start) + tag + current.slice(end);
                    promptEl.selectionStart = promptEl.selectionEnd = start + tag.length;
                    task.state.formState.prompt = promptEl.value;
                },
                onCrossPoolDrop: (token, other) => {
                    if (other?.dataset.dropTarget === 'stage' && token.startsWith('ref:')) {
                        const idx = parseInt(token.slice(4), 10);
                        if (task.state.references[idx]) {
                            this.globalImages.push(task.state.references[idx]);
                            this.renderStage();
                            this.bindDnd();
                        }
                    }
                },
                highlightSelector: '[data-drop-target]'
            }));
        }
        this.stripCleanups.push(bindStrip(this.stageStrip, {
            itemSelector: '.thumb[data-index]',
            payloadPrefix: 'glb',
            skipSelfWhRef: true,
            getItems: () => this.globalImages,
            setItems: (arr) => {
                this.globalImages = arr;
                this.renderStage();
                this.bindDnd();
            },
            onExternalFiles: async (files) => {
                const urls = await filesToDataUrls(files);
                this.globalImages.push(...urls);
                this.renderStage();
                this.bindDnd();
            },
            onWhRefImage: (data) => {
                this.globalImages.push(data);
                this.renderStage();
                this.bindDnd();
            },
            onCrossPoolDrop: (token, other) => {
                if (token.startsWith('ref:')) {
                    const idx = parseInt(token.slice(4), 10);
                    const t = this.task();
                    if (t?.state.references[idx]) {
                        this.globalImages.push(t.state.references[idx]);
                        this.renderStage();
                        this.bindDnd();
                    }
                } else if (token.startsWith('src:') || token.startsWith('res:')) {
                    this.handleStageDrop({ dataTransfer: { getData: (k) => (k === 'text/plain' ? token : ''), files: null } });
                } else if (token.startsWith('glb:')) {
                    const t = this.task();
                    const idx = parseInt(token.slice(4), 10);
                    // Custom touch drags use the same destination semantics as native drops.
                    if (other?.dataset.dropTarget === 'results') {
                        if (this.globalImages[idx]) this.createImageTask(this.globalImages[idx]);
                        return;
                    }
                    if (t && this.globalImages[idx]) {
                        t.state.references.push(this.globalImages[idx]);
                        this.renderSource();
                        this.bindDnd();
                    }
                }
            },
            highlightSelector: '[data-drop-target]'
        }));
    }

    async handleGenerate() {
        const task = this.task();
        const provider = this.provider(task);
        if (!task || !provider) return;
        const mode = P.effectiveGenerationMode(task);
        if (!P.providerSupportsMode(provider, mode)) {
            this.toast(`Provider does not support ${mode.toUpperCase()} generation.`);
            return;
        }
        if (P.isAspectRatioMissing(task, provider)) {
            this.toast('Aspect ratio is required for Text-to-Image generation.');
            return;
        }
        if (P.isPromptEmpty(task)) this.toast('Prompt is empty. Generating anyway…', 'info');
        if (P.isRefLimitExceeded(provider, task)) {
            this.toast(`Too many references. Server will only receive the first ${P.effectiveMaxRefs(provider, task)}.`, 'info');
        }
        if (P.isMaskMissing(provider, task)) {
            this.toast('Error: This provider strictly requires a mask, but this task has no mask.');
            return;
        }

        const mask = P.maskCheckboxState(provider, task);
        const numEl = this.paneSource.querySelector('#num-images-input');
        const numImages = numEl ? parseInt(numEl.value, 10) : (task.state.formState.num_images || 1);
        task.state.formState.num_images = numImages;
        const finalParams = P.collectGenerateParams(provider, task.state.formState, this.paneSource);
        const payload = {
            taskId: task.id,
            providerId: task.state.selectedProviderId,
            num_images: numImages,
            aspect_ratio: task.state.formState.aspect_ratio,
            use_mask: mask.use,
            params: finalParams,
            referenceImages: task.state.references.slice(0, P.effectiveMaxRefs(provider, task)),
            force_separate_requests: task.state.formState.force_separate_requests || false
        };

        const index = task.results.length;
        // Selection alone never reorders Recents; only a request that passed validation does.
        this.rememberProvider(provider, task);
        task.results.push({
            status: 'generating',
            providerId: payload.providerId,
            params: payload.params,
            num_images: payload.num_images,
            aspect_ratio: payload.aspect_ratio,
            // Snapshot both values before references or aspect settings can change. The server
            // promotes the first submitted reference only when there is no explicit task source.
            // Explicit ratios are checked against this source's original dimensions afterwards.
            _comparisonSource: task.data?.sourceImage || payload.referenceImages[0] || null,
            _comparisonAspectRatio: payload.aspect_ratio || ''
        });
        task.selectedResult = index;
        this.appEl.classList.remove('no-results');
        this.appendResultSlot(task, index);
        this.highlightResult(index);
        this.scrollCarouselTo(index, 'smooth');

        try {
            const data = await api.generate(payload);
            this.applyResults(task, data.results || [], index);
        } catch (err) {
            task.results[index].status = 'error';
            task.results[index].error = err.message;
            this.patchResultSlot(task, index);
        }
    }

    applyResults(task, newResults, baseIndex) {
        if (!newResults.length) {
            task.results[baseIndex] = { ...task.results[baseIndex], status: 'error', error: 'No images generated' };
            this.patchResultSlot(task, baseIndex);
            return;
        }
        const unique = [];
        const seen = new Set();
        for (const res of newResults) {
            if (res.status === 'error' && res.error_hash) {
                if (seen.has(res.error_hash)) continue;
                seen.add(res.error_hash);
            }
            unique.push(res);
        }
        const first = unique[0];
        // Every image in a batch must retain the source captured when generation started.
        const comparisonSource = task.results[baseIndex]._comparisonSource;
        const comparisonAspectRatio = task.results[baseIndex]._comparisonAspectRatio;
        task.results[baseIndex] = {
            params: task.results[baseIndex].params,
            providerId: task.results[baseIndex].providerId,
            ...first,
            _comparisonSource: comparisonSource,
            _comparisonAspectRatio: comparisonAspectRatio,
            status: first.status || 'done'
        };
        const extraStart = task.results.length;
        for (let i = 1; i < unique.length; i++) {
            const res = unique[i];
            task.results.push({
                params: task.results[baseIndex].params,
                providerId: task.results[baseIndex].providerId,
                ...res,
                _comparisonSource: comparisonSource,
                _comparisonAspectRatio: comparisonAspectRatio,
                status: res.status || 'done'
            });
        }
        this.patchResultSlot(task, baseIndex);
        for (let i = extraStart; i < task.results.length; i++) {
            this.appendResultSlot(task, i);
        }
    }

    async handleCopy(result, btn) {
        try {
            await api.copyToClipboard(filenameFromUrl(result.image));
            btn.classList.add('flash');
            setTimeout(() => btn.classList.remove('flash'), 1000);
        } catch (err) {
            this.toast('Copy failed: ' + err.message);
        }
    }

    handleRegen(result) {
        const task = this.task();
        if (!task || !result) return;
        if (result.providerId) task.state.selectedProviderId = result.providerId;
        const params = { ...(result.params || {}) };
        if (result.num_images !== undefined) params.num_images = result.num_images;
        if (result.aspect_ratio !== undefined) params.aspect_ratio = result.aspect_ratio;
        Object.assign(task.state.formState, params);
        if (params.aspect_ratio !== undefined) {
            task.state.aspectRatioIntent = params.aspect_ratio;
            if (task.state.origin === 't2i') this.sharedState.t2i.aspect_ratio = params.aspect_ratio;
        }
        this.renderSource();
        this.bindDnd();
        this.paneSource.querySelector('#prompt-input')?.focus();
    }

    async handleNewTaskFromResult(result, btn) {
        const task = this.task();
        const original = btn.innerHTML;
        btn.disabled = true;
        try {
            await api.createTaskFromFile({
                filename: filenameFromUrl(result.image),
                sourceTaskId: task ? task.id : null,
                threadId: this.env.threadId
            });
            await this.pollOnce();
            btn.textContent = 'Created';
            btn.classList.add('flash');
            setTimeout(() => {
                btn.innerHTML = original;
                btn.classList.remove('flash');
                btn.disabled = false;
            }, 1600);
        } catch (err) {
            btn.disabled = false;
            this.toast(err.message);
        }
    }

    mountViewer() {
        if (document.getElementById('viewer-modal')) return;
        const html = `
            <div class="viewer-modal" id="viewer-modal" aria-hidden="true" data-scale="fit">
                <div class="viewer-toolbar">
                    <div class="viewer-toolbar-left">
                        <span class="viewer-counter" id="viewer-counter"></span>
                        <span class="viewer-info" id="viewer-info"></span>
                    </div>
                    <div class="viewer-toolbar-right">
                        ${this.sourceOverlayControlsHtml('viewer')}
                        <div class="viewer-actions" role="group" aria-label="Image controls">
                            <div class="viewer-zoom-grp">
                                <button class="viewer-zoom-btn is-active" id="viewer-btn-fit" type="button" title="Fit to screen (F)">Fit</button>
                                <button class="viewer-zoom-btn" id="viewer-btn-100" type="button" title="Original 100% size (1)">100%</button>
                            </div>
                            <button class="btn btn-sm" id="viewer-btn-copy" type="button">Copy</button>
                            <a class="btn btn-sm btn-download" id="viewer-btn-download" href="#" download>Download</a>
                        </div>
                    </div>
                    <button class="viewer-close-btn" id="viewer-btn-close" type="button" title="Close (Esc)" aria-label="Close full size viewer">✕</button>
                </div>
                <button class="viewer-nav-btn viewer-prev" id="viewer-btn-prev" type="button" title="Previous (Left Arrow)" aria-label="Previous image">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>
                </button>
                <button class="viewer-nav-btn viewer-next" id="viewer-btn-next" type="button" title="Next (Right Arrow)" aria-label="Next image">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </button>
                <div class="viewer-body" id="viewer-body">
                    <div class="viewer-stage" id="viewer-stage">
                        <img class="viewer-img" id="viewer-img" src="" alt="">
                        <img class="viewer-source-overlay" id="viewer-source-overlay" alt="" draggable="false" hidden>
                        <span class="source-overlay-badge" id="viewer-overlay-badge" hidden>Overlay</span>
                        <div class="viewer-spinner" id="viewer-spinner"></div>
                    </div>
                </div>
            </div>
        `;
        document.body.insertAdjacentHTML('beforeend', html);

        this.viewerModal = document.getElementById('viewer-modal');
        this.viewerImg = document.getElementById('viewer-img');
        this.viewerSourceOverlay = document.getElementById('viewer-source-overlay');
        this.viewerOverlayBadge = document.getElementById('viewer-overlay-badge');
        this.viewerSpinner = document.getElementById('viewer-spinner');
        this.viewerCounter = document.getElementById('viewer-counter');
        this.viewerInfo = document.getElementById('viewer-info');
        this.viewerBtnFit = document.getElementById('viewer-btn-fit');
        this.viewerBtn100 = document.getElementById('viewer-btn-100');
        this.viewerBtnCopy = document.getElementById('viewer-btn-copy');
        this.viewerBtnDownload = document.getElementById('viewer-btn-download');
        this.viewerBtnPrev = document.getElementById('viewer-btn-prev');
        this.viewerBtnNext = document.getElementById('viewer-btn-next');
        this.viewerBtnClose = document.getElementById('viewer-btn-close');
        this.viewerStage = document.getElementById('viewer-stage');
        this.viewerBody = document.getElementById('viewer-body');

        this.bindViewerEvents();

        // Either image loading or a viewport resize can change the result's displayed bounds.
        // Observe only the base image and its stage so positioning the overlay cannot loop.
        this.viewerResizeObserver = new ResizeObserver(() => this.syncViewerOverlayGeometry());
        this.viewerResizeObserver.observe(this.viewerImg);
        this.viewerResizeObserver.observe(this.viewerStage);
    }

    bindViewerEvents() {
        this.bindSourceOverlayControls('viewer');
        this.viewerImg.addEventListener('load', () => this.syncViewerOverlayGeometry());
        this.viewerSourceOverlay.onload = () => this.syncViewerOverlayGeometry();
        this.viewerSourceOverlay.onerror = () => this.handleSourceOverlayError(this.viewerSourceOverlay);
        this.viewerBtnFit.onclick = () => this.setViewerScale('fit');
        this.viewerBtn100.onclick = () => this.setViewerScale('100');
        this.viewerBtnClose.onclick = () => this.closeViewer();
        this.viewerBtnPrev.onclick = () => this.viewerNav(-1);
        this.viewerBtnNext.onclick = () => this.viewerNav(1);
        this.viewerBtnCopy.onclick = (e) => {
            const task = this.task();
            if (task?.results[this.viewerState.index]) {
                this.handleCopy(task.results[this.viewerState.index], e.currentTarget);
            }
        };

        this.viewerStage.onclick = (e) => {
            if (e.target === this.viewerStage || e.target === this.viewerBody) {
                this.closeViewer();
            }
        };

        this.viewerImg.onclick = (e) => {
            e.stopPropagation();
            if (this.viewerState.scale === 'fit') {
                this.setViewerScale('100');
            }
        };

        this.viewerImg.addEventListener('dragstart', (e) => {
            if (this.viewerState.scale === '100') {
                e.preventDefault();
                return;
            }
            const task = this.task();
            const index = this.viewerState.index;
            const res = task?.results?.[index];
            if (!res || !res.image) return;
            e.dataTransfer.setData('text/plain', `res:${task.id}:${index}`);
            if (res._dataUrl) {
                e.dataTransfer.setData('wh/ref-image', res._dataUrl);
            }
            e.dataTransfer.effectAllowed = 'copy';
            if (this.env.isLocal && e.altKey && res._dataUrl) {
                if (tryElectronDrag(e, res._dataUrl)) {
                    e.preventDefault();
                }
            }
        });

        this.viewerBody.onmousedown = (e) => {
            if (this.viewerState.scale !== '100') return;
            if (e.button !== 0) return;
            e.preventDefault();
            this.viewerState.isDragging = true;
            this.viewerState.startX = e.clientX - this.viewerState.panX;
            this.viewerState.startY = e.clientY - this.viewerState.panY;
            this.viewerModal.classList.add('is-panning');
        };

        window.addEventListener('mousemove', (e) => {
            if (!this.viewerState.open || !this.viewerState.isDragging) return;
            this.viewerState.panX = e.clientX - this.viewerState.startX;
            this.viewerState.panY = e.clientY - this.viewerState.startY;
            this.applyViewerTransform();
        });

        window.addEventListener('mouseup', () => {
            if (!this.viewerState.open || !this.viewerState.isDragging) return;
            this.viewerState.isDragging = false;
            this.viewerModal.classList.remove('is-panning');
        });

        this.viewerBody.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return;
            const touch = e.touches[0];
            this.viewerState.touchStartX = touch.clientX;
            this.viewerState.touchStartY = touch.clientY;

            const now = Date.now();
            if (now - this.viewerState.lastTap < 300) {
                this.toggleViewerScale();
                this.viewerState.lastTap = 0;
                e.preventDefault();
                return;
            }
            this.viewerState.lastTap = now;

            if (this.viewerState.scale === '100') {
                this.viewerState.isDragging = true;
                this.viewerState.startX = touch.clientX - this.viewerState.panX;
                this.viewerState.startY = touch.clientY - this.viewerState.panY;
                this.viewerModal.classList.add('is-panning');
            }
        }, { passive: false });

        this.viewerBody.addEventListener('touchmove', (e) => {
            if (!this.viewerState.open || e.touches.length !== 1) return;
            const touch = e.touches[0];
            if (this.viewerState.scale === '100' && this.viewerState.isDragging) {
                this.viewerState.panX = touch.clientX - this.viewerState.startX;
                this.viewerState.panY = touch.clientY - this.viewerState.startY;
                this.applyViewerTransform();
                e.preventDefault();
            }
        }, { passive: false });

        this.viewerBody.addEventListener('touchend', (e) => {
            if (!this.viewerState.open) return;
            if (this.viewerState.isDragging) {
                this.viewerState.isDragging = false;
                this.viewerModal.classList.remove('is-panning');
            }
            if (this.viewerState.scale === 'fit' && e.changedTouches.length === 1) {
                const touch = e.changedTouches[0];
                const dx = touch.clientX - this.viewerState.touchStartX;
                const dy = touch.clientY - this.viewerState.touchStartY;
                if (Math.abs(dx) > 40 && Math.abs(dy) < 60) {
                    if (dx < 0) this.viewerNav(1);
                    else this.viewerNav(-1);
                } else if (dy > 70 && Math.abs(dx) < 50) {
                    this.closeViewer();
                }
            }
        }, { passive: true });
    }

    getNextViewableIndex(currentIndex, delta) {
        const task = this.task();
        if (!task || !task.results.length) return -1;
        let idx = currentIndex + delta;
        while (idx >= 0 && idx < task.results.length) {
            if (isViewableResult(task.results[idx])) {
                return idx;
            }
            idx += delta;
        }
        return -1;
    }

    openViewer(index) {
        const task = this.task();
        if (!task || !task.results.length) return;
        let targetIndex = index;
        if (!isViewableResult(task.results[targetIndex])) {
            targetIndex = this.getNextViewableIndex(index, 1);
            if (targetIndex === -1) targetIndex = this.getNextViewableIndex(index, -1);
        }
        if (targetIndex === -1 || !task.results[targetIndex]) return;
        this.viewerState.open = true;
        this.viewerState.index = targetIndex;
        this.viewerState.scale = 'fit';
        this.viewerState.panX = 0;
        this.viewerState.panY = 0;
        // Keep the gallery's comparison preference when entering or reopening Full Size.
        this.viewerModal.classList.add('is-open');
        this.viewerModal.setAttribute('aria-hidden', 'false');
        this.viewerModal.dataset.scale = 'fit';
        this.updateViewerUI();
    }

    closeViewer() {
        if (!this.viewerState.open) return;
        this.viewerState.open = false;
        // Move keyboard focus out before hiding the viewer from assistive technology.
        if (this.viewerModal.contains(document.activeElement)) {
            const opener = this.paneResults.querySelector(`[data-zoom="${this.viewerState.index}"]`);
            if (opener) opener.focus({ preventScroll: true });
            else document.activeElement.blur();
        }
        this.viewerModal.classList.remove('is-open');
        this.viewerModal.setAttribute('aria-hidden', 'true');
        this.viewerImg.src = '';
        this.viewerImg.style.transform = '';
        this.viewerState.overlaySource = null;
        this.viewerSourceOverlay.hidden = true;
        this.viewerOverlayBadge.hidden = true;
        this.viewerSourceOverlay.removeAttribute('src');
    }

    updateViewerUI() {
        const task = this.task();
        if (!task || !this.viewerState.open) return;
        let idx = this.viewerState.index;
        if (!isViewableResult(task.results[idx])) {
            const nextValid = this.getNextViewableIndex(idx, 1);
            const prevValid = nextValid !== -1 ? nextValid : this.getNextViewableIndex(idx, -1);
            if (prevValid === -1) {
                this.closeViewer();
                return;
            }
            idx = prevValid;
            this.viewerState.index = idx;
        }
        const res = task.results[idx];
        if (!res) { this.closeViewer(); return; }

        const viewableList = task.results.map((r, i) => ({ r, i })).filter(({ r }) => isViewableResult(r));
        const total = viewableList.length;
        const currentPos = viewableList.findIndex(({ i }) => i === idx) + 1;

        this.viewerCounter.textContent = `${currentPos || 1} / ${total || 1}`;
        this.viewerInfo.textContent = this.resultTitle(res);
        this.viewerInfo.title = this.viewerInfo.textContent;

        const hasPrev = this.getNextViewableIndex(idx, -1) !== -1;
        const hasNext = this.getNextViewableIndex(idx, 1) !== -1;

        this.viewerBtnPrev.disabled = !hasPrev;
        this.viewerBtnNext.disabled = !hasNext;
        this.viewerBtnPrev.style.display = total > 1 ? '' : 'none';
        this.viewerBtnNext.style.display = total > 1 ? '' : 'none';

        const isLocal = this.env.isLocal;
        this.viewerBtnCopy.style.display = isLocal && res.image ? '' : 'none';
        this.viewerBtnDownload.href = res.image || '#';
        this.viewerBtnDownload.download = downloadNameFromUrl(res.image);

        this.viewerBtnFit.classList.toggle('is-active', this.viewerState.scale === 'fit');
        this.viewerBtn100.classList.toggle('is-active', this.viewerState.scale === '100');
        this.viewerModal.dataset.scale = this.viewerState.scale;
        this.applyViewerTransform();

        const token = ++this.viewerState.token;
        const previewSrc = getPreviewUrl(res.image);
        const fullSrc = res.image;

        // Local viewing already has direct file access; 100% must use the original pixels.
        this.viewerImg.src = isLocal ? fullSrc : (previewSrc || fullSrc);

        if (!isLocal && fullSrc && fullSrc !== previewSrc) {
            this.viewerSpinner.classList.add('loading');
            const preload = new Image();
            preload.onload = () => {
                if (preload.naturalWidth && preload.naturalHeight) {
                    res.width = preload.naturalWidth;
                    res.height = preload.naturalHeight;
                    this.syncResultInfoUI(res);
                }
                if (this.viewerState.token === token && this.viewerState.open) {
                    this.viewerImg.src = fullSrc;
                    this.viewerSpinner.classList.remove('loading');
                }
            };
            preload.onerror = () => {
                if (this.viewerState.token === token) {
                    this.viewerSpinner.classList.remove('loading');
                }
            };
            preload.src = fullSrc;
        } else {
            this.viewerSpinner.classList.remove('loading');
            this.ensureResultDimensions(res);
        }

        this.updateViewerOverlay();
        this.selectResult(idx);
    }

    /**
     * Enable comparison when Match Input or an explicit ratio preserves the source's aspect.
     * Read its request snapshot, never the task's currently editable reference list.
     */
    updateViewerOverlay() {
        const res = this.task()?.results[this.viewerState.index];
        const source = this.comparisonSource(res);
        const enabled = Boolean(source && this.sourceOverlay.enabled);
        this.viewerState.overlaySource = source;
        // Keep the group in place for mixed histories; native fieldset disabling covers its controls.
        this.updateSourceOverlayControls('viewer', Boolean(source), this.failedOverlaySources.has(res?._comparisonSource)
            ? 'Source image could not be loaded.' : undefined);

        if (enabled && this.viewerState.open) {
            // Load the original source only on demand; previews may have different dimensions.
            if (this.viewerSourceOverlay.getAttribute('src') !== source) {
                this.viewerSourceOverlay.src = source;
            }
        } else {
            this.viewerSourceOverlay.removeAttribute('src');
        }
        this.syncViewerOverlayGeometry();
    }

    /**
     * Stretch the source to the result's displayed rectangle, including small ratio differences.
     * Mirror its translation so Fit, 100%, panning and preview-to-original swaps stay aligned.
     * Pointer events pass through the overlay to preserve the viewer's existing gestures.
     */
    syncViewerOverlayGeometry() {
        const source = this.viewerSourceOverlay;
        if (!source) return;
        const visible = this.viewerState.open && this.sourceOverlay.enabled
            && this.viewerState.overlaySource
            && source.getAttribute('src') === this.viewerState.overlaySource
            && source.complete && source.naturalWidth
            && this.viewerImg.complete && this.viewerImg.naturalWidth;
        source.hidden = !visible;
        this.viewerOverlayBadge.hidden = !visible || this.sourceOverlay.opacity <= 0;
        if (!visible) return;

        // Rectangles preserve fractional centering, unlike rounded offsetLeft/offsetTop.
        // Subtract the current CSS translation before mirroring it to avoid double pan.
        const rect = this.viewerImg.getBoundingClientRect();
        const stageRect = this.viewerStage.getBoundingClientRect();
        const transform = getComputedStyle(this.viewerImg).transform;
        const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
        source.style.left = `${rect.left - stageRect.left - matrix.m41}px`;
        source.style.top = `${rect.top - stageRect.top - matrix.m42}px`;
        source.style.width = `${rect.width}px`;
        source.style.height = `${rect.height}px`;
        source.style.transform = this.viewerImg.style.transform;
        source.style.opacity = String(this.sourceOverlay.opacity / 100);
        this.positionOverlayBadge(this.viewerOverlayBadge, rect, stageRect);
    }

    setViewerScale(scale) {
        this.viewerState.scale = scale;
        this.viewerState.panX = 0;
        this.viewerState.panY = 0;
        this.viewerModal.dataset.scale = scale;
        this.viewerBtnFit.classList.toggle('is-active', scale === 'fit');
        this.viewerBtn100.classList.toggle('is-active', scale === '100');
        this.applyViewerTransform();
    }

    toggleViewerScale() {
        this.setViewerScale(this.viewerState.scale === 'fit' ? '100' : 'fit');
    }

    applyViewerTransform() {
        if (this.viewerState.scale === '100') {
            this.viewerImg.style.transform = `translate3d(${this.viewerState.panX}px, ${this.viewerState.panY}px, 0)`;
        } else {
            this.viewerImg.style.transform = '';
        }
        this.syncViewerOverlayGeometry();
    }

    viewerNav(delta) {
        const next = this.getNextViewableIndex(this.viewerState.index, delta);
        if (next !== -1) {
            this.viewerState.index = next;
            this.viewerState.panX = 0;
            this.viewerState.panY = 0;
            this.updateViewerUI();
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const app = new App();
    window.app = app;
    app.init();
});
