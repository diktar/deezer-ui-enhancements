import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import {
  ACCOUNT_ORIGIN,
  ARTIST_URL,
  CHECKS,
  EXIT,
  OFFICIAL_LOGIN_URL,
  OFFICIAL_ORIGIN,
  REQUIRED_CHECKS,
  buildBrowserEnvironment,
  computeExitCode,
  formatSafeLines,
  isOfficialDeezerUrl,
  isOfficialHostUrl,
  isOfficialLoginUrl,
  isTrustedArtistUrl,
  makeResult,
  readCredentials
} from './signed-in-core.mjs';
import { checkMenu, checkSidebar, checkTheme } from './signed-in-scenarios.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const runnerPath = resolve(root, 'tests/signed-in.mjs');

const SYNTHETIC_EMAIL = 'qa-synthetic-user@example.invalid';
const SYNTHETIC_PASSWORD = 'qa-synthetic-password-do-not-use';

describe('missing secrets and environment sanitization', () => {
  it('rejects missing or empty credentials without returning values', () => {
    assert.deepEqual(readCredentials({}), {
      ok: false,
      missingKeys: ['DEEZER_TEST_EMAIL', 'DEEZER_TEST_PASSWORD']
    });
    assert.deepEqual(
      readCredentials({ DEEZER_TEST_EMAIL: SYNTHETIC_EMAIL, DEEZER_TEST_PASSWORD: '' }),
      { ok: false, missingKeys: ['DEEZER_TEST_PASSWORD'] }
    );
    assert.deepEqual(
      readCredentials({ DEEZER_TEST_EMAIL: '', DEEZER_TEST_PASSWORD: SYNTHETIC_PASSWORD }),
      { ok: false, missingKeys: ['DEEZER_TEST_EMAIL'] }
    );
  });

  it('strips credentials from browser subprocess environment', () => {
    const sanitized = buildBrowserEnvironment({
      PATH: '/usr/bin',
      DEEZER_TEST_EMAIL: SYNTHETIC_EMAIL,
      DEEZER_TEST_PASSWORD: SYNTHETIC_PASSWORD
    });
    assert.equal(sanitized.PATH, '/usr/bin');
    assert.equal('DEEZER_TEST_EMAIL' in sanitized, false);
    assert.equal('DEEZER_TEST_PASSWORD' in sanitized, false);
  });

  it('exits 2 with sanitized missing_secrets lines when run without secrets', async () => {
    let stdout = '';
    let stderr = '';
    let exitCode = 0;
    try {
      const result = await execFileAsync(process.execPath, [runnerPath], {
        env: { PATH: process.env.PATH || '' }
      });
      stdout = result.stdout;
      stderr = result.stderr;
    } catch (error) {
      exitCode = error.code;
      stdout = error.stdout || '';
      stderr = error.stderr || '';
    }
    assert.equal(exitCode, EXIT.incomplete);
    assert.equal(stderr, '');
    assert.deepEqual(stdout.trim().split('\n'), [
      'auth not_run missing_secrets',
      'sidebar not_run missing_secrets',
      'theme not_run missing_secrets',
      'album not_run missing_secrets',
      'menu not_run missing_secrets'
    ]);
  });
});

describe('origin, host, login, and artist URL guards', () => {
  it('accepts official Deezer and account login URLs including localized redirects', () => {
    assert.equal(isOfficialDeezerUrl(OFFICIAL_ORIGIN), true);
    assert.equal(isOfficialDeezerUrl(ARTIST_URL), true);
    assert.equal(isOfficialDeezerUrl(ACCOUNT_ORIGIN), false);

    assert.equal(isOfficialHostUrl(OFFICIAL_ORIGIN), true);
    assert.equal(isOfficialHostUrl(ACCOUNT_ORIGIN), true);
    assert.equal(isOfficialHostUrl('https://account.deezer.com/de/login/'), true);

    assert.equal(isOfficialLoginUrl(OFFICIAL_LOGIN_URL), true);
    assert.equal(isOfficialLoginUrl('https://www.deezer.com/en/login'), true);
    assert.equal(isOfficialLoginUrl('https://www.deezer.com/pt-br/login/'), true);
    assert.equal(isOfficialLoginUrl('https://account.deezer.com/login'), true);
    assert.equal(isOfficialLoginUrl('https://account.deezer.com/de/login/'), true);
    assert.equal(isOfficialLoginUrl('https://account.deezer.com/en-gb/login'), true);

    assert.equal(isTrustedArtistUrl(ARTIST_URL), true);
    assert.equal(isTrustedArtistUrl(`${ARTIST_URL}/`), true);
  });

  it('rejects insecure, lookalike, query, fragment, port, userinfo, and unexpected paths', () => {
    const rejectedLogin = [
      'http://www.deezer.com/login',
      'http://account.deezer.com/de/login/',
      'https://deezer.com/login',
      'https://www.deezer.com:8443/login',
      'https://account.deezer.com:8443/de/login/',
      'https://user:pass@www.deezer.com/login',
      'https://user:pass@account.deezer.com/de/login/',
      'https://www.deezer.com.evil.example/login',
      'https://account.deezer.com.evil.example/de/login/',
      'https://www.deezer.com/login?next=https://evil.example',
      'https://account.deezer.com/de/login/?next=https://evil.example',
      'https://www.deezer.com/login#fragment',
      'https://account.deezer.com/de/settings',
      'https://account.deezer.com/en/',
      'not-a-url'
    ];
    for (const candidate of rejectedLogin) {
      assert.equal(isOfficialLoginUrl(candidate), false, candidate);
    }

    const rejectedArtist = [
      'https://account.deezer.com/en/artist/27',
      'https://www.deezer.com/en/artist/28',
      'https://www.deezer.com/en/artist/27?tab=albums',
      'https://www.deezer.com/en/artist/27#top',
      'http://www.deezer.com/en/artist/27'
    ];
    for (const candidate of rejectedArtist) {
      assert.equal(isTrustedArtistUrl(candidate), false, candidate);
    }
  });
});

