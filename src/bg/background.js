'use strict';

// Keep the worker alive until storage has been initialized. An extension
// update also installs a worker, so leave previously saved choices intact.
self.addEventListener('install', event => event.waitUntil(initializeSettings()));

async function initializeSettings() {
    const saved = await chrome.storage.sync.get(null);
    if (Object.keys(saved).length) return;
    await chrome.storage.sync.set({
        'store.settings.sidebar_chk_home': true,
        'store.settings.sidebar_chk_hearThis': true,
        'store.settings.sidebar_chk_favouriteTracks': true,
        'store.settings.sidebar_chk_playlists': true,
        'store.settings.appearance_theme_dark': false
    });
}
