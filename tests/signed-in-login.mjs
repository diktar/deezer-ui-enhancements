import { setTimeout as delay } from 'node:timers/promises';
import {
  isOfficialHostUrl,
  isOfficialLoginUrl,
  OFFICIAL_LOGIN_URL
} from './signed-in-core.mjs';
import {
  detectBarrier,
  hasAuthenticatedEvidence,
  inspectLoginContext,
  inspectTrustedLoginForm
} from './signed-in-page.mjs';

const BARRIER_REASONS = new Set(['mfa', 'captcha', 'region', 'payment', 'failed_login']);

async function prepareLoginStep(page, required) {
  const context = await inspectLoginContext(page);
  if (!context.topFrame) return { ok: false, reason: 'top_frame' };
  if (!context.officialOrigin || !context.officialLogin) return { ok: false, reason: 'origin' };
  const barrier = await detectBarrier(page);
  if (barrier) return { ok: false, reason: barrier };
  const form = await inspectTrustedLoginForm(page);
  if (!form.trusted) return { ok: false, reason: form.reason || 'form_untrusted' };
  const hasEmail = form.kind === 'email' || form.kind === 'email_password';
  const hasPassword = form.kind === 'password' || form.kind === 'email_password';
  if (required === 'email' && !hasEmail) return { ok: false, reason: 'form_untrusted' };
  if (required === 'password' && !hasPassword) return { ok: false, reason: 'form_untrusted' };
  return { ok: true, form };
}

async function waitForTrustedForm(page, required, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastReason = 'form_untrusted';
  while (Date.now() < deadline) {
    if (typeof page.isClosed === 'function' && page.isClosed()) {
      return { ok: false, reason: 'failed_login' };
    }
    const step = await prepareLoginStep(page, required);
    if (step.ok) return step;
    lastReason = step.reason;
    if (BARRIER_REASONS.has(lastReason)) return step;
    await delay(200);
  }
  return { ok: false, reason: lastReason };
}

async function waitForPasswordForm(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastReason = 'failed_login';
  while (Date.now() < deadline) {
    if (typeof page.isClosed === 'function' && page.isClosed()) {
      return { ok: false, reason: 'failed_login' };
    }
    const step = await prepareLoginStep(page, 'password');
    if (step.ok) return { ok: true, form: step.form };
    lastReason = step.reason;
    if (BARRIER_REASONS.has(lastReason)) return { ok: false, reason: lastReason };
    await delay(200);
  }
  return { ok: false, reason: BARRIER_REASONS.has(lastReason) ? lastReason : 'failed_login' };
}

async function bindingStillValid(form) {
  try {
    return await form.binding.evaluate(value => {
      if (!value || !value.ok || value.document !== window.document) return false;
      if (window.top !== window || window.self !== window.top) return false;
      let base;
      try {
        base = new URL(value.document.baseURI);
      } catch {
        return false;
      }
      const hosts = ['www.deezer.com', 'account.deezer.com'];
      if (base.protocol !== 'https:' || base.port !== '' || base.username !== '' ||
          base.password !== '' || !hosts.includes(base.hostname) ||
          !/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?login\/?$/.test(base.pathname) ||
          base.search !== '' || base.hash !== '') return false;
      if (!value.form || value.form.ownerDocument !== value.document || !value.form.isConnected) return false;
      if (!value.submit || value.submit.ownerDocument !== value.document ||
          !value.submit.isConnected || value.submit.form !== value.form) return false;
      const validField = (field, required) => !required ||
        (field && field.ownerDocument === value.document &&
          field.isConnected && field.form === value.form);
      if (!validField(value.email, value.kind !== 'password')) return false;
      if (!validField(value.password, value.kind !== 'email')) return false;
      return true;
    });
  } catch {
    return false;
  }
}