describe('exit codes, redaction allowlist, exception paths, and workflow separation', () => {
  it('redacts thrown errors containing secret-like strings in scenario exception paths', async () => {
    const secretError = new Error(`leak ${SYNTHETIC_EMAIL} ${SYNTHETIC_PASSWORD}`);
    const dummyPage = {
      url: () => 'https://www.deezer.com/en/',
      evaluate: async () => { throw secretError; }
    };

    const sidebarRes = await checkSidebar({
      page: dummyPage,
      setHome: async () => { throw secretError; },
      reloadPage: async () => {},
      timeoutMs: 50
    });
    const themeRes = await checkTheme({
      page: dummyPage,
      setDark: async () => { throw secretError; },
      reloadPage: async () => {},
      timeoutMs: 50
    });
    const menuRes = await checkMenu({
      page: dummyPage,
      assertAuth: async () => { throw secretError; },
      timeoutMs: 50
    });

    assert.deepEqual(sidebarRes, { check: 'sidebar', status: 'failed', reason: 'unexpected' });
    assert.deepEqual(themeRes, { check: 'theme', status: 'failed', reason: 'unexpected' });
    assert.deepEqual(menuRes, { check: 'menu', status: 'failed', reason: 'unexpected' });
    const serialized = formatSafeLines([sidebarRes, themeRes, menuRes]).join('\n');
    assert.equal(serialized.includes(SYNTHETIC_EMAIL), false);
    assert.equal(serialized.includes(SYNTHETIC_PASSWORD), false);
  });

  it('computes exit codes accurately across passed, failed, and incomplete states', () => {
    assert.equal(computeExitCode([]), EXIT.incomplete);
    assert.equal(
      computeExitCode(REQUIRED_CHECKS.map(check => makeResult(check, 'passed'))),
      EXIT.passed
    );
    assert.equal(
      computeExitCode([
        makeResult('auth', 'passed'),
        makeResult('sidebar', 'passed'),
        makeResult('theme', 'passed'),
        makeResult('album', 'unavailable', 'legacy_missing'),
        makeResult('menu', 'not_run', 'album_unavailable')
      ]),
      EXIT.incomplete
    );
    assert.equal(
      computeExitCode([
        makeResult('auth', 'passed'),
        makeResult('sidebar', 'passed'),
        makeResult('theme', 'passed'),
        makeResult('album', 'missing', 'album_missing'),
        makeResult('menu', 'not_run', 'album_missing')
      ]),
      EXIT.incomplete
    );
    assert.equal(
      computeExitCode([
        makeResult('auth', 'failed', 'auth_lost'),
        makeResult('sidebar', 'not_run', 'auth_lost')
      ]),
      EXIT.failed
    );
    assert.equal(
      computeExitCode([makeResult('auth', 'passed')]),
      EXIT.incomplete
    );
  });

  it('rejects arbitrary strings, credentials, and unknown reasons in formatSafeLines', () => {
    assert.throws(() => formatSafeLines([{ check: 'auth', status: 'failed', reason: SYNTHETIC_EMAIL }]));
    assert.throws(() => formatSafeLines([{ check: 'auth', status: 'failed', reason: SYNTHETIC_PASSWORD }]));
    assert.throws(() => formatSafeLines([{ check: 'invalid_check', status: 'passed' }]));
    assert.throws(() => formatSafeLines([{ check: 'auth', status: 'invalid_status' }]));
    assert.deepEqual(
      formatSafeLines(CHECKS.map(check => makeResult(check, 'not_run', 'unexpected'))),
      CHECKS.map(check => `${check} not_run unexpected`)
    );
  });

  it('keeps signed-in workflow isolated from PRs, forks, and checks.yml', async () => {
    const signedIn = await readFile(resolve(root, '.github/workflows/signed-in.yml'), 'utf8');
    const checks = await readFile(resolve(root, '.github/workflows/checks.yml'), 'utf8');

    assert.match(signedIn, /environment:\s*deezer-tests/);
    assert.match(signedIn, /github\.event\.repository\.fork == false/);
    assert.match(signedIn, /github\.ref == 'refs\/heads\/master'/);
    assert.match(signedIn, /ulimit -c 0/);
    assert.match(signedIn, /2>\/dev\/null/);
    assert.equal(/pull_request/.test(signedIn), false);
    assert.equal(/DEEZER_TEST_EMAIL|DEEZER_TEST_PASSWORD|deezer-tests/.test(checks), false);
  });
});
