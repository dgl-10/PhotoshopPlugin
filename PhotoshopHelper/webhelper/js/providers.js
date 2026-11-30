/**
 * Client-side provider rules. Must stay aligned with the current WebHelper
 * and with Providers_Configuration_Guide.md — the server is still the authority.
 */

import {
    ALL_ASPECT_RATIOS,
    IMPLEMENTED_GENERATION_MODES,
    fixAspectRatio
} from './util.js';

export function effectiveGenerationMode(task) {
    const hasExplicitSource = Boolean(task?.data?.sourceImage);
    const hasPromotableReference = (task?.state?.references?.length ?? 0) > 0;
    return hasExplicitSource || hasPromotableReference ? 'i2i' : 't2i';
}

export function providerSupportsMode(provider, mode) {
    if (!provider || !Array.isArray(provider.generation_modes)) return false;
    if (provider.generation_modes.length === 0) return false;
    if (new Set(provider.generation_modes).size !== provider.generation_modes.length) return false;
    if (provider.generation_modes.some((m) => !IMPLEMENTED_GENERATION_MODES.includes(m))) return false;
    if (!IMPLEMENTED_GENERATION_MODES.includes(mode)) return false;
    return provider.generation_modes.includes(mode);
}

export function maxReferenceImages(provider, formState) {
    if (!provider) return 0;
    const maxConfig = provider.max_reference_images;
    if (typeof maxConfig === 'number') return maxConfig;
    if (typeof maxConfig === 'object' && maxConfig !== null) {
        const dependField = maxConfig.depends_on;
        const current = formState?.[dependField];
        if (current && maxConfig.values && maxConfig.values[current] !== undefined) {
            return maxConfig.values[current];
        }
        return maxConfig.default ?? 0;
    }
    return 0;
}

export function effectivelyUseMask(provider, task) {
    const hasMask = Boolean(task?.data?.maskImage);
    if (!provider) return false;
    const handling = provider.mask_handling;
    const supported = handling ? handling.supported !== false : false;
    const required = handling ? handling.required === true : false;
    if (!supported) return false;
    if (required) return hasMask;
    return hasMask && (task?.state?.useMask ?? true);
}

export function effectiveMaxRefs(provider, task) {
    if (!provider) return 0;
    const base = maxReferenceImages(provider, task?.state?.formState);
    if (base <= 0) return 0;

    const maskType = provider?.mask_handling?.type || '';
    const maskPenalty = (maskType.includes('referential') && effectivelyUseMask(provider, task)) ? 1 : 0;
    const hasExplicitSource = Boolean(task?.data?.sourceImage);
    const sourcePenalty = hasExplicitSource ? 1 : 0;

    return Math.max(0, base - sourcePenalty - maskPenalty);
}

export function maskCheckboxState(provider, task) {
    const hasMask = Boolean(task?.data?.maskImage);
    if (!provider || !provider.mask_handling) {
        return { show: false, checked: false, disabled: true, use: false };
    }
    const supported = provider.mask_handling.supported !== false;
    const required = provider.mask_handling.required === true;
    if (!supported) return { show: false, checked: false, disabled: true, use: false };
    if (required) return { show: hasMask, checked: true, disabled: true, use: hasMask };
    const checked = task?.state?.useMask ?? true;
    return { show: hasMask, checked, disabled: false, use: hasMask && checked };
}


export function allowedAspectRatios(provider, formState) {
    if (!provider || provider.allowed_aspect_ratios === undefined) return ALL_ASPECT_RATIOS.slice();
    const arConfig = provider.allowed_aspect_ratios;
    if (Array.isArray(arConfig)) return arConfig;
    if (typeof arConfig === 'object' && arConfig.depends_on) {
        const depVal = formState?.[arConfig.depends_on];
        if (depVal && arConfig.values && arConfig.values[depVal] !== undefined) {
            return arConfig.values[depVal];
        }
        return arConfig.default ?? ALL_ASPECT_RATIOS.slice();
    }
    return ALL_ASPECT_RATIOS.slice();
}

