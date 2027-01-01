import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium } from 'playwright';
import {
  ARTIST_URL,
  EXIT,
  OFFICIAL_LOGIN_URL,
  SETTING_KEYS
} from './signed-in-core.mjs';
import {
  detectBarrier,
  hasAuthenticatedEvidence,
  inspectLoginContext,
  inspectTrustedLoginForm
} from './signed-in-page.mjs';
import { checkAlbum, checkMenu } from './signed-in-scenarios.mjs';
import { runSignedIn } from './signed-in.mjs';

const root = resolve(import.meta.dirname, '..');
const ACCOUNT_LOGIN_URL = 'https://account.deezer.com/de/login/';
const ACCOUNT_LOGIN_SUBMIT_EVENT_URL = 'https://account.deezer.com/de/login/__qa_submit';
const ACCOUNT_LOGIN_INPUT_EVENT_URL = 'https://account.deezer.com/de/login/__qa_input';
const ARTIST_API_EVENT_URL = 'https://www.deezer.com/en/artist/27/__qa_api';
const HOME_URL = 'https://www.deezer.com/en/';
const WORKER_PATH = '/src/bg/background.js';
const OPTIONS_PATH = '/src/options_custom/index.html';

const SYNTHETIC_CREDENTIALS = Object.freeze({
  ok: true,
  email: 'qa-synthetic-user@example.invalid',
  password: 'qa-synthetic-password-do-not-use'
});

