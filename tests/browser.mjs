import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const fixture = await readFile(resolve(root, 'tests/fixtures/deezer.html'), 'utf8');
const fixtureUrl = 'https://www.deezer.com/en/';
const workerPath = '/src/bg/background.js';
const optionsPath = '/src/options_custom/index.html';
const timeout = 10000;
const prefix = 'store.settings.';
const homeKey = prefix + 'sidebar_chk_home';
const darkKey = prefix + 'appearance_theme_dark';
const defaults = {
  [homeKey]: true,
  [prefix + 'sidebar_chk_hearThis']: true,
  [prefix + 'sidebar_chk_favouriteTracks']: true,
  [prefix + 'sidebar_chk_playlists']: true,
  [darkKey]: false
};
const sidebarDefaults = {
  Home: true,
  'Hear this': true,
  'Favourite Tracks': true,
  Playlists: true,
  Albums: false,
  Feeds: false,
  Apps: false
};

const output = resolve(root, 'test-results');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(resolve(output, 'browser-profile-'));
let context;

const isExtensionWorker = worker => {
  const url = new URL(worker.url());
  return url.protocol === 'chrome-extension:' && url.pathname === workerPath;
};

try {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    timeout: 30000,
    ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
    // Fail closed if a request bypasses interception, including browser background traffic.
    proxy: { server: 'http://127.0.0.1:9', bypass: '<-loopback>' },
    serviceWorkers: 'block',
    args: [
      `--disable-extensions-except=${root}`,
      `--load-extension=${root}`,
      '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND'
    ]
  });
  context.setDefaultTimeout(timeout);
  await context.route(/^https?:\/\//, route => {
    const request = route.request();
    if (request.url() === fixtureUrl && request.method() === 'GET' &&
        request.resourceType() === 'document') {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture });
    }
    return route.abort('blockedbyclient');
  });

  console.log(`Chromium ${context.browser()?.version() ?? 'persistent context'}`);
  const worker = context.serviceWorkers().find(isExtensionWorker) ??
    await context.waitForEvent('serviceworker', { predicate: isExtensionWorker, timeout });
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  assert.equal(manifest.name, 'Deezerify');
  assert.equal(manifest.manifest_version, 3);

  // The target may be visible before the asynchronous install handler finishes.
  const deadline = Date.now() + timeout;
  let stored = await worker.evaluate(() => chrome.storage.sync.get(null));
  while (Object.keys(stored).length === 0 && Date.now() < deadline) {
    await delay(50);
    stored = await worker.evaluate(() => chrome.storage.sync.get(null));
  }
  assert.deepEqual(stored, defaults, 'MV3 worker should write the fresh-profile defaults');
  console.log('PASS MV3 worker and fresh-profile storage defaults');

  const options = await context.newPage();
  const optionsUrl = new URL(worker.url());
  optionsUrl.pathname = optionsPath;
  await options.goto(optionsUrl.href);
  const tab = name => options.getByRole('button', { name, exact: true });
  const checkbox = name => options.getByRole('checkbox', { name, exact: true });
  const home = checkbox('Home');
  const dark = checkbox('Apply dark theme');
  await home.waitFor();
  assert.equal(await options.locator('section input[type=checkbox]').count(), 8);
  for (const [label, enabled] of Object.entries(sidebarDefaults)) {
    assert.equal(await checkbox(label).isChecked(), enabled, `Default option for ${label}`);
  }
  await tab('Actions').click();
  await options.getByText('There is an action added to albums', { exact: false }).waitFor();
  await tab('Appearance').click();
  assert.equal(await dark.isChecked(), false, 'Dark theme defaults to off');
  const search = options.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('Home');
  await options.locator('#search-result-container').getByRole('checkbox', { name: 'Home', exact: true }).waitFor();
  assert.equal(await options.locator('#search-result-container input[type=checkbox]').count(), 1);
  await search.press('Escape');
  await dark.waitFor();
  console.log('PASS options defaults, tabs and search');

  const page = await context.newPage();
  const sidebarLink = label => page.getByRole('link', { name: label, exact: true });
  async function checkFixture({ homeVisible, darkEnabled }) {
    await page.goto(fixtureUrl);
    await page.getByText('Offline catalog', { exact: true }).waitFor();
    // Albums are initially in the HTML. Their removal proves the sidebar script ran.
    await page.locator('[data-type="albums"]').waitFor({ state: 'detached' });
    for (const [label, enabled] of Object.entries({ ...sidebarDefaults, Home: homeVisible })) {
      assert.equal(await sidebarLink(label).isVisible(), enabled, `Fixture visibility for ${label}`);
    }
    if (!homeVisible) assert.equal(await page.locator('[data-type="home"]').count(), 0);
    const background = darkEnabled ? 'rgb(52, 52, 66)' : 'rgb(255, 255, 255)';
    await page.waitForFunction(({ darkEnabled, background }) => {
      const classes = document.documentElement.classList;
      return classes.contains('deezer-enhancement') === darkEnabled &&
        classes.contains('dark-theme') === darkEnabled &&
        getComputedStyle(document.body).backgroundColor === background;
    }, { darkEnabled, background });
  }

  async function setOptions(homeEnabled, darkEnabled) {
    await tab('Sidebar Menu').click();
    await home.setChecked(homeEnabled);
    await tab('Appearance').click();
    await dark.setChecked(darkEnabled);
    const keys = [homeKey, darkKey];
    const expected = { [homeKey]: homeEnabled, [darkKey]: darkEnabled };
    const deadline = Date.now() + timeout;
    const readChoices = () => options.evaluate(keys => chrome.storage.sync.get(keys), keys);
    let choices = await readChoices();
    while ((choices[homeKey] !== homeEnabled || choices[darkKey] !== darkEnabled) &&
           Date.now() < deadline) {
      await delay(50);
      choices = await readChoices();
    }
    assert.deepEqual(choices, expected, 'Options UI should save both choices to storage');

    await options.reload();
    await home.waitFor();
    assert.equal(await home.isChecked(), homeEnabled, 'Home choice survives options reload');
    await tab('Appearance').click();
    assert.equal(await dark.isChecked(), darkEnabled, 'Theme choice survives options reload');
  }

  await checkFixture({ homeVisible: true, darkEnabled: false });
  await setOptions(false, true);
  await checkFixture({ homeVisible: false, darkEnabled: true });
  await setOptions(true, false);
  await checkFixture({ homeVisible: true, darkEnabled: false });
  console.log('PASS persisted toggles, sidebar hide/restore and theme on/off on intercepted fixture');
} finally {
  try {
    await context?.close();
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