export function resolveAspectRatio(task, provider) {
    // The user's raw choice is stored per task in aspectRatioIntent and survives
    // provider switches. It is seeded at task creation (see App.mountTask):
    // T2I tasks start from the last T2I ratio, I2I tasks start empty (Match Input).
    const raw = task.state.aspectRatioIntent ?? '';
    const allowed = allowedAspectRatios(provider, task.state.formState);
    const isT2I = effectiveGenerationMode(task) === 't2i';
    // Fully functional and tested, but intentionally omitted from public docs
    // by maintainer decision. Supporting Auto aspect ratio in T2I is considered unnecessary for project workflows.
    const allowEmpty = !isT2I || provider?.supports_aspect_ratio_auto_in_t2i === true;
    let effective;
    if (isT2I) {
        if (raw && allowed.includes(raw)) effective = raw;
        else if (raw) effective = fixAspectRatio(raw, allowed);
        else if (allowEmpty) effective = '';
        else effective = allowed.includes('1:1') ? '1:1' : (allowed[0] || '');
    } else if (allowed.length === 0 || raw === '') {
        effective = '';
    } else {
        effective = fixAspectRatio(raw, allowed);
    }
    task.state.formState.aspect_ratio = effective;
    return { effective, allowed, isT2I, allowEmpty };
}

export function isPromptEmpty(task) {
    if (!task?.state?.selectedProviderId) return false;
    const prompt = task.state.formState?.prompt;
    return !prompt || !String(prompt).trim();
}

export function isRefLimitExceeded(provider, task) {
    if (!task?.state?.selectedProviderId) return false;
    const count = task.state.references?.length ?? 0;
    const max = effectiveMaxRefs(provider, task);
    return (max > 0 && count > max) || (max === 0 && count > 0);
}

export function isMaskMissing(provider, task) {
    if (!task?.state?.selectedProviderId || !provider) return false;
    return Boolean(provider.mask_handling?.required && !task.data?.maskImage);
}

export function isAspectRatioMissing(task, provider) {
    if (!task?.state?.selectedProviderId) return false;
    // See resolveAspectRatio(): only an explicitly opted-in provider may use T2I Auto.
    if (provider?.supports_aspect_ratio_auto_in_t2i === true) return false;
    return effectiveGenerationMode(task) === 't2i'
        && (!task.state.formState?.aspect_ratio || String(task.state.formState.aspect_ratio).trim() === '');
}

export function isGenerateBlocked(provider, task) {
    if (!task?.state?.selectedProviderId || !provider) return true;
    const mode = effectiveGenerationMode(task);
    if (!providerSupportsMode(provider, mode)) return true;
    if (isMaskMissing(provider, task)) return true;
    if (isAspectRatioMissing(task, provider)) return true;
    return false;
}

/**
 * Extract tags categorized into three groups: provider, family, and other.
 *
 * @param {object} provider - Provider definition.
 * @returns {{ provider: string[], family: string[], other: string[] }} Categorized tag lists.
 */
export function providerCategorizedTags(provider) {
    const res = { provider: [], family: [], other: [] };
    if (!provider || !provider.tags || typeof provider.tags !== 'object') return res;

    const addTag = (arr, t) => {
        if (typeof t === 'string') {
            const trimmed = t.trim();
            if (trimmed && !arr.includes(trimmed)) arr.push(trimmed);
        } else if (Array.isArray(t)) {
            for (const item of t) addTag(arr, item);
        }
    };

    if (Array.isArray(provider.tags)) {
        for (const t of provider.tags) addTag(res.other, t);
        return res;
    }

    for (const [key, value] of Object.entries(provider.tags)) {
        if (key === 'provider') {
            addTag(res.provider, value);
        } else if (key === 'family') {
            addTag(res.family, value);
        } else {
            addTag(res.other, value);
        }
    }

    return res;
}

/**
 * Extract grouping tags declared directly on the provider as a flat list.
 *
 * @param {object} provider - Provider definition.
 * @returns {string[]} List of unique tag slugs.
 */
export function providerTags(provider) {
    const cat = providerCategorizedTags(provider);
    return [...cat.provider, ...cat.family, ...cat.other];
}

/**
 * Extract all unique tags across all providers, grouped by category.
 *
 * @param {object[]} providers - List of providers.
 * @returns {{ provider: string[], family: string[], other: string[] }} Grouped tag lists.
 */
export function allCategorizedProviderTags(providers) {
    const providerSet = new Set();
    const familySet = new Set();
    const otherSet = new Set();

    for (const p of providers || []) {
        const cat = providerCategorizedTags(p);
        for (const t of cat.provider) providerSet.add(t);
        for (const t of cat.family) familySet.add(t);
        for (const t of cat.other) otherSet.add(t);
    }

    return {
        provider: [...providerSet],
        family: [...familySet],
        other: [...otherSet]
    };
}

export function allProviderTags(providers) {
    const set = new Set();
    for (const p of providers || []) {
        for (const t of providerTags(p)) set.add(t);
    }
    return [...set];
}

