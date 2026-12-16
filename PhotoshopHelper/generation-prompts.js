// Providers use both qualifiers before the key (revised_prompt) and after it (prompt_used).
const GENERATED_PROMPT_QUALIFIER = /enhanced|fixed|final|used|revised|rewritten|expanded|extended|upsampled|improved|optimi[sz]ed|effective|resolved|processed|actual/;

// Prompt-related metadata and instructions can be strings too, including the wrapper
// prompt sent to a CLI. These fields describe something other than the image prompt.
const NON_IMAGE_PROMPT_KEY = /(?:negative|system|original|input|request|submitted|cli)prompt|prompt(?:negative|system|original|input|request|submitted|cli|tokens?|count|length|url|template|feedback|status|config|settings)|prompt(?:id|type|mode|version)$/;

/** Visit nested objects and arrays in order, preferring shallower keys on ties. */
function* promptEntries(payload) {
    const pending = [payload];
    for (const value of pending) {
        if (value === null || typeof value !== 'object') continue;

        for (const [key, child] of Object.entries(value)) {
            if (child !== null && typeof child === 'object') pending.push(child);
            if (!/prompt/i.test(key)) continue;

            // A provider may wrap a prompt string in a text object. Other nested
            // prompt keys are discovered by visiting that object normally.
            const rawText = typeof child === 'string' ? child : child?.text;
            if (typeof rawText !== 'string') continue;
            const text = rawText.trim();
            if (text) yield { key: key.toLowerCase().replace(/[^a-z]/g, ''), text };
        }
    }
}

/** Prefer generated prompt names, then a plain prompt, then other prompt-like names. */
function bestPrompt(payload, sentPrompts) {
    let plainPrompt;
    let otherPrompt;
    for (const { key, text } of promptEntries(payload)) {
        if (sentPrompts.has(text) || NON_IMAGE_PROMPT_KEY.test(key)) continue;
        if (GENERATED_PROMPT_QUALIFIER.test(key)) return text;
        if (key === 'prompt') plainPrompt ??= text;
        else otherPrompt ??= text;
    }
    return plainPrompt ?? otherPrompt;
}

/** Find the prompt reported by the provider using the data already saved with the image. */
function findEnhancedPrompt(logData, originalPrompt) {
    // Compare with both the user's text and the resolved request, since a provider
    // can echo a prompt that the request template has already modified.
    const sentPrompts = new Set();
    if (typeof originalPrompt === 'string') sentPrompts.add(originalPrompt.trim());
    for (const { text } of promptEntries(logData.request)) sentPrompts.add(text);

    // A synchronous handler records one response. A queued handler records both,
    // with the completed response taking precedence over the submission response.
    const completedResponse = logData.response_final ?? logData.response;
    return bestPrompt(completedResponse, sentPrompts) ?? bestPrompt(logData.response_initial, sentPrompts);
}

module.exports = { findEnhancedPrompt };
