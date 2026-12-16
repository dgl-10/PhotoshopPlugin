'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { findEnhancedPrompt } = require('../generation-prompts');

test('a completed result can report an updated plain prompt inside a nested object', () => {
    const log = {
        request: { prompt: 'A fox.' },
        response_initial: { prompt_used: 'A preview of the fox.' },
        response_final: {
            input: { prompt: 'A fox.' },
            result: { prompt: 'A red fox crossing a snowy field.' }
        }
    };
    assert.equal(findEnhancedPrompt(log, 'A fox.'), 'A red fox crossing a snowy field.');
});

test('generated prompt qualifiers take priority across nested arrays and key styles', () => {
    const updatedKeys = ['enhanced_prompt', 'fixedPrompt', 'final_prompt', 'prompt_used', 'Upsampled-Prompt', 'revised_prompt'];
    for (const key of updatedKeys) {
        const log = {
            request: { prompt: 'A fox.' },
            response: {
                prompt: 'A quick sketch of a fox.',
                output: [{ result: { [key]: 'A red fox.\nSoft morning light.' } }]
            }
        };
        assert.equal(findEnhancedPrompt(log, 'A fox.'), 'A red fox.\nSoft morning light.', key);
    }
});

test('a prompt-like key can report text from the initial response', () => {
    const log = {
        request: { prompt: 'A fox.' },
        response_initial: { metadata: { generationPromptText: { text: 'A fox by a lake.' } } },
        response_final: { output: ['fox.png'] }
    };
    assert.equal(findEnhancedPrompt(log, 'A fox.'), 'A fox by a lake.');
});

test('original and templated prompt echoes, wrapper instructions, and metadata are skipped', () => {
    const log = {
        request: { input: { prompt: 'Paint a fox.' } },
        response: {
            prompt_used: '  A fox.  ',
            input: { prompt: 'Paint a fox.' },
            original_prompt: 'A fox from the account defaults.',
            negativePrompt: 'Blurry.',
            cli_prompt: 'Instructions for the CLI.',
            promptTokens: '10',
            enhancedPrompt: false,
            revised_prompt: '   '
        }
    };
    assert.equal(findEnhancedPrompt(log, 'A fox.'), undefined);
});
