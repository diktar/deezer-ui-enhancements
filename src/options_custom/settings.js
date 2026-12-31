'use strict';

const search = document.querySelector('#search');
const results = document.querySelector('#search-result-container');
const tabs = new Map();
const prefix = 'store.settings.';
const controls = new Map();

document.title = manifest.name;
document.querySelector('#favicon').href = manifest.icon;
document.querySelector('#icon').src = manifest.icon;
document.querySelector('#settings-label').textContent = 'Settings';
document.querySelector('#search-label').textContent = 'Search';
search.placeholder = 'Search…';
search.setAttribute('aria-label', 'Search settings');

function element(parent, tag, className, text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
}

function selectTab(name) {
    search.value = '';
    filter();
    for (const [tab, { button, panel }] of tabs) {
        button.classList.toggle('active', tab === name);
        button.setAttribute('aria-pressed', String(tab === name));
        panel.classList.toggle('show', tab === name);
    }
}

function render(panel, settings, values) {
    const groups = new Map();
    for (const setting of settings) {
        if (!groups.has(setting.group)) {
            const row = element(element(panel, 'table', 'setting group'), 'tr', '');
            element(row, 'th', 'setting group-name', setting.group);
            groups.set(setting.group, element(row, 'td', 'setting group-content'));
        }
        const group = groups.get(setting.group);
        if (setting.type === 'description') {
            element(group, 'p', 'setting bundle', setting.text);
            continue;
        }
        const key = prefix + setting.name;
        const label = element(group, 'label', 'setting bundle');
        const input = element(label, 'input', 'setting element checkbox');
        input.type = 'checkbox';
        input.checked = !!values[key];
        label.append(' ' + setting.label);
        if (panel !== results) controls.set(key, input);
        input.addEventListener('change', async () => {
            try {
                await chrome.storage.sync.set({ [key]: input.checked });
                controls.get(key).checked = input.checked;
            } catch {
                input.checked = !input.checked;
                alert('Could not save this setting.');
            }
        });
    }
}

function filter() {
    const query = search.value.trim().toLowerCase();
    document.body.classList.toggle('searching', !!query);
    results.replaceChildren(document.querySelector('#search-label'));
    if (!query) return;
    const matches = manifest.settings.filter(s =>
        [s.tab, s.group, s.label, s.text].join(' ').toLowerCase().includes(query));
    if (!matches.length) element(results, 'p', '', 'No matches were found.');
    const values = Object.fromEntries([...controls].map(([key, input]) => [key, input.checked]));
    render(results, matches, values);
}

chrome.storage.sync.get(null).then(values => {
    for (const name of new Set(manifest.settings.map(s => s.tab))) {
        const button = element(document.querySelector('#tab-container'), 'button', 'tab', name);
        const panel = element(document.querySelector('#content'), 'section', 'tab-content');
        tabs.set(name, { button, panel });
        element(panel, 'h2', '', name);
        render(panel, manifest.settings.filter(s => s.tab === name), values);
        button.addEventListener('click', () => selectTab(name));
    }
    selectTab(manifest.settings[0].tab);
    search.addEventListener('input', filter);
    search.addEventListener('keydown', event => {
        if (event.key === 'Escape') selectTab([...tabs].find(([, t]) => t.button.matches('.active'))[0]);
    });
});
