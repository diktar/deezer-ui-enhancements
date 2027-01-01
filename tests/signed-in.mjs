import { chromium } from 'playwright';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ARTIST_URL,
  AuthLostError,
  CHECKS,
  EXIT,
  REQUIRED_CHECKS,
  SETTING_KEYS,
  buildBrowserEnvironment,
  computeExitCode,
  formatSafeLines,
  isTrustedArtistUrl,
  makeResult,
  readCredentials
} from './signed-in-core.mjs';
import { waitForAuthenticatedEvidence } from './signed-in-page.mjs';
import { signInWithCredentials } from './signed-in-login.mjs';
import { checkAlbum, checkMenu, checkSidebar, checkTheme } from './signed-in-scenarios.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function getStorage(page, keys) {
  return page.evaluate(keys => chrome.storage.sync.get(keys), keys);
}

function setStorage(page, values) {
  return page.evaluate(values => chrome.storage.sync.set(values), values);
}

function restoreStorage(page, keys, original) {
  return page.evaluate(({ keys, original }) => chrome.storage.sync
    .remove(keys.filter(key => !(key in original)))
    .then(() => chrome.storage.sync.set(original)), { keys, original });
}

async function openOptionsPage(context, manifest) {
  const serviceWorker = typeof manifest?.background?.service_worker === 'string'
    ? manifest.background.service_worker
    : '';
  const workerPath = '/' + serviceWorker.replace(/^\/+/, '');
  if (serviceWorker.length === 0 || workerPath === '/' || workerPath.split('/').includes('..')) {
    throw new Error('worker');
  }
  const isWorker = worker => {
    try {
      const url = new URL(worker.url());
      return url.protocol === 'chrome-extension:' &&
        url.hostname !== '' &&
        url.pathname === workerPath;
    } catch {
      return false;
    }
  };
  const worker = context.serviceWorkers().find(isWorker) ??
    await context.waitForEvent('serviceworker', { predicate: isWorker, timeout: 15000 });
  const workerUrl = new URL(worker.url());
  if (workerUrl.protocol !== 'chrome-extension:' ||
      workerUrl.hostname === '' ||
      workerUrl.pathname !== workerPath) {
    throw new Error('worker');
  }
  const rawOptions = typeof manifest?.options_page === 'string' ? manifest.options_page : '';
  const optionsPath = '/' + rawOptions.replace(/^\/+/, '');
  if (rawOptions.length === 0 ||
      /^[a-z][a-z0-9+.-]*:/i.test(rawOptions) ||
      optionsPath.split('/').includes('..') ||
      optionsPath.includes('?') ||
      optionsPath.includes('#')) {
    throw new Error('options');
  }
  const optionsUrl = new URL(workerUrl.href);
  optionsUrl.pathname = optionsPath;
  optionsUrl.search = '';
  optionsUrl.hash = '';
  if (optionsUrl.protocol !== 'chrome-extension:' ||
      optionsUrl.hostname !== workerUrl.hostname ||
      optionsUrl.pathname !== optionsPath) {
    throw new Error('options');
  }
  const page = await context.newPage();
  try {
    await page.goto(optionsUrl.href, { waitUntil: 'domcontentloaded', timeout: 15000 });
    const deadline = Date.now() + 15000;
    let stored = await page.evaluate(() => chrome.storage.sync.get(null));
    while (Object.keys(stored).length === 0 && Date.now() < deadline) {
      await delay(100);
      stored = await page.evaluate(() => chrome.storage.sync.get(null));
    }
    if (Object.keys(stored).length === 0) throw new Error('storage');
    return page;
  } catch (error) {
    try {
      await page.close();
    } catch {
    }
    throw error;
  }
}

