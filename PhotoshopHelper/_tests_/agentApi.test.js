'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');

const { createAgentRouter } = require('../agent/agent-api');

/**
 * Start the agent router on a loopback-only ephemeral port for an isolated route test.
 *
 * @param {import('node:test').TestContext} context - Active test context.
 * @param {object} service - Fake service that records the state options it receives.
 * @returns {Promise<import('node:http').Server>} Listening HTTP server.
 */
async function startStateServer(context, service) {
    const app = express();
    app.use(createAgentRouter({
        service,
        port: 18345,
        openAssistWindow() {}
    }));

    const server = http.createServer(app);
    const listening = new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });
    server.listen(0, '127.0.0.1');
    await listening;

    context.after(() => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    }));

    return server;
}

/**
 * Request one state response from the local test server and parse its JSON body.
 *
 * @param {import('node:http').Server} server - Listening route-test server.
 * @param {string} requestPath - Path and optional query string to request.
 * @returns {Promise<object>} HTTP status and decoded response body.
 */
function getStateResponse(server, requestPath) {
    const address = server.address();
    return new Promise((resolve, reject) => {
        const request = http.get({
            hostname: '127.0.0.1',
            port: address.port,
            path: requestPath,
            headers: { Connection: 'close' }
        }, response => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { body += chunk; });
            response.on('end', () => {
                try {
                    resolve({ statusCode: response.statusCode, body: JSON.parse(body) });
                } catch (error) {
                    reject(error);
                }
            });
        });
        request.on('error', reject);
    });
}

test('agent state HTTP stays complete by default and only opts out for explicit false', async context => {
    const stateOptions = [];
    const service = {
        getState(options) {
            stateOptions.push(options);
            const state = { task: null };
            if (!options || options.includeKnowledgeBase !== false) {
                state.knowledgeBase = { articles: 4, userDir: 'test-user-dir' };
            }
            return state;
        }
    };
    const server = await startStateServer(context, service);

    const defaultResponse = await getStateResponse(server, '/state');
    assert.equal(defaultResponse.statusCode, 200);
    assert.deepEqual(defaultResponse.body.knowledgeBase, {
        articles: 4,
        userDir: 'test-user-dir'
    });
    assert.deepEqual(stateOptions[0], { includeKnowledgeBase: true });

    const compactResponse = await getStateResponse(server, '/state?includeKnowledgeBase=false');
    assert.equal(compactResponse.statusCode, 200);
    assert.equal(Object.hasOwn(compactResponse.body, 'knowledgeBase'), false);
    assert.deepEqual(stateOptions[1], { includeKnowledgeBase: false });

    const unknownValueResponse = await getStateResponse(server, '/state?includeKnowledgeBase=0');
    assert.equal(unknownValueResponse.statusCode, 200);
    assert.deepEqual(unknownValueResponse.body.knowledgeBase, {
        articles: 4,
        userDir: 'test-user-dir'
    });
    assert.deepEqual(stateOptions[2], { includeKnowledgeBase: true });
});