function htmlPage(title, body, { style = '', script = '' } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <style>
    body { margin: 0; background-color: rgb(255, 255, 255); font-family: sans-serif; }
    a, button, input, li { min-width: 10px; min-height: 10px; }
    ${style}
  </style>
</head>
<body>
  ${body}
  ${script ? `<script>${script}</script>` : ''}
</body>
</html>`;
}

function redirectInterstitial(destination) {
  const safeDestination = JSON.stringify(destination);
  return htmlPage(
    'Offline Redirect',
    '<p>Redirecting to offline synthetic destination.</p>',
    {
      script: `window.addEventListener('DOMContentLoaded', () => {
        setTimeout(() => { window.location.replace(${safeDestination}); }, 0);
      });`
    }
  );
}

function loginFormPage({
  action = ACCOUNT_LOGIN_URL,
  method = 'post',
  target = '_self',
  submitAttrs = '',
  extraHtml = '',
  onSubmitScript = '',
  trackEvents = false
} = {}) {
  const methodAttr = method === null ? '' : ` method="${method}"`;
  const eventScript = trackEvents
    ? `
      const qaForm = document.getElementById('login-form');
      if (qaForm) {
        qaForm.addEventListener('submit', event => {
          event.preventDefault();
          fetch('/de/login/__qa_submit', { method: 'POST' }).catch(() => {});
        });
        qaForm.addEventListener('input', () => {
          fetch('/de/login/__qa_input', { method: 'POST' }).catch(() => {});
        });
      }
    `
    : '';
  return htmlPage(
    'Offline Login',
    `${extraHtml}
    <form id="login-form" action="${action}"${methodAttr} target="${target}">
      <input type="email" name="email" id="login_mail" autocomplete="email" />
      <input type="password" name="password" id="login_password" />
      <button type="submit"${submitAttrs}>Log in</button>
    </form>`,
    {
      script: `${eventScript}\n${onSubmitScript}`
    }
  );
}

function twoStepLoginPage({ outcome = 'success' } = {}) {
  const finalScript = outcome === 'success'
    ? "window.location.assign('https://www.deezer.com/en/');"
    : `const err = document.createElement('div');
       err.setAttribute('role', 'alert');
       err.className = 'login-error';
       err.textContent = 'Your email or password is incorrect.';
       document.body.appendChild(err);`;
  return htmlPage(
    'Offline Two-Step Login',
    `<form id="email-form" action="${ACCOUNT_LOGIN_URL}">
      <input type="email" name="email" id="login_mail" autocomplete="email" />
      <button type="submit">Continue</button>
    </form>`,
    {
      script: `
        window.__qaSubmits = 0;
        const form = document.getElementById('email-form');
        form.addEventListener('submit', event => {
          event.preventDefault();
          window.__qaSubmits += 1;
          fetch('/de/login/__qa_submit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ step: window.__qaSubmits })
          }).catch(() => {});
          if (window.__qaSubmits === 1) {
            form.innerHTML = '<input type="password" name="password" id="login_password" /><button type="submit">Log in</button>';
            return;
          }
          ${finalScript}
        });
      `
    }
  );
}

function authenticatedHomePage({ dropAuthOnReload = false } = {}) {
  const script = dropAuthOnReload
    ? `
      const count = Number(sessionStorage.getItem('qa_loads') || '0') + 1;
      sessionStorage.setItem('qa_loads', String(count));
      if (count >= 2) {
        const logout = document.querySelector('[data-type="logout"]');
        if (logout) logout.remove();
      }
    `
    : '';
  return htmlPage(
    'Offline Deezer Home',
    `<nav aria-label="Sidebar">
      <ul>
        <li><a href="/en/" data-type="home">Home</a></li>
        <li><a href="/en/playlists" data-type="playlists">Playlists</a></li>
        <li><a href="/en/profile/12345" data-type="profile">Profile</a></li>
        <li><a href="/en/logout" data-type="logout">Log out</a></li>
      </ul>
    </nav>
    <main>Offline authenticated catalog</main>`,
    { script }
  );
}

function artistPage({
  withLegacy = true,
  albumCount = 1,
  includeRounded = true,
  duplicatePlus = false,
  roundedHasPlus = false
} = {}) {
  const albums = Array.from({ length: albumCount }, (_, index) => {
    const albumId = 1000 + index;
    const plusItem = '<li class="action-item plus-container"><button class="action-item-btn"><span class="icon plus"></span></button></li>';
    const extraPlus = duplicatePlus ? `${plusItem}${plusItem}` : '';
    return `<li class="thumbnail" style="width:180px;height:180px;position:relative;">
      <div class="picture">
        <ul class="action">${extraPlus}</ul>
      </div>
      <div class="thumbnail-caption">
        <h4 class="heading-4"><a href="/en/album/${albumId}">Synthetic Album ${index + 1}</a></h4>
      </div>
    </li>`;
  }).join('\n');
  const rounded = includeRounded
    ? `<li class="thumbnail thumbnail-rounded" style="width:120px;height:120px;">
        <ul class="action">${roundedHasPlus ? '<li class="action-item plus-container"><button class="action-item-btn"><span class="icon plus"></span></button></li>' : ''}</ul>
      </li>`
    : '';
  const webpackScript = withLegacy
    ? `
      window.__qaApiCalls = [];
      const mockApi = {
        a: {
          call(req) {
            window.__qaApiCalls.push(req.method);
            fetch('/en/artist/27/__qa_api', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ method: req.method })
            }).catch(() => {});
            if (req.method === 'deezer.pageProfile' && typeof req.success === 'function') {
              req.success({
                TAB: {
                  playlists: {
                    data: [{ PLAYLIST_ID: '101', TITLE: 'Synthetic Playlist' }]
                  }
                }
              });
            }
          }
        }
      };
      window.webpackJsonp = function (_chunks, modules) {
        const entry = modules && modules['deezerify/js/deezerify-plus-button.js'];
        if (typeof entry === 'function') {
          entry({}, {}, name => (name === './js/_modules/api.js' ? mockApi : {}));
        }
      };
    `
    : '';
  return htmlPage(
    'Offline Artist 27',
    `<nav aria-label="Account">
      <ul>
        <li><a href="/en/profile/12345" data-type="profile">Profile</a></li>
        <li><a href="/en/logout" data-type="logout">Log out</a></li>
      </ul>
    </nav>
    <div class="page-main">
      <ul class="thumbnail-grid thumbnail-grid-responsive">
        ${albums}
        ${rounded}
      </ul>
    </div>`,
    {
      style: `
        .thumbnail-grid { list-style: none; display: flex; gap: 16px; padding: 0; margin: 20px; }
        .thumbnail ul.action { list-style: none; padding: 0; margin: 0; }
        .thumbnail .action-item-btn { width: 32px; height: 32px; display: inline-block; }
        .page-contextmenu.deezerify { position: fixed; width: 250px; height: 180px; background: white; border: 1px solid #ccc; }
      `,
      script: webpackScript
    }
  );
}

describe('real Chromium offline fixture verification', () => {
  let profile;
  let context;
  let workerUrl;
  let blockedRequests;
  let secretUrlHits;

  before(async () => {
    const output = resolve(root, 'test-results');
    await mkdir(output, { recursive: true });
    profile = await mkdtemp(resolve(output, 'signed-in-browser-'));
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      ignoreDefaultArgs: ['--disable-extensions'],
      timeout: 30000,
      ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
      // Fail closed if any request bypasses Playwright route interception.
      proxy: { server: 'http://127.0.0.1:9', bypass: '<-loopback>' },
      serviceWorkers: 'block',
      args: [
        `--disable-extensions-except=${root}`,
        `--load-extension=${root}`,
        '--disable-quic',
        '--host-resolver-rules=MAP * ~NOTFOUND'
      ]
    });
    context.setDefaultTimeout(10000);
    const isExtensionWorker = worker => {
      try {
        const parsed = new URL(worker.url());
        return parsed.protocol === 'chrome-extension:' && parsed.pathname === WORKER_PATH;
      } catch {
        return false;
      }
    };
    const worker = context.serviceWorkers().find(isExtensionWorker) ??
      await context.waitForEvent('serviceworker', { predicate: isExtensionWorker, timeout: 10000 });
    workerUrl = worker.url();
  });

  after(async () => {
    try {
      await context?.close();
    } finally {
      if (profile) await rm(profile, { recursive: true, force: true });
    }
  });

  async function withRoutes(handler, fn) {
    blockedRequests = [];
    secretUrlHits = [];
    const router = route => {
      const request = route.request();
      const url = request.url();
      if (url.includes(SYNTHETIC_CREDENTIALS.email) ||
          url.includes(encodeURIComponent(SYNTHETIC_CREDENTIALS.email)) ||
          url.includes(SYNTHETIC_CREDENTIALS.password) ||
          url.includes(encodeURIComponent(SYNTHETIC_CREDENTIALS.password))) {
        secretUrlHits.push(url);
      }
      const handled = handler(route, request, url);
      if (handled !== false) return handled;
      blockedRequests.push(url);
      return route.abort('blockedbyclient');
    };
    await context.route(/^https?:\/\//, router);
    try {
      return await fn();
    } finally {
      await context.unroute(/^https?:\/\//, router);
      assert.deepEqual(secretUrlHits, [], 'Credentials must never appear in any request URL');
    }
  }

  async function readExtensionStorage() {
    const optionsUrl = new URL(workerUrl);
    optionsUrl.pathname = OPTIONS_PATH;
    const optionsPage = await context.newPage();
    try {
      await optionsPage.goto(optionsUrl.href, { waitUntil: 'domcontentloaded' });
      return await optionsPage.evaluate(
        `chrome.storage.sync.get(${JSON.stringify(SETTING_KEYS)})`
      );
    } finally {
      await optionsPage.close();
    }
  }

  it('runs setup through authenticated checks and read-only menu open/dismissal with the real extension', async () => {
    const lines = [];
    const visitedDocs = [];
    const apiCalls = [];
    const submitSteps = [];
    const homeBody = authenticatedHomePage();
    const artistBody = artistPage({ withLegacy: true, albumCount: 1, includeRounded: true });
    const loginBody = twoStepLoginPage({ outcome: 'success' });
    const interstitialBody = redirectInterstitial(ACCOUNT_LOGIN_URL);

    const outcome = await withRoutes((route, request, url) => {
      if (url === ACCOUNT_LOGIN_SUBMIT_EVENT_URL && request.method() === 'POST') {
        const data = JSON.parse(request.postData() || '{}');
        submitSteps.push(data.step);
        return route.fulfill({ status: 204, body: '' });
      }
      if (url === ARTIST_API_EVENT_URL && request.method() === 'POST') {
        const data = JSON.parse(request.postData() || '{}');
        apiCalls.push(data.method);
        return route.fulfill({ status: 204, body: '' });
      }
      if (request.method() !== 'GET' || request.resourceType() !== 'document') return false;
      visitedDocs.push(url);
      if (url === OFFICIAL_LOGIN_URL) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: interstitialBody });
      }
      if (url === ACCOUNT_LOGIN_URL) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: loginBody });
      }
      if (url === HOME_URL) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: homeBody });
      }
      if (url === ARTIST_URL) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: artistBody });
      }
      return false;
    }, () => runSignedIn({
      context,
      credentials: SYNTHETIC_CREDENTIALS,
      emit: line => lines.push(line)
    }));

    const diag = lines.join('\n');
    assert.ok(visitedDocs.includes(ACCOUNT_LOGIN_URL), `Expected alternate login host to load\n${diag}`);
    assert.ok(visitedDocs.includes(HOME_URL), `Expected home page to load\n${diag}`);
    assert.ok(visitedDocs.includes(ARTIST_URL), `Expected artist page to load\n${diag}`);
    assert.equal(outcome.exitCode, EXIT.passed, diag);
    assert.deepEqual(lines, [
      'auth passed',
      'sidebar passed',
      'theme passed',
      'album passed',
      'menu passed'
    ]);
    assert.deepEqual(submitSteps, [1, 2], `Expected two-step login to submit once per step\n${diag}`);
    assert.deepEqual(apiCalls, ['deezer.pageProfile'], `Expected read-only menu check to call only deezer.pageProfile\n${diag}`);
    assert.equal(diag.includes(SYNTHETIC_CREDENTIALS.email), false);
    assert.equal(diag.includes(SYNTHETIC_CREDENTIALS.password), false);
    assert.deepEqual(blockedRequests, []);

    const stored = await readExtensionStorage();
    assert.deepEqual(stored, {
      'store.settings.sidebar_chk_home': true,
      'store.settings.appearance_theme_dark': false
    });
  });

  it('rejects public numeric profile links and generic avatars without logout controls', async () => {
    const publicProfileHtml = htmlPage(
      'Public Profile Page',
      `<header>
        <a href="/en/profile/987654321">Artist Fan 987654321</a>
        <div data-testid="user-avatar" style="width:40px;height:40px;background:#ccc;"></div>
      </header>
      <main>Public content only</main>`,
      { script: 'window.webpackJsonp = () => {};' }
    );
    await withRoutes((route, request, url) => {
      if (url === HOME_URL && request.method() === 'GET' && request.resourceType() === 'document') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: publicProfileHtml });
      }
      return false;
    }, async () => {
      const page = await context.newPage();
      try {
        await page.goto(HOME_URL, { waitUntil: 'domcontentloaded' });
        assert.equal(await hasAuthenticatedEvidence(page), false);
      } finally {
        await page.close();
      }
    });
  });

  it('rejects authenticated state when a barrier appears alongside account UI', async () => {
    const barrierWithAccountHtml = htmlPage(
      'Challenge Page',
      `<nav>
        <a href="/en/profile/12345" data-type="profile">Profile</a>
        <a href="/en/logout" data-type="logout">Log out</a>
      </nav>
      <div class="cf-turnstile" style="width:120px;height:60px;">Verify you are human</div>`
    );
    await withRoutes((route, request, url) => {
      if (url === HOME_URL && request.method() === 'GET' && request.resourceType() === 'document') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: barrierWithAccountHtml });
      }
      return false;
    }, async () => {
      const page = await context.newPage();
      try {
        await page.goto(HOME_URL, { waitUntil: 'domcontentloaded' });
        assert.equal(await detectBarrier(page), 'captcha');
        assert.equal(await hasAuthenticatedEvidence(page), false);
      } finally {
        await page.close();
      }
    });
  });

  it('blocks unsafe login host redirects, formaction/formmethod/formtarget overrides, and iframe forms', async () => {
    // 1. Off-origin redirect via runSignedIn (200 HTML interstitial avoids Playwright 302 bypass)
    const redirectLines = [];
    const redirectDocs = [];
    const offOriginUrl = 'https://evil.example/login';
    const redirectOutcome = await withRoutes((route, request, url) => {
      if (request.method() !== 'GET' || request.resourceType() !== 'document') return false;
      redirectDocs.push(url);
      if (url === OFFICIAL_LOGIN_URL) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: redirectInterstitial(offOriginUrl)
        });
      }
      if (url === offOriginUrl) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: loginFormPage({ action: offOriginUrl })
        });
      }
      return false;
    }, () => runSignedIn({
      context,
      credentials: SYNTHETIC_CREDENTIALS,
      emit: line => redirectLines.push(line)
    }));
    const redirectDiag = redirectLines.join('\n');
    assert.ok(redirectDocs.includes(offOriginUrl), `Expected off-origin redirect target to load\n${redirectDiag}`);
    assert.equal(redirectOutcome.exitCode, EXIT.incomplete, redirectDiag);
    assert.equal(redirectLines[0], 'auth blocked origin', redirectDiag);

    // 2. Submit button overrides on trusted login URL
    const unsafeForms = [
      { label: 'off-origin formaction', html: loginFormPage({ submitAttrs: ' formaction="https://evil.example/steal"' }), reason: 'form_untrusted' },
      { label: 'get formmethod', html: loginFormPage({ submitAttrs: ' formmethod="get"' }), reason: 'form_untrusted' },
      { label: 'blank formtarget', html: loginFormPage({ submitAttrs: ' formtarget="_blank"' }), reason: 'form_untrusted' },
      { label: 'query in action', html: loginFormPage({ action: `${ACCOUNT_LOGIN_URL}?next=https://evil.example` }), reason: 'form_untrusted' }
    ];
    for (const testCase of unsafeForms) {
      await withRoutes((route, request, url) => {
        if (url === ACCOUNT_LOGIN_URL && request.method() === 'GET' && request.resourceType() === 'document') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: testCase.html });
        }
        return false;
      }, async () => {
        const page = await context.newPage();
        try {
          await page.goto(ACCOUNT_LOGIN_URL, { waitUntil: 'domcontentloaded' });
          const inspection = await inspectTrustedLoginForm(page);
          assert.equal(inspection.trusted, false, testCase.label);
          assert.equal(inspection.reason, testCase.reason, testCase.label);
        } finally {
          await page.close();
        }
      });
    }

    // 3. Iframe login form on trusted login URL
    const iframeUrl = `${ACCOUNT_LOGIN_URL}embed`;
    const iframeHostHtml = htmlPage(
      'Offline Iframe Host',
      `<iframe id="login-frame" src="${iframeUrl}" style="width:400px;height:300px;"></iframe>`
    );
    await withRoutes((route, request, url) => {
      if (request.method() === 'GET' && request.resourceType() === 'document') {
        if (url === ACCOUNT_LOGIN_URL) {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: iframeHostHtml });
        }
        if (url === iframeUrl) {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: loginFormPage() });
        }
      }
      return false;
    }, async () => {
      const page = await context.newPage();
      try {
        await page.goto(ACCOUNT_LOGIN_URL, { waitUntil: 'load' });
        const childFrame = page.frames().find(frame => frame.url() === iframeUrl);
        assert.ok(childFrame, 'iframe login fixture must load');
        const topInspection = await inspectTrustedLoginForm(page);
        assert.equal(topInspection.trusted, false, 'top frame without form must not trust iframe form');
        assert.equal(topInspection.reason, 'form_untrusted');
        const childContext = await inspectLoginContext(childFrame);
        assert.equal(childContext.topFrame, false, 'iframe context must not be treated as top frame');
        const childInspection = await inspectTrustedLoginForm(childFrame);
        assert.equal(childInspection.trusted, false, 'iframe form must be rejected as non-top-frame');
        assert.equal(childInspection.reason, 'top_frame');
      } finally {
        await page.close();
      }
    });
  });

  it('submits at most once on failed login and stops without filling on session barriers', async () => {
    const failedLines = [];
    const failedDocs = [];
    const failedSubmitSteps = [];
    const interstitialBody = redirectInterstitial(ACCOUNT_LOGIN_URL);

    const failedOutcome = await withRoutes((route, request, url) => {
      if (url === ACCOUNT_LOGIN_SUBMIT_EVENT_URL && request.method() === 'POST') {
        const data = JSON.parse(request.postData() || '{}');
        failedSubmitSteps.push(data.step);
        return route.fulfill({ status: 204, body: '' });
      }
      if (request.method() !== 'GET' || request.resourceType() !== 'document') return false;
      failedDocs.push(url);
      if (url === OFFICIAL_LOGIN_URL) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: interstitialBody });
      }
      if (url === ACCOUNT_LOGIN_URL) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: twoStepLoginPage({ outcome: 'failed' })
        });
      }
      return false;
    }, () => runSignedIn({
      context,
      credentials: SYNTHETIC_CREDENTIALS,
      emit: line => failedLines.push(line)
    }));
    const failedDiag = failedLines.join('\n');
    assert.ok(failedDocs.includes(ACCOUNT_LOGIN_URL), `Expected alternate login host to load\n${failedDiag}`);
    assert.equal(failedOutcome.exitCode, EXIT.incomplete, failedDiag);
    assert.deepEqual(failedLines, [
      'auth blocked failed_login',
      'sidebar not_run auth_blocked',
      'theme not_run auth_blocked',
      'album not_run auth_blocked',
      'menu not_run auth_blocked'
    ]);
    assert.deepEqual(failedSubmitSteps, [1, 2], `Expected invalid two-step login to submit once per step with no retry\n${failedDiag}`);

    const barrierLines = [];
    const barrierDocs = [];
    let barrierSubmits = 0;
    let barrierInputs = 0;
    const barrierHtml = loginFormPage({
      extraHtml: '<div class="cf-turnstile" style="width:120px;height:60px;">Verify you are human</div>',
      trackEvents: true
    });
    const barrierOutcome = await withRoutes((route, request, url) => {
      if (url === ACCOUNT_LOGIN_SUBMIT_EVENT_URL && request.method() === 'POST') {
        barrierSubmits += 1;
        return route.fulfill({ status: 204, body: '' });
      }
      if (url === ACCOUNT_LOGIN_INPUT_EVENT_URL && request.method() === 'POST') {
        barrierInputs += 1;
        return route.fulfill({ status: 204, body: '' });
      }
      if (request.method() !== 'GET' || request.resourceType() !== 'document') return false;
      barrierDocs.push(url);
      if (url === OFFICIAL_LOGIN_URL) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: interstitialBody });
      }
      if (url === ACCOUNT_LOGIN_URL) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: barrierHtml });
      }
      return false;
    }, () => runSignedIn({
      context,
      credentials: SYNTHETIC_CREDENTIALS,
      emit: line => barrierLines.push(line)
    }));
    const barrierDiag = barrierLines.join('\n');
    assert.ok(barrierDocs.includes(ACCOUNT_LOGIN_URL), `Expected alternate login host to load\n${barrierDiag}`);
    assert.equal(barrierOutcome.exitCode, EXIT.incomplete, barrierDiag);
    assert.equal(barrierLines[0], 'auth blocked captcha', barrierDiag);
    assert.equal(barrierSubmits, 0, `Expected captcha barrier to block submission\n${barrierDiag}`);
    assert.equal(barrierInputs, 0, `Expected captcha barrier to stop before filling credentials\n${barrierDiag}`);
  });

  it('reports auth_lost and stops remaining feature checks on mid-run session loss', async () => {
    const lines = [];
    const visitedDocs = [];
    const interstitialBody = redirectInterstitial(ACCOUNT_LOGIN_URL);

    const outcome = await withRoutes((route, request, url) => {
      if (url === ACCOUNT_LOGIN_SUBMIT_EVENT_URL && request.method() === 'POST') {
        return route.fulfill({ status: 204, body: '' });
      }
      if (request.method() !== 'GET' || request.resourceType() !== 'document') return false;
      visitedDocs.push(url);
      if (url === OFFICIAL_LOGIN_URL) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: interstitialBody });
      }
      if (url === ACCOUNT_LOGIN_URL) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: twoStepLoginPage({ outcome: 'success' })
        });
      }
      if (url === HOME_URL) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: authenticatedHomePage({ dropAuthOnReload: true })
        });
      }
      return false;
    }, () => runSignedIn({
      context,
      credentials: SYNTHETIC_CREDENTIALS,
      emit: line => lines.push(line)
    }));

    const diag = lines.join('\n');
    assert.ok(visitedDocs.includes(ACCOUNT_LOGIN_URL), `Expected alternate login host to load\n${diag}`);
    assert.ok(visitedDocs.includes(HOME_URL), `Expected home page to load\n${diag}`);
    assert.equal(outcome.exitCode, EXIT.failed, diag);
    assert.deepEqual(lines, [
      'auth failed auth_lost',
      'sidebar not_run auth_lost',
      'theme not_run auth_lost',
      'album not_run auth_lost',
      'menu not_run auth_lost'
    ]);
  });

  it('distinguishes album missing, legacy_missing, plus_count failures, and menu plus_missing', async () => {
    const cases = [
      {
        label: 'album_missing',
        html: artistPage({ withLegacy: false, albumCount: 0, includeRounded: false }),
        expectedAlbum: { check: 'album', status: 'missing', reason: 'album_missing' },
        expectedMenu: { check: 'menu', status: 'not_run', reason: 'plus_missing' }
      },
      {
        label: 'legacy_missing',
        html: artistPage({ withLegacy: false, albumCount: 1, includeRounded: false }),
        expectedAlbum: { check: 'album', status: 'unavailable', reason: 'legacy_missing' }
      },
      {
        label: 'duplicate plus_count',
        html: artistPage({ withLegacy: true, albumCount: 1, duplicatePlus: true }),
        expectedAlbum: { check: 'album', status: 'failed', reason: 'plus_count' },
        precondition: async page => {
          const count = await page.locator('.thumbnail-grid .thumbnail:not(.thumbnail-rounded) .plus-container').count();
          assert.equal(count, 2, 'duplicate plus fixture must seed two real .plus-container controls');
        }
      },
      {
        label: 'rounded thumbnail plus_count',
        html: artistPage({ withLegacy: true, albumCount: 1, includeRounded: true, roundedHasPlus: true }),
        expectedAlbum: { check: 'album', status: 'failed', reason: 'plus_count' },
        precondition: async page => {
          const count = await page.locator('.thumbnail-grid .thumbnail.thumbnail-rounded .plus-container').count();
          assert.equal(count, 1, 'rounded thumbnail fixture must seed one .plus-container control');
        }
      }
    ];
    for (const testCase of cases) {
      await withRoutes((route, request, url) => {
        if (url === ARTIST_URL && request.method() === 'GET' && request.resourceType() === 'document') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: testCase.html });
        }
        return false;
      }, async () => {
        const page = await context.newPage();
        try {
          await page.goto(ARTIST_URL, { waitUntil: 'domcontentloaded' });
          if (testCase.precondition) {
            await testCase.precondition(page);
          }
          assert.deepEqual(await checkAlbum({ page, timeoutMs: 250 }), testCase.expectedAlbum, testCase.label);
          if (testCase.expectedMenu) {
            assert.deepEqual(await checkMenu({ page, timeoutMs: 250 }), testCase.expectedMenu, testCase.label);
          }
        } finally {
          await page.close();
        }
      });
    }
  });
});
