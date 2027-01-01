export const OFFICIAL_ORIGIN = 'https://www.deezer.com';
export const ACCOUNT_ORIGIN = 'https://account.deezer.com';
export const OFFICIAL_LOGIN_URL = 'https://www.deezer.com/login';
export const ARTIST_URL = 'https://www.deezer.com/en/artist/27';
export const DARK_BACKGROUND = 'rgb(52, 52, 66)';

export const LOGIN_HOSTS = Object.freeze(['www.deezer.com', 'account.deezer.com']);
const LOGIN_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?login\/?$/;
const ARTIST_PATH = /^\/en\/artist\/27\/?$/;

export const CREDENTIAL_KEYS = Object.freeze(['DEEZER_TEST_EMAIL', 'DEEZER_TEST_PASSWORD']);
export const SETTING_KEYS = Object.freeze([
  'store.settings.sidebar_chk_home',
  'store.settings.appearance_theme_dark'
]);

export const CHECKS = Object.freeze(['setup', 'auth', 'sidebar', 'theme', 'album', 'menu']);
export const REQUIRED_CHECKS = Object.freeze(['auth', 'sidebar', 'theme', 'album', 'menu']);
export const STATUSES = Object.freeze(['passed', 'failed', 'blocked', 'unavailable', 'missing', 'not_run']);
export const REASONS = Object.freeze([
  'missing_secrets',
  'setup_failed',
  'browser_unavailable',
  'extension_unavailable',
  'login_unreachable',
  'origin',
  'top_frame',
  'form_untrusted',
  'mfa',
  'captcha',
  'region',
  'payment',
  'failed_login',
  'no_evidence',
  'auth_not_run',
  'auth_blocked',
  'auth_lost',
  'sidebar_missing',
  'sidebar_hide',
  'sidebar_restore',
  'theme_on',
  'theme_off',
  'page_unavailable',
  'legacy_missing',
  'artist_unavailable',
  'plus_count',
  'plus_missing',
  'album_missing',
  'album_unavailable',
  'menu_open',
  'menu_dismiss',
  'unexpected'
]);

export const EXIT = Object.freeze({ passed: 0, failed: 1, incomplete: 2 });

export class AuthLostError extends Error {
  constructor() {
    super('auth_lost');
    this.name = 'AuthLostError';
    this.code = 'auth_lost';
  }
}

export function makeResult(check, status, reason) {
  if (!CHECKS.includes(check)) throw new TypeError('Invalid check');
  if (!STATUSES.includes(status)) throw new TypeError('Invalid status');
  if (reason !== undefined && !REASONS.includes(reason)) throw new TypeError('Invalid reason');
  return reason === undefined ? { check, status } : { check, status, reason };
}

export function formatSafeLines(results) {
  return results.map(result => {
    if (!CHECKS.includes(result?.check) || !STATUSES.includes(result?.status)) {
      throw new TypeError('Invalid result');
    }
    if (result.reason !== undefined && !REASONS.includes(result.reason)) {
      throw new TypeError('Invalid reason');
    }
    return [result.check, result.status, result.reason].filter(Boolean).join(' ');
  });
}

export function computeExitCode(results) {
  if (!Array.isArray(results) || results.length === 0) return EXIT.incomplete;
  if (results.some(result => result.status === 'failed')) return EXIT.failed;
  if (results.some(result => result.status !== 'passed')) return EXIT.incomplete;
  return REQUIRED_CHECKS.every(check =>
    results.some(result => result.check === check && result.status === 'passed')
  ) ? EXIT.passed : EXIT.incomplete;
}

export function readCredentials(env = process.env) {
  const email = typeof env?.DEEZER_TEST_EMAIL === 'string' ? env.DEEZER_TEST_EMAIL : '';
  const password = typeof env?.DEEZER_TEST_PASSWORD === 'string' ? env.DEEZER_TEST_PASSWORD : '';
  const missingKeys = [];
  if (email.length === 0) missingKeys.push('DEEZER_TEST_EMAIL');
  if (password.length === 0) missingKeys.push('DEEZER_TEST_PASSWORD');
  if (missingKeys.length) return { ok: false, missingKeys };
  return { ok: true, email, password };
}

export function buildBrowserEnvironment(env = process.env) {
  const copy = { ...env };
  for (const key of CREDENTIAL_KEYS) delete copy[key];
  return copy;
}

function parseUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function isOfficialDeezerUrl(value) {
  const url = parseUrl(value);
  return Boolean(url) &&
    url.protocol === 'https:' &&
    url.hostname === 'www.deezer.com' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.origin === OFFICIAL_ORIGIN;
}

export function isOfficialHostUrl(value) {
  const url = parseUrl(value);
  return Boolean(url) &&
    url.protocol === 'https:' &&
    LOGIN_HOSTS.includes(url.hostname) &&
    url.port === '' &&
    url.username === '' &&
    url.password === '';
}

export function isOfficialLoginUrl(value) {
  const url = parseUrl(value);
  return isOfficialHostUrl(value) &&
    LOGIN_PATH.test(url.pathname) &&
    url.search === '' &&
    url.hash === '';
}

export function isTrustedArtistUrl(value) {
  const url = parseUrl(value);
  return isOfficialDeezerUrl(value) &&
    ARTIST_PATH.test(url.pathname) &&
    url.search === '' &&
    url.hash === '';
}
