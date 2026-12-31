(() => {
    const key = 'store.settings.appearance_theme_dark';
    chrome.storage.sync.get(key).then(values => {
        if (values[key]) document.documentElement.classList.add('deezer-enhancement', 'dark-theme');
    });
})();
