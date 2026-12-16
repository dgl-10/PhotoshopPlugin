'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * Dedicated preload for the "What's New" window.
 *
 * Exposes only narrow, validated IPC operations to the renderer:
 * - receiving initial feed payload (`onInit`)
 * - requesting paginated older posts (`loadMore`)
 * - opening validated `https://` post links (`openExternalLink`)
 * - fixed zero-payload actions (`openFeedback`, `openGitHub`, `openX`, `close`, `setDontOpenAutomatically`)
 */
contextBridge.exposeInMainWorld('whatsNewBridge', {
    onInit: callback => {
        ipcRenderer.on('whats-new-init', (event, data) => callback(data));
    },
    loadMore: (offset, limit = 3) => ipcRenderer.invoke('whats-new-load-page', { offset, limit }),
    openExternalLink: url => ipcRenderer.invoke('whats-new-open-external', url),
    openFeedback: () => {
        ipcRenderer.send('whats-new-open-feedback');
    },
    openGitHub: () => {
        ipcRenderer.send('whats-new-open-github');
    },
    openX: () => {
        ipcRenderer.send('whats-new-open-x');
    },
    close: () => {
        ipcRenderer.send('whats-new-close');
    },
    setDontOpenAutomatically: on => {
        ipcRenderer.send(on ? 'whats-new-dont-open-on' : 'whats-new-dont-open-off');
    }
});