async function fillSecret(form, field, value) {
  const element = form[field];
  if (!element) return false;
  if (!(await bindingStillValid(form))) return false;
  try {
    await element.fill(value, { timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

async function clickTrustedSubmit(form) {
  let ready = false;
  try {
    ready = await form.binding.evaluate(value => {
      if (!value || !value.ok || value.document !== window.document) return false;
      if (window.top !== window || window.self !== window.top) return false;
      if (!value.form || value.form.ownerDocument !== value.document || !value.form.isConnected) return false;
      if (!value.submit || value.submit.ownerDocument !== value.document ||
          !value.submit.isConnected || value.submit.form !== value.form) return false;
      if (value.managed) {
        if (!value.document.__deezerifyManagedForms) {
          value.document.__deezerifyManagedForms = new WeakSet();
          const guard = event => {
            if (event.target && value.document.__deezerifyManagedForms.has(event.target)) {
              event.preventDefault();
            }
          };
          value.document.addEventListener('submit', guard, true);
        }
        value.document.__deezerifyManagedForms.add(value.form);
      }
      return true;
    });
  } catch {
    ready = false;
  }
  if (!ready) return false;
  try {
    await form.submit.click({ timeout: 10000 });
  } catch {
  }
  return true;
}

export async function waitForLoginOutcome(page, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (typeof page.isClosed === 'function' && page.isClosed()) {
      return { ok: false, reason: 'failed_login' };
    }
    if (await hasAuthenticatedEvidence(page)) return { ok: true };
    const barrier = await detectBarrier(page);
    if (barrier) return { ok: false, reason: barrier };
    await delay(250);
  }
  if (typeof page.isClosed === 'function' && page.isClosed()) {
    return { ok: false, reason: 'failed_login' };
  }
  if (await hasAuthenticatedEvidence(page)) return { ok: true };
  const barrier = await detectBarrier(page);
  if (barrier) return { ok: false, reason: barrier };
  let currentUrl = '';
  try {
    currentUrl = page.url();
  } catch {
    currentUrl = '';
  }
  if (isOfficialLoginUrl(currentUrl)) return { ok: false, reason: 'failed_login' };
  if (!isOfficialHostUrl(currentUrl)) return { ok: false, reason: 'origin' };
  return { ok: false, reason: 'no_evidence' };
}

export async function signInWithCredentials(page, credentials, options = {}) {
  const navigationTimeoutMs = options.navigationTimeoutMs ?? 45000;
  const formTimeoutMs = options.formTimeoutMs ?? 15000;
  const outcomeTimeoutMs = options.outcomeTimeoutMs ?? 30000;
  if (typeof credentials?.email !== 'string' || credentials.email.length === 0 ||
      typeof credentials?.password !== 'string' || credentials.password.length === 0) {
    return { ok: false, reason: 'failed_login' };
  }

  if (typeof page.route === 'function') {
    const email = credentials.email;
    const password = credentials.password;
    const needles = new Set([
      email,
      encodeURIComponent(email),
      password,
      encodeURIComponent(password),
      encodeURIComponent(password).replace(/%20/g, '+')
    ]);
    const containsSecret = url => {
      for (const needle of needles) {
        if (needle.length > 0 && url.includes(needle)) return true;
      }
      return false;
    };
    try {
      await page.route('**/*', route => {
        let requestUrl = '';
        try {
          requestUrl = route.request().url();
        } catch {
          return route.abort('blockedbyclient');
        }
        if (containsSecret(requestUrl)) return route.abort('blockedbyclient');
        return route.fallback();
      });
    } catch {
    }
  }

  let response;
  try {
    response = await page.goto(OFFICIAL_LOGIN_URL, {
      waitUntil: 'domcontentloaded',
      timeout: navigationTimeoutMs
    });
  } catch {
    return { ok: false, reason: 'login_unreachable' };
  }
  if (!response || !response.ok()) {
    const barrier = await detectBarrier(page);
    return { ok: false, reason: barrier || 'login_unreachable' };
  }

  const initial = await waitForTrustedForm(page, 'email', formTimeoutMs);
  if (!initial.ok) return { ok: false, reason: initial.reason };
  if (!(await fillSecret(initial.form, 'email', credentials.email))) {
    return { ok: false, reason: 'form_untrusted' };
  }

  if (initial.form.kind === 'email_password') {
    const passwordStep = await prepareLoginStep(page, 'password');
    if (!passwordStep.ok) return { ok: false, reason: passwordStep.reason };
    if (!(await fillSecret(passwordStep.form, 'password', credentials.password))) {
      return { ok: false, reason: 'form_untrusted' };
    }
    const submitStep = await prepareLoginStep(page, 'password');
    if (!submitStep.ok) return { ok: false, reason: submitStep.reason };
    if (!(await clickTrustedSubmit(submitStep.form))) {
      return { ok: false, reason: 'form_untrusted' };
    }
    return waitForLoginOutcome(page, outcomeTimeoutMs);
  }

  const continueStep = await prepareLoginStep(page, 'email');
  if (!continueStep.ok) return { ok: false, reason: continueStep.reason };
  if (!(await clickTrustedSubmit(continueStep.form))) {
    return { ok: false, reason: 'form_untrusted' };
  }

  const passwordForm = await waitForPasswordForm(page, formTimeoutMs);
  if (!passwordForm.ok) return { ok: false, reason: passwordForm.reason };
  if (!(await fillSecret(passwordForm.form, 'password', credentials.password))) {
    return { ok: false, reason: 'form_untrusted' };
  }

  const submitStep = await prepareLoginStep(page, 'password');
  if (!submitStep.ok) return { ok: false, reason: submitStep.reason };
  if (!(await clickTrustedSubmit(submitStep.form))) {
    return { ok: false, reason: 'form_untrusted' };
  }
  return waitForLoginOutcome(page, outcomeTimeoutMs);
}
