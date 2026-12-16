'use strict';

const { app } = require('electron');
const path = require('node:path');

/**
 * Returns the correct paths for runtime config files.
 *
 * - Development (npm start):  reads from __dirname/../  (project root of PhotoshopHelper)
 * - Production  (packaged):   reads/writes from app.getPath('userData')
 *
 * Using a single source of truth here prevents scattered path.join(__dirname, ...) calls
 * spread across main.js and other modules.
 *
 * The model list is read from two files (see providers-catalog.js):
 * - sharedProvidersPath: the shared list. A packaged app uses its copy downloaded from
 *   the repository; development reads the local providers.template.json directly.
 * - userProvidersPath:   the user's own models and changes, laid over the shared list.
 * downloadedProvidersPath is where the downloaded shared list is saved; it is null in
 * development, where nothing is downloaded.
 *
 * The knowledge base is downloaded from the repository into downloadedKnowledgeBasePath
 * (a folder, not a file). In development it is null: the agent reads the local
 * knowledge-base/ folder from the project directory instead.
 *
 * What's New posts are downloaded from the repository into downloadedNewsPath (a folder).
 * In development it is null: Helper reads the local news/ folder directly.
 */
function getConfigPaths() {
    if (app && app.isPackaged) {
        const userDataPath = app.getPath('userData');
        const downloadedProvidersPath = path.join(userDataPath, 'providers.remote.json');
        return {
            envPath:                     path.join(userDataPath, '.env'),
            sharedProvidersPath:         downloadedProvidersPath,
            downloadedProvidersPath,
            userProvidersPath:           path.join(userDataPath, 'providers.user.json'),
            userDataPath,
            // process.resourcesPath points to <app>/resources/ on Windows
            // and <app>.app/Contents/Resources/ on macOS
            resourcesPath:               process.resourcesPath,
            // Folder where the downloaded author knowledge base is stored (mirrors the
            // knowledge-base/ directory from the repository main branch).
            downloadedKnowledgeBasePath: path.join(userDataPath, 'knowledge-base'),
            // Folder where downloaded "What's New" posts and cache metadata are stored.
            downloadedNewsPath:          path.join(userDataPath, 'news'),
            // Folder where cached CLI model lists are stored (14-day TTL).
            cliModelsCachePath:          path.join(userDataPath, 'cli-models-cache')
        };
    }

    // Development: keep reading from the project directory as before
    const devRoot = path.join(__dirname, '..');
    return {
        envPath:                     path.join(devRoot, '.env'),
        sharedProvidersPath:         path.join(devRoot, 'providers.template.json'),
        downloadedProvidersPath:     null,
        userProvidersPath:           path.join(devRoot, 'providers.user.json'),
        userDataPath:                devRoot,
        resourcesPath:               devRoot,
        // null signals "no download in dev mode": agent reads local knowledge-base/ directly
        downloadedKnowledgeBasePath: null,
        // null signals "no download in dev mode": What's New reads local news/ directly
        downloadedNewsPath:          null,
        // Development reads/writes to project directory cli-models-cache/
        cliModelsCachePath:          path.join(devRoot, 'cli-models-cache')
    };
}

module.exports = { getConfigPaths };
