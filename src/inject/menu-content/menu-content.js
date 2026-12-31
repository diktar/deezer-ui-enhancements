(() => {
    // Stay in the isolated world. The sidebar no longer needs Deezer's Events module.
    const entries = manifest.settings.filter(setting => setting.domId);
    chrome.storage.sync.get(entries.map(s => 'store.settings.' + s.name)).then(values => {
        const hidden = entries.filter(s => !values['store.settings.' + s.name]);
        if (!hidden.length) return;
        const selector = hidden.map(s => 'ul li [data-type="' + s.domId + '"]').join(', ');
        const removeHidden = () => {
            for (const link of document.querySelectorAll(selector)) link.closest('li')?.remove();
        };
        removeHidden();
        new MutationObserver(removeHidden).observe(document.body, { childList: true, subtree: true });
    });
})();