export function paramStateKey(param) {
    return param.alias || param.name;
}

// Parameters that must never be remembered between tasks.
const NON_SHARED_ALIASES = new Set(['prompt', 'negative_prompt']);

function isSharedParam(param) {
    return !NON_SHARED_ALIASES.has(param.alias);
}

/**
 * Create the empty state shared between tasks (in memory only, not persisted).
 * aspect_ratio / num_images are written only by text-to-image tasks.
 *
 * @param {number} defaultNumImages - Initial image count.
 * @returns {object} Shared state.
 */
export function createSharedState(defaultNumImages = 1) {
    return {
        aliasValues: {},      // { [alias]: value } shared across providers
        providerValues: {},   // { [providerId]: { [paramName]: value } } params without alias
        t2i: { aspect_ratio: '', num_images: defaultNumImages },
        force_separate_requests: false
    };
}

export function resolveParamDefault(param, sharedState, formState, providerId) {
    const stateKey = paramStateKey(param);
    let val = formState[stateKey];
    if (val === undefined && isSharedParam(param)) {
        val = param.alias
            ? sharedState.aliasValues[param.alias]
            : sharedState.providerValues[providerId]?.[param.name];
    }
    if (val === undefined) {
        let defVal = param.default;
        if (param.type === 'dropdown' && param.options) {
            const opt = param.options.find((o) => (typeof o === 'object' ? o.value : o) == defVal);
            if (opt && typeof opt === 'object' && opt.alias) defVal = opt.alias;
        }
        val = defVal;
    }
    return val;
}

export function visibleDropdownOptions(param, currentVal) {
    const options = param.options || [];
    let selectedIndex = -1;
    let selectedHiddenValue = null;
    const generated = [];

    options.forEach((opt) => {
        const optAlias = typeof opt === 'object' ? (opt.alias || opt.value) : opt;
        const label = typeof opt === 'object' ? (opt.label || opt.value) : opt;
        const hidden = typeof opt === 'object' ? (opt.hidden || false) : false;
        const isSelected = currentVal === optAlias;
        if (isSelected && selectedIndex === -1) {
            if (hidden) selectedHiddenValue = (typeof opt === 'object' ? opt.value : opt);
            else selectedIndex = generated.length;
        }
        if (!hidden) generated.push({ value: optAlias, label });
    });

    if (selectedIndex === -1 && selectedHiddenValue != null) {
        options.forEach((opt) => {
            if (selectedIndex !== -1) return;
            const hidden = typeof opt === 'object' ? (opt.hidden || false) : false;
            if (hidden) return;
            const optVal = typeof opt === 'object' ? opt.value : opt;
            if (optVal === selectedHiddenValue) {
                const optAlias = typeof opt === 'object' ? (opt.alias || opt.value) : opt;
                selectedIndex = generated.findIndex((go) => go.value === optAlias);
            }
        });
    }

    if (selectedIndex === -1) {
        options.forEach((opt, index) => {
            const optVal = typeof opt === 'object' ? opt.value : opt;
            if (currentVal === optVal && selectedIndex === -1) selectedIndex = index;
        });
        if (selectedIndex >= generated.length) selectedIndex = -1;
    }

    return { options: generated, selectedIndex };
}

export function dropdownApiValue(param, uiValue) {
    const opt = (param.options || []).find((o) => (typeof o === 'object' ? (o.alias || o.value) : o) == uiValue);
    if (!opt) return uiValue;
    return typeof opt === 'object' ? opt.value : opt;
}

export function readParamValueFromDom(root, param, formState) {
    const el = root.querySelector(`[data-param-name="${param.name}"]`);
    if (el) {
        if (el.type === 'checkbox') return el.checked;
        if (el.type === 'number' || el.type === 'range') return parseFloat(el.value);
        return el.value;
    }
    if (param.alias === 'prompt') {
        const prompt = root.querySelector('#prompt-input');
        return prompt ? prompt.value : formState.prompt;
    }
    if (param.alias === 'negative_prompt') {
        const neg = root.querySelector('#neg-prompt-input');
        return neg ? neg.value : formState.negative_prompt;
    }
    if (param.alias === 'num_images') {
        const num = root.querySelector('#num-images-input');
        return num ? parseInt(num.value, 10) : (formState.num_images || 1);
    }
    const key = paramStateKey(param);
    return formState[key] !== undefined ? formState[key] : param.default;
}

