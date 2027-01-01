import { setTimeout as delay } from 'node:timers/promises';
import {
  isOfficialDeezerUrl,
  isOfficialHostUrl,
  isOfficialLoginUrl,
  isTrustedArtistUrl,
  OFFICIAL_ORIGIN
} from './signed-in-core.mjs';

async function readFrameLocation(page) {
  try {
    return await page.evaluate(() => ({
      top: window.top === window && window.self === window.top,
      href: location.href
    }));
  } catch {
    return null;
  }
}

function readPageUrl(page) {
  try {
    return page.url();
  } catch {
    return '';
  }
}

export async function inspectLoginContext(page) {
  const currentUrl = readPageUrl(page);
  const frame = await readFrameLocation(page);
  const topFrame = Boolean(frame?.top);
  const sameLocation = Boolean(frame) && frame.href === currentUrl;
  const officialOrigin = topFrame && sameLocation &&
    isOfficialLoginUrl(currentUrl) && isOfficialLoginUrl(frame.href);
  return {
    topFrame,
    officialOrigin,
    officialLogin: officialOrigin
  };
}

export async function inspectTrustedLoginForm(page) {
  const context = await inspectLoginContext(page);
  if (!context.topFrame) return { trusted: false, reason: 'top_frame' };
  if (!context.officialOrigin || !context.officialLogin) return { trusted: false, reason: 'origin' };

  let binding;
  try {
    binding = await page.evaluateHandle(() => {
      const allowedHosts = ['www.deezer.com', 'account.deezer.com'];
      const loginPath = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?login\/?$/;
      const parse = value => {
        try {
          return new URL(value);
        } catch {
          return null;
        }
      };
      const allowedLogin = url => Boolean(url) &&
        url.protocol === 'https:' &&
        url.port === '' &&
        url.username === '' &&
        url.password === '' &&
        allowedHosts.includes(url.hostname) &&
        loginPath.test(url.pathname) &&
        url.search === '' &&
        url.hash === '';
      if (window.top !== window || window.self !== window.top) {
        return { ok: false, reason: 'top_frame' };
      }
      const current = parse(location.href);
      if (!allowedLogin(current)) return { ok: false, reason: 'origin' };
      const base = parse(document.baseURI);
      if (!allowedLogin(base)) return { ok: false, reason: 'form_untrusted' };
      const visible = node => {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const forms = [...document.querySelectorAll('form')];
      const candidates = [];
      for (const form of forms) {
        if (!visible(form)) continue;
        const actionAttr = form.getAttribute('action');
        const methodAttr = (form.getAttribute('method') || '').trim().toLowerCase();
        const targetAttr = (form.getAttribute('target') || '').trim().toLowerCase();
        const submitControls = [...form.querySelectorAll('button, input[type="submit"]')].filter(control => {
          if (control.form !== form) return false;
          if (control.tagName.toLowerCase() === 'button') {
            return (control.getAttribute('type') || 'submit').trim().toLowerCase() === 'submit';
          }
          return (control.getAttribute('type') || '').trim().toLowerCase() === 'submit';
        }).filter(control => visible(control) && !control.disabled);
        if (submitControls.length !== 1) continue;
        const submit = submitControls[0];
        const formTarget = (submit.getAttribute('formtarget') || '').trim().toLowerCase() ||
          targetAttr || '';
        if (formTarget !== '' && formTarget !== '_self') continue;
        const submitFormAction = submit.getAttribute('formaction');
        const submitFormMethod = (submit.getAttribute('formmethod') || '').trim().toLowerCase();
        const rawAction = submitFormAction !== null
          ? submitFormAction
          : (actionAttr !== null ? actionAttr : '');
        const actionUrl = parse(new URL(rawAction, document.baseURI).href);
        if (!actionUrl) continue;
        if (actionUrl.protocol !== 'https:' || actionUrl.port !== '' ||
            actionUrl.username !== '' || actionUrl.password !== '') continue;
        if (!allowedHosts.includes(actionUrl.hostname)) continue;
        if (actionUrl.search !== '') continue;
        const destination = parse(actionUrl.href);
        if (!destination) continue;
        destination.hash = '';
        const method = submitFormMethod || methodAttr || null;
        let managed = false;
        if (method === 'post') {
          if (!allowedLogin(destination)) continue;
        } else if (method === null) {
          managed = true;
          if (destination.origin !== current.origin ||
              destination.pathname !== current.pathname) continue;
        } else {
          continue;
        }
        const allInputs = [...form.querySelectorAll('input')].filter(input => input.form === form);
        const emailFields = [];
        const passwordFields = [];
        for (const input of allInputs) {
          const type = (input.getAttribute('type') || 'text').trim().toLowerCase();
          const name = (input.getAttribute('name') || '').trim().toLowerCase();
          const id = (input.getAttribute('id') || '').trim().toLowerCase();
          const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
          if (type === 'password') {
            passwordFields.push(input);
          } else if (type === 'email' || (type === 'text' && (
            name === 'email' || name === 'mail' ||
            id === 'login_mail' || id.includes('email') ||
            autocomplete.includes('email') || autocomplete.includes('username')
          ))) {
            emailFields.push(input);
          }
        }
        const visibleEmail = emailFields.filter(visible);
        const visiblePassword = passwordFields.filter(visible);
        if (visibleEmail.length > 1 || visiblePassword.length > 1) continue;
        const email = visibleEmail[0] || null;
        const password = visiblePassword[0] || null;
        if (!email && !password) continue;
        if (email && (email.disabled || email.readOnly)) continue;
        if (password && (password.disabled || password.readOnly)) continue;
        const kind = email && password ? 'email_password' : email ? 'email' : 'password';
        candidates.push({ form, email, password, submit, kind, managed });
      }
      if (candidates.length !== 1) return { ok: false, reason: 'form_untrusted' };
      const candidate = candidates[0];
      return {
        ok: true,
        kind: candidate.kind,
        managed: candidate.managed,
        document,
        form: candidate.form,
        email: candidate.email,
        password: candidate.password,
        submit: candidate.submit
      };
    });
  } catch {
    return { trusted: false, reason: 'form_untrusted' };
  }

  let info;
  try {
    info = await binding.evaluate(value => value?.ok
      ? { ok: true, kind: value.kind, managed: value.managed }
      : { ok: false, reason: value?.reason || 'form_untrusted' });
  } catch {
    return { trusted: false, reason: 'form_untrusted' };
  }
  if (!info?.ok) return { trusted: false, reason: info?.reason || 'form_untrusted' };

  try {
    const documentHandle = await binding.getProperty('document');
    const formHandle = (await binding.getProperty('form')).asElement();
    const emailHandle = info.kind === 'password'
      ? null
      : (await binding.getProperty('email')).asElement();
    const passwordHandle = info.kind === 'email'
      ? null
      : (await binding.getProperty('password')).asElement();
    const submitHandle = (await binding.getProperty('submit')).asElement();
    if (!formHandle || !submitHandle ||
        (info.kind !== 'password' && !emailHandle) ||
        (info.kind !== 'email' && !passwordHandle)) {
      return { trusted: false, reason: 'form_untrusted' };
    }
    return {
      trusted: true,
      kind: info.kind,
      managed: info.managed,
      binding,
      document: documentHandle,
      form: formHandle,
      email: emailHandle,
      password: passwordHandle,
      submit: submitHandle
    };
  } catch {
    return { trusted: false, reason: 'form_untrusted' };
  }
}

export async function detectBarrier(page) {
  const currentUrl = readPageUrl(page);
  if (!isOfficialHostUrl(currentUrl)) return null;
  const frame = await readFrameLocation(page);
  if (!frame?.top || frame.href !== currentUrl || !isOfficialHostUrl(frame.href)) return null;
  try {
    return await page.evaluate(() => {
      const visible = node => {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const bodyText = (document.body?.innerText || '').toLowerCase();
      const path = location.pathname.toLowerCase();
      const attrs = el => [
        el.getAttribute('class'),
        el.getAttribute('id'),
        el.getAttribute('name'),
        el.getAttribute('data-testid')
      ].filter(Boolean).join(' ').toLowerCase();

      if (/(?:^|\/)(?:captcha)(?:\/|$)/.test(path)) return 'captcha';
      const frames = [...document.querySelectorAll('iframe')].filter(visible);
      if (frames.some(frame =>
        /(?:recaptcha|hcaptcha|turnstile|funcaptcha|arkoselabs|captcha)/i.test(frame.getAttribute('src') || '')
      )) return 'captcha';
      const captchaNodes = [...document.querySelectorAll('[class], [id], [name], [data-testid], [data-sitekey]')];
      if (captchaNodes.some(node => visible(node) && (
        /(?:^|[\s_-])(?:captcha|recaptcha|hcaptcha|turnstile|cf-turnstile|arkose)(?:$|[\s_-])/i.test(attrs(node)) ||
        node.hasAttribute('data-sitekey')
      ))) return 'captcha';
      if (/verify you are human|i am not a robot|complete the captcha|solve the captcha|unusual traffic|bot detection|access denied/i.test(bodyText)) return 'captcha';

      const mfaInputs = [...document.querySelectorAll('input')].filter(visible).some(input => {
        const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
        const name = (input.getAttribute('name') || '').toLowerCase();
        const id = (input.getAttribute('id') || '').toLowerCase();
        const testid = (input.getAttribute('data-testid') || '').toLowerCase();
        return autocomplete === 'one-time-code' ||
          /(?:^|[-_])(?:otp|mfa|totp|2fa)(?:$|[-_])/.test(name) ||
          /(?:otp|mfa|totp|2fa|verification|two-factor|two-step)/.test(id) ||
          /(?:otp|mfa|totp|2fa|verification)/.test(testid);
      });
      if (mfaInputs) return 'mfa';
      if (/(?:^|\/)(?:mfa|2fa|verify|verification|two-factor|two-step|security)(?:\/|$)/.test(path)) return 'mfa';
      if (/two-factor|two-step verification|verification code|authenticator app|confirm your identity|enter the security code|enter the code sent|verify your identity/i.test(bodyText)) return 'mfa';

      if (/(?:^|\/)(?:payment|checkout|billing|subscribe|subscription|offers)(?:\/|$)/.test(path)) return 'payment';
      const paymentInputs = [...document.querySelectorAll('input')].filter(visible).some(input => {
        const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
        const name = (input.getAttribute('name') || '').toLowerCase();
        return autocomplete === 'cc-number' || autocomplete === 'cc-csc' || autocomplete === 'cc-exp' ||
          /(?:^|[-_])(?:cardnumber|card_number|ccnum|cvc|cvv)(?:$|[-_])/.test(name);
      });
      if (paymentInputs) return 'payment';
      if (frames.some(frame =>
        /(?:stripe|paypal|adyen|braintree|checkout\.com)/i.test(frame.getAttribute('src') || '')
      )) return 'payment';
      if (/(?:add|enter|provide|update) (?:a |your )?(?:payment method|payment details|credit card|card details)|(?<!no )(?<!without )(?:payment (?:method )?(?:is )?required|credit card (?:is )?required|billing address|subscribe to continue|to continue,? (?:please )?subscribe|payment failed|trial (?:has )?ended|upgrade to continue)/i.test(bodyText)) return 'payment';

      if (/(?:^|\/)(?:country|countries|region|geo|not-available|unavailable)(?:\/|$)/.test(path)) return 'region';
      if (/not available in your country|not available in your region|unavailable in your country|unavailable in your region|deezer is not available in|deezer is currently unavailable in|service is not available in|not available in your/i.test(bodyText)) return 'region';

      const errorNodes = [...document.querySelectorAll(
        '[role="alert"], [aria-live="assertive"], [class], [id], [data-testid]'
      )].filter(visible);
      const failedLogin = errorNodes.some(node => {
        const descriptor = `${attrs(node)} ${node.getAttribute('role') || ''} ${node.getAttribute('aria-live') || ''}`.toLowerCase();
        if (!/error|alert|invalid|incorrect|wrong|message|notification/.test(descriptor)) return false;
        return /incorrect|invalid|wrong|not recognized|doesn't match|failed to log in|too many attempts|account (?:is )?(?:locked|disabled)|try again/i.test(node.innerText || '');
      });
      if (failedLogin) return 'failed_login';
      if (/your details are incorrect|email or password (?:is|are) incorrect|incorrect (?:email|password|credentials)|wrong (?:email|password|credentials)|invalid (?:email|password|credentials)/i.test(bodyText)) return 'failed_login';
      return null;
    });
  } catch {
    return null;
  }
}

export async function hasAuthenticatedEvidence(page) {
  const currentUrl = readPageUrl(page);
  if (!isOfficialDeezerUrl(currentUrl)) return false;
  const frame = await readFrameLocation(page);
  if (!frame?.top || frame.href !== currentUrl || !isOfficialDeezerUrl(frame.href)) return false;
  if (await detectBarrier(page)) return false;
  try {
    return await page.evaluate(() => {
      const visible = node => {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      if (window.top !== window || window.self !== window.top) return false;
      if (location.protocol !== 'https:' || location.hostname !== 'www.deezer.com' ||
          location.port !== '' || location.origin !== 'https://www.deezer.com') return false;
      const locale = '(?:[a-z]{2}(?:-[a-z]{2})?\\/)?';
      const loginPath = new RegExp(`^/${locale}(?:login|signup)/?$`);
      const logoutPath = new RegExp(`^/${locale}(?:logout|signout)/?$`);
      const profilePath = new RegExp(`^/${locale}profile/\\d+/?$`);
      if (loginPath.test(location.pathname)) return false;
      const sameOriginPath = (href, pattern) => {
        try {
          const url = new URL(href, document.baseURI);
          return url.protocol === 'https:' && url.hostname === 'www.deezer.com' &&
            url.port === '' && url.origin === 'https://www.deezer.com' &&
            url.search === '' && url.hash === '' && pattern.test(url.pathname);
        } catch {
          return false;
        }
      };
      const anchors = [...document.querySelectorAll('a[href]')];
      if (anchors.some(anchor => visible(anchor) &&
        sameOriginPath(anchor.getAttribute('href'), loginPath))) return false;
      if ([...document.querySelectorAll('input[type="password"]')].some(visible)) return false;

      const logoutAnchors = anchors.filter(anchor =>
        sameOriginPath(anchor.getAttribute('href'), logoutPath));
      const logoutControls = [...document.querySelectorAll(
        '[data-type="logout"], [data-testid="logout"], [data-testid="logout-button"], [data-testid="account-logout"]'
      )];
      const logoutLabels = [...document.querySelectorAll('button, a')].filter(node =>
        /^(?:log\s*out|logout|sign\s*out)$/i.test((node.innerText || '').trim()));
      if ([...logoutAnchors, ...logoutControls, ...logoutLabels].some(visible)) return true;

      const hasLogoutControl = logoutAnchors.length > 0 || logoutControls.length > 0 ||
        logoutLabels.length > 0;
      if (!hasLogoutControl) return false;
      const inAccountUi = node => {
        let current = node;
        while (current) {
          if (typeof current.getAttribute === 'function') {
            const testid = current.getAttribute('data-testid');
            if (testid === 'account-menu' || testid === 'user-menu' ||
                testid === 'account-dropdown') return true;
          }
          current = current.parentElement;
        }
        return false;
      };
      return anchors.some(anchor => {
        if (!visible(anchor)) return false;
        if (!sameOriginPath(anchor.getAttribute('href'), profilePath)) return false;
        return anchor.getAttribute('data-type') === 'profile' ||
          anchor.getAttribute('data-testid') === 'profile-link' ||
          anchor.getAttribute('data-testid') === 'account-profile-link' ||
          inAccountUi(anchor);
      });
    });
  } catch {
    return false;
  }
}

export async function waitForAuthenticatedEvidence(page, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await hasAuthenticatedEvidence(page)) return true;
    await delay(200);
  }
  return hasAuthenticatedEvidence(page);
}

export async function isTrustedArtistPage(page) {
  const currentUrl = readPageUrl(page);
  if (!isTrustedArtistUrl(currentUrl)) return false;
  const frame = await readFrameLocation(page);
  return Boolean(frame?.top) && frame.href === currentUrl &&
    isTrustedArtistUrl(frame.href);
}

export async function themeState(page) {
  const currentUrl = readPageUrl(page);
  if (!isOfficialDeezerUrl(currentUrl)) {
    return { official: false, enhanced: false, dark: false, background: '' };
  }
  try {
    return await page.evaluate(() => {
      if (window.top !== window || window.self !== window.top ||
          location.origin !== 'https://www.deezer.com' ||
          /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:login|signup)\/?$/.test(location.pathname)) {
        return { official: false, enhanced: false, dark: false, background: '' };
      }
      const root = document.documentElement;
      return {
        official: true,
        enhanced: root.classList.contains('deezer-enhancement'),
        dark: root.classList.contains('dark-theme'),
        background: document.body ? getComputedStyle(document.body).backgroundColor : ''
      };
    });
  } catch {
    return { official: false, enhanced: false, dark: false, background: '' };
  }
}

export { OFFICIAL_ORIGIN };
