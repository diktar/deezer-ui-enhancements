import { chromium } from 'playwright';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
const login = process.argv.includes('--login');
const profile = process.env.DEEZER_TEST_PROFILE;
if (login && !profile) throw new Error('Set DEEZER_TEST_PROFILE to a dedicated local test profile.');
const output = resolve(root, 'test-results');
await mkdir(output, { recursive: true });
const temporary = !profile;
const profilePath = profile ? resolve(profile) : await mkdtemp(resolve(output, 'profile-'));
const report = {
  timestamp: new Date().toISOString(), manifestVersion: manifest.manifest_version,
  productModified: Boolean(execFileSync('git', ['status', '--porcelain', '--', 'manifest.json', 'src'], { cwd: root, encoding: 'utf8' }).trim()),
  sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  extensionVersion: manifest.version, browser: null, checks: [],
  limitations: ['No playback, playlist creation, or playlist modification is automated.']
};
let context;
const add = (name, status, detail) => {
  report.checks.push({ name, status, detail });
  console.log(name, status);
};
const check = async (name, fn) => {
  try { await fn(); add(name, 'passed'); }
  catch { add(name, 'failed', 'Assertion failed; inspect interactively with the dedicated test profile.'); }
};
const assert = (condition) => { if (!condition) throw new Error('Assertion failed'); };
try {
  context = await chromium.launchPersistentContext(profilePath, {
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
    args: [
      `--disable-extensions-except=${root}`, `--load-extension=${root}`,
      ...(process.env.HEADLESS === '1' ? ['--headless=new'] : [])
    ]
  });
  context.setDefaultTimeout(10000);
  report.browser = context.browser()?.version() || 'persistent Chromium';
  // Current Playwright no longer exposes MV2 background pages. Chromium
  // still lists them in DevTools on builds that support the legacy extension.
  const session = await context.newCDPSession(context.pages()[0] || await context.newPage());
  let id;
  for (let attempt = 0; attempt < 100 && !id; attempt++) {
    const { targetInfos } = await session.send('Target.getTargets');
    const target = targetInfos.find(({ type, url }) =>
      type === (manifest.manifest_version === 2 ? 'background_page' : 'service_worker') &&
      url.startsWith('chrome-extension://') &&
      url.endsWith('/' + (manifest.background.service_worker || '_generated_background_page.html')));
    if (target) id = new URL(target.url).hostname;
    else await new Promise(resolve => setTimeout(resolve, 150));
  }
  await session.detach();
  assert(id);

  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/${manifest.options_page}`);
  await options.waitForLoadState('load');
  assert(await options.evaluate(name => chrome.runtime.getManifest().name === name, manifest.name));
  add('extension loaded', 'passed');
  await check('settings UI renders all eight checkboxes', async () => {
    await options.locator('input[type=checkbox]:not(#search-result-container *)').last().waitFor({ state: 'attached' });
    assert(await options.locator('input[type=checkbox]:not(#search-result-container *)').count() === 8);
  });
  // Storage is read/written only in this dedicated extension profile. Restore it below.
  const keys = ['store.settings.sidebar_chk_home', 'store.settings.appearance_theme_dark'];
  const readSettings = () => options.evaluate(keys => new Promise(resolve => {
    chrome.storage.sync.get(keys, resolve);
  }), keys);
  let original = await readSettings();
  for (let i = 0; temporary && i < 50 && keys.some(key => !(key in original)); i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    original = await readSettings();
  }
  try {
    if (temporary) await check('fresh-install defaults', async () => {
      assert(original['store.settings.sidebar_chk_home'] === true);
      assert(original['store.settings.appearance_theme_dark'] === false);
    });
    const page = await context.newPage();
    if (login) {
      await page.goto('https://www.deezer.com/login');
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      await terminal.question('Sign in manually to the dedicated test account in the browser, then press Enter. ');
      terminal.close();
      add('manual login', 'not_run', 'Profile saved locally; login success is checked by live scenarios, not assumed.');
    } else {
      const set = async (key, value) => options.evaluate(({ key, value }) => new Promise(resolve => {
        chrome.storage.sync.set({ [`store.settings.${key}`]: value }, resolve);
      }), { key, value });
      await check('settings checkbox saves and survives reload', async () => {
        const checkbox = options.locator('input[type=checkbox]:not(#search-result-container *)').first();
        const before = await checkbox.isChecked();
        await checkbox.setChecked(!before);
        for (let i = 0; i < 50 && (await readSettings())[keys[0]] !== !before; i++) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert((await readSettings())[keys[0]] === !before);
        await options.reload();
        assert(await options.locator('input[type=checkbox]:not(#search-result-container *)').first().isChecked() === !before);
      });
      await check('options tabs and search', async () => {
        await options.locator('#tab-container').getByText('Actions', { exact: true }).click();
        await options.getByText('There is an action', { exact: false }).first().waitFor();
        await options.locator('#tab-container').getByText('Appearance', { exact: true }).click();
        await options.getByText('Apply dark theme', { exact: true }).first().waitFor();
        await options.locator('#search').pressSequentially('home');
        await options.locator('#search-result-container input[type=checkbox]').waitFor();
        await options.locator('#tab-container').getByText('Sidebar Menu', { exact: true }).click();
        assert(await options.locator('input[type=checkbox]:visible').count() === 7);
      });
      const artist = 'https://www.deezer.com/en/artist/27';
      const openCatalog = async () => {
        const response = await page.goto(artist, { waitUntil: 'domcontentloaded', timeout: 45000 });
        if (!response?.ok() || !/^https:\/\/www\.deezer\.com\/(?:[a-z-]+\/)?artist\/27\/?$/.test(page.url().split('?')[0])) {
          throw new Error('Artist route unavailable');
        }
        // The initial HTML contains hidden links that disappear during hydration.
        await page.waitForFunction(() => document.querySelector('nav') &&
          document.body.innerText.includes('Daft Punk') &&
          [...document.querySelectorAll('a[href*="/album/"]')].some(a => a.offsetWidth && a.offsetHeight),
          null, { timeout: 45000 });
      };
      await set('sidebar_chk_home', true);
      await set('appearance_theme_dark', true);
      await openCatalog();
      add('live artist catalog rendered', 'passed');
      const theme = () => page.evaluate(() => ({
        classes: document.documentElement.matches('.deezer-enhancement.dark-theme'),
        background: getComputedStyle(document.body).backgroundColor
      }));
      const enabled = await theme();
      add('dark theme enabled on live Deezer',
        enabled.classes && enabled.background === 'rgb(52, 52, 66)' ? 'passed' : 'failed', enabled);
      const grid = '.thumbnail-grid .thumbnail:not(.thumbnail-rounded)';
      if (await page.evaluate(selector => !!document.querySelector(selector), grid)) {
        await check('one plus button per album', async () => {
          await page.waitForFunction(selector => {
            const albums = [...document.querySelectorAll(selector)];
            return albums.length && albums.every(el => el.querySelectorAll('.plus-container').length === 1);
          }, grid);
        });
      } else {
        const legacyApi = await page.evaluate(() => typeof window.webpackJsonp === 'function');
        add('one plus button per album', 'not_run', legacyApi ? 'Legacy album grid absent.'
          : 'Visible album links, but no legacy grid or webpackJsonp. Playlist integration unavailable.');
      }
      await set('appearance_theme_dark', false);
      await openCatalog();
      const disabled = await theme();
      add('dark theme disabled after reload', disabled.classes ? 'failed' : 'passed', disabled);
      const home = page.locator('ul li [data-type=home]');
      if (await page.evaluate(() => !!document.querySelector('ul li [data-type=home]'))) {
        await set('sidebar_chk_home', false);
        await openCatalog();
        await check('sidebar home hidden on live Deezer', () => home.first().waitFor({ state: 'detached' }));
        await set('sidebar_chk_home', true);
        await openCatalog();
        await check('sidebar home restored on reload', () => home.first().waitFor({ state: 'attached' }));
      } else add('sidebar hide and restore', 'not_run', 'Navigation rendered without the legacy Home selector.');
    }
  } finally {
    if (!temporary && !login) {
      await options.evaluate(({ keys, original }) => new Promise(resolve => {
        chrome.storage.sync.remove(keys.filter(k => !(k in original)), () => chrome.storage.sync.set(original, resolve));
      }), { keys, original });
    }
  }
} catch (error) {
  const missingLibraries = /Host system is missing dependencies|error while loading shared libraries/.test(error.message);
  const live = report.checks.some(c => c.name === 'settings checkbox saves and survives reload');
  add(live ? 'live artist scenario' : 'browser and extension setup', 'not_run', live
    ? 'Could not complete the artist scenario. Check network, login, region, page layout and browser availability.'
    : missingLibraries
    ? 'Browser system libraries are missing. No live checks ran.'
    : 'Browser launch, extension initialization, or scenario setup unavailable. Check the browser executable, MV2 support, and options page interactively. No complete live baseline is implied.');
} finally {
  await writeFile(resolve(output, 'live.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
  if (context) {
    if (temporary) for (const page of context.pages()) await page.close().catch(() => {});
    await context.close();
  }
  if (temporary) await rm(profilePath, { recursive: true, force: true });
  if (!login || !report.checks.some(c => c.name === 'manual login')) process.exitCode = report.checks.some(c => c.status === 'failed') ? 1
    : report.checks.some(c => c.status === 'not_run') ? 2 : 0;
}