export async function runSignedIn(options = {}) {
  const env = options.env ?? process.env;
  const emit = typeof options.emit === 'function' ? options.emit : line => console.log(line);
  const credentials = options.credentials ?? readCredentials(env);
  const results = [];

  const output = () => {
    const ordered = [...results].sort((a, b) => CHECKS.indexOf(a.check) - CHECKS.indexOf(b.check));
    let lines;
    try {
      lines = formatSafeLines(ordered);
    } catch {
      lines = ['setup failed'];
      for (const line of lines) emit(line);
      return { results: [], lines, exitCode: EXIT.failed };
    }
    for (const line of lines) emit(line);
    return { results: ordered, lines, exitCode: computeExitCode(ordered) };
  };

  const pushNotRun = (reason, checks = ['sidebar', 'theme', 'album', 'menu']) => {
    for (const check of checks) results.push(makeResult(check, 'not_run', reason));
  };

  if (!credentials.ok) {
    results.push(makeResult('auth', 'not_run', 'missing_secrets'));
    pushNotRun('missing_secrets');
    return output();
  }

  let profilePath = null;
  let context = null;
  let ownsContext = false;
  let optionsPage = null;
  let original = null;
  const createdPages = [];

  try {
    let stage = 'browser';
    try {
      const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
      if (options.context) {
        context = options.context;
        ownsContext = false;
      } else {
        profilePath = await mkdtemp(join(tmpdir(), 'deezerify-signed-in-'));
        context = await chromium.launchPersistentContext(profilePath, {
          channel: 'chromium',
          headless: true,
          ignoreDefaultArgs: ['--disable-extensions'],
          acceptDownloads: false,
          viewport: { width: 1440, height: 900 },
          env: buildBrowserEnvironment(env),
          args: [
            `--disable-extensions-except=${root}`,
            `--load-extension=${root}`
          ],
          timeout: 30000
        });
        ownsContext = true;
      }
      if (typeof options.configureContext === 'function') {
        await options.configureContext(context, { root, manifest });
      }
      if (typeof context.setDefaultTimeout === 'function') {
        context.setDefaultTimeout(15000);
      }
      stage = 'extension';
      optionsPage = await openOptionsPage(context, manifest);
      createdPages.push(optionsPage);
      stage = 'storage';
      original = await getStorage(optionsPage, SETTING_KEYS);
    } catch {
      results.push(makeResult('setup', 'failed'));
      results.push(makeResult('auth', 'not_run',
        stage === 'browser' ? 'browser_unavailable' : 'extension_unavailable'));
      pushNotRun('setup_failed');
      return output();
    }

    let page;
    try {
      page = await context.newPage();
      createdPages.push(page);
    } catch {
      results.push(makeResult('setup', 'failed'));
      results.push(makeResult('auth', 'not_run', 'browser_unavailable'));
      pushNotRun('setup_failed');
      return output();
    }

    const login = await signInWithCredentials(page, credentials);
    if (!login.ok) {
      results.push(makeResult('auth', 'blocked', login.reason));
      pushNotRun('auth_blocked');
      return output();
    }
    results.push(makeResult('auth', 'passed'));

    let authLost = false;
    const assertAuth = async () => {
      if (!(await waitForAuthenticatedEvidence(page, 12000))) {
        const index = results.findIndex(result => result.check === 'auth');
        const lost = makeResult('auth', 'failed', 'auth_lost');
        if (index === -1) results.push(lost);
        else results[index] = lost;
        throw new AuthLostError();
      }
    };
    const run = async (check, fn) => {
      try {
        await assertAuth();
        const result = await fn();
        await assertAuth();
        results.push(result);
        return result;
      } catch (error) {
        if (error instanceof AuthLostError) {
          authLost = true;
          return null;
        }
        const result = makeResult(check, 'failed', 'unexpected');
        results.push(result);
        return result;
      }
    };

    const setHome = value => setStorage(optionsPage, { 'store.settings.sidebar_chk_home': value });
    const setDark = value => setStorage(optionsPage, { 'store.settings.appearance_theme_dark': value });
    const reloadPage = async () => {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
    };

    if (!authLost) {
      await run('sidebar', () => checkSidebar({ page, setHome, reloadPage, assertAuth }));
    }
    if (!authLost) {
      await run('theme', () => checkTheme({ page, setDark, reloadPage, assertAuth }));
    }
    if (!authLost) {
      let artistReady = false;
      try {
        const response = await page.goto(ARTIST_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        if (!response || !response.ok() || !isTrustedArtistUrl(page.url())) throw new Error('artist');
        await assertAuth();
        artistReady = true;
      } catch (error) {
        if (error instanceof AuthLostError) {
          authLost = true;
        } else {
          results.push(makeResult('album', 'unavailable', 'artist_unavailable'));
          results.push(makeResult('menu', 'not_run', 'album_unavailable'));
        }
      }
      if (artistReady && !authLost) {
        const albumResult = await run('album', () => checkAlbum({ page, assertAuth }));
        if (!authLost) {
          if (albumResult && (albumResult.status === 'passed' || albumResult.status === 'failed')) {
            await run('menu', () => checkMenu({ page, assertAuth }));
          } else if (albumResult) {
            let reason = 'album_unavailable';
            if (albumResult.reason === 'legacy_missing') reason = 'legacy_missing';
            else if (albumResult.status === 'missing') reason = 'album_missing';
            results.push(makeResult('menu', 'not_run', reason));
          }
        }
      }
    }

    if (authLost) {
      const index = results.findIndex(result => result.check === 'auth');
      const lost = makeResult('auth', 'failed', 'auth_lost');
      if (index === -1) results.push(lost);
      else results[index] = lost;
      for (const check of ['sidebar', 'theme', 'album', 'menu']) {
        if (!results.some(result => result.check === check)) {
          results.push(makeResult(check, 'not_run', 'auth_lost'));
        }
      }
    }

    for (const check of REQUIRED_CHECKS) {
      if (!results.some(result => result.check === check)) {
        results.push(makeResult(check, 'not_run', authLost ? 'auth_lost' : 'unexpected'));
      }
    }
    return output();
  } finally {
    try {
      if (optionsPage && original) {
        await restoreStorage(optionsPage, SETTING_KEYS, original);
      }
    } catch {
    }
    if (ownsContext && context) {
      try {
        for (const page of context.pages()) {
          try {
            await page.close();
          } catch {
          }
        }
      } catch {
      }
      try {
        await context.close();
      } catch {
      }
    } else {
      for (const page of createdPages) {
        try {
          await page.close();
        } catch {
        }
      }
    }
    if (profilePath) {
      try {
        await rm(profilePath, { recursive: true, force: true, maxRetries: 3 });
      } catch {
      }
    }
  }
}

export async function main() {
  const outcome = await runSignedIn();
  process.exitCode = outcome.exitCode;
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  try {
    await main();
  } catch {
    console.log('setup failed');
    process.exitCode = EXIT.failed;
  }
}