export function collectGenerateParams(provider, formState, root) {
    const finalParams = {};
    for (const param of provider.parameters || []) {
        let val = readParamValueFromDom(root, param, formState);
        if (param.type === 'dropdown') val = dropdownApiValue(param, val);
        finalParams[param.name] = val;
    }
    return finalParams;
}

/** Prompt text belongs to the current task, not to a remembered provider choice. */
function isRecentProviderParam(param) {
    return !NON_SHARED_ALIASES.has(param.alias) && !NON_SHARED_ALIASES.has(param.name);
}

/**
 * Snapshot only declared provider controls, using their UI values so dropdown aliases
 * round-trip correctly. Do not copy the task form, references, masks, or prompt text.
 */
export function captureRecentProviderSettings(provider, formState, root) {
    return Object.fromEntries((provider.parameters || []).filter(isRecentProviderParam).flatMap(param => {
        const value = readParamValueFromDom(root, param, formState);
        const valid = typeof value === 'string' || typeof value === 'boolean'
            || (typeof value === 'number' && Number.isFinite(value));
        return valid ? [[param.name, value]] : [];
    }));
}

/**
 * Restore controls through the normal shared-state path, leaving both prompts intact.
 * Ignore removed parameters after a provider catalog update instead of reviving old fields.
 */
export function restoreRecentProviderSettings(provider, settings, task, sharedState) {
    for (const param of provider.parameters || []) {
        if (!isRecentProviderParam(param) || !Object.hasOwn(settings, param.name)) continue;
        applyParamValue(task, sharedState, provider.id, param.name, param.alias || '', settings[param.name]);
    }
}

/** Provide readable saved choices beneath a recent provider's name. */
export function recentProviderSettingsLabel(provider, settings) {
    return (provider.parameters || []).filter(param => isRecentProviderParam(param)
        && Object.hasOwn(settings, param.name)).map(param => {
        const value = settings[param.name];
        const option = param.type === 'dropdown' ? (param.options || []).find(option => {
            const uiValue = typeof option === 'object' ? (option.alias || option.value) : option;
            return String(uiValue) === String(value);
        }) : null;
        // Use visible option labels rather than internal API values or aliases.
        const display = option && typeof option === 'object' ? (option.label || option.value)
            : typeof value === 'boolean' ? (value ? 'On' : 'Off') : value;
        return `${param.label || param.name}: ${display}`;
    }).join(' · ');
}

function coerceGenerateParam(param, value) {
    if (param.type === 'slider' || param.type === 'number' || param.type === 'integer') return Number(value);
    if (param.type === 'boolean' || param.type === 'checkbox') return value === 'true' || value === true;
    if (param.type === 'string') return String(value);
    return value;
}

function substituteNiceName(template, context) {
    return template.replace(/{{([^}]+)}}/g, (match, key) => {
        // Request secrets stay on the server. A name must not read process.env.
        if (key.startsWith('env:')) return match;
        return context[key] !== undefined ? String(context[key]) : match;
    });
}

// Same selection as apiGenerator: values[param] or default, then {{param}} substitution.
// The context keys are parameter names and API values, as in collectGenerateParams.
export function resolveNiceName(provider, context = {}) {
    const spec = provider?.nice_name;
    if (!spec) return '';
    const resolved = { ...context };
    for (const param of provider.parameters || []) {
        if (resolved[param.name] !== undefined) {
            resolved[param.name] = coerceGenerateParam(param, resolved[param.name]);
        }
    }
    let template = null;
    if (typeof spec === 'string') {
        template = spec;
    } else if (typeof spec === 'object') {
        const val = spec.depends_on ? resolved[spec.depends_on] : undefined;
        if (val && spec.values && spec.values[val]) template = spec.values[val];
        else template = spec.default || null;
    }
    if (typeof template !== 'string' || template === '') return '';
    return substituteNiceName(template, resolved);
}

export function applyParamValue(task, sharedState, providerId, name, alias, rawVal) {
    const stateKey = alias || name;
    task.state.formState[stateKey] = rawVal;
    if (NON_SHARED_ALIASES.has(alias)) return;
    if (alias) {
        sharedState.aliasValues[alias] = rawVal;
    } else if (providerId) {
        if (!sharedState.providerValues[providerId]) sharedState.providerValues[providerId] = {};
        sharedState.providerValues[providerId][name] = rawVal;
    }
}

export function seedForceSeparate(task, sharedState) {
    if (task.state.formState.force_separate_requests === undefined) {
        task.state.formState.force_separate_requests = sharedState.force_separate_requests || false;
    }
}
