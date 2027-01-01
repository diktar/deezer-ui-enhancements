# Testing Deezerify

## Automated checks

[Deezerify checks](.github/workflows/checks.yml) runs three independent jobs on pull requests and pushes to `master`. Each uses a standard GitHub-hosted Ubuntu runner with a ten-minute timeout, read-only repository access, no persisted checkout credentials and no account secrets. The jobs skip private repositories to avoid billable minutes.

Run the same checks from the repository root with Node.js 22 or newer. The first install downloads dependencies. On Linux, add `--with-deps` to the Chromium installation command if system libraries are missing. That step may require administrator access.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run lint
npm run validate:manifest
./node_modules/.bin/playwright install --no-shell chromium
npm run test:browser
node --test tests/signed-in*.test.mjs
```

- ESLint checks extension scripts, tests and tooling for JavaScript errors such as undefined names and duplicate keys.
- The manifest validator checks the MV3 structure, direct file references, storage-only permissions and Deezer match patterns. It accepts a limited set of fields specific to this extension. Review the validator when adding a manifest feature.
- Playwright loads the unpacked extension in a fresh headless Chromium profile. It checks installation defaults, all eight options, tabs and search, saved settings after reload, sidebar visibility and theme changes. It intercepts the Deezer URL and serves [local HTML](tests/fixtures/deezer.html), with other HTTP requests blocked. Passing this fixture cannot establish compatibility with the current site, album controls or signed-in features.

The browser job also runs the signed-in test suite with synthetic data. These offline tests check the runner's safeguards and status reporting. Only the separate live workflow can verify a real account session.

### Reproduce a failure

From the repository root on Linux or macOS, run this in a shell with Node installed. It copies the committed extension and validator into a temporary directory, removes the worker there and runs the same manifest check. Expect exit code 1 and a message naming `background.service_worker` and `src/bg/background.js`. The original checkout stays intact.

```sh
(
  set -e
  copy=$(mktemp -d)
  trap 'rm -rf "$copy"' EXIT
  git archive HEAD manifest.json icons _locales src scripts package.json | tar -xf - -C "$copy"
  cd "$copy"
  rm src/bg/background.js
  npm run validate:manifest
)
```

Run `npm run validate:manifest` in the original checkout to confirm it passes again.

## Manual live browser testing

The remaining sections describe the separate live suite. Run it explicitly when you need to check the real site. Its results are independent of the automated jobs.

### Recorded live results

Deezerify 2.2.5 (MV2) at upstream commit `3b55a7a` is the comparison version. See [the recorded anonymous run](docs/baseline-2026-12-30.json). An unavailable scenario gives no evidence that the underlying feature works. No authenticated tests have run.

| Anonymous test | Original 2.2.5 / Chromium 130 | [MV3 3.0.0 / Chrome for Testing 161](docs/mv3-2026-12-30.json) |
| --- | --- | --- |
| Load, eight checkboxes, defaults, persistence, tabs/search | 5 passed | 5 passed |
| Live artist catalog, theme on and off | 3 passed | 3 passed |
| Home hide/restore and album buttons | 2 unavailable | 2 unavailable |

Both runs and a [clean-checkout repeat with the final runner](docs/baseline-repeat-2026-12-30.json) ended with exit 2. Deezer displayed the artist and album links but did not expose the expected Home selector, thumbnail grid or webpackJsonp function. No playlist menu or account change was verified. The theme checks measure the document classes and body background, not every visible panel. No regression was observed in the eight comparable checks. Early timing-sensitive attempts produced inconsistent theme assertions. The recorded checks sample the rendered catalog directly. The first MV3 attempt missed fresh defaults. The worker now waits for storage initialization during installation, and a fresh run passed.

The reports were recorded on 2026-12-30 in isolated headless Linux ARM64 sessions. This host lacks procfs and desktop libraries. Workspace-local Debian libraries, a local helper supplying Chromium's own executable path, and single-process mode were needed here. They are outside the patch. Normal desktop runs use a standard browser install. The MV3 report identifies the base commit and indicates a modified product working tree.

## What changed

MV3 uses a service worker, storage only, and the Navigation API in place of reading browsing history. Legacy album code runs in the page world and skips pages without the old Deezer module loader. Sidebar filtering runs in an isolated content script. Native DOM and Chrome storage APIs replace MooTools, Fancy Settings JavaScript and the old store wrapper. The unused jQuery copy was removed. Existing setting keys and the options page path remain unchanged.

## Requirements and setup

- Node.js 22 or newer and a desktop where Chromium can run.
- For the baseline only, a browser that can load the **original Manifest V2 extension** for the pre-migration baseline. Current Chrome versions no longer support MV2. A current-browser rejection is an existing compatibility issue, not a test pass. Do not modify the manifest just to make the baseline load.
- Use a disposable browser profile. A dedicated Deezer test account is needed only for signed-in checks. Use the [local signed-in runner](#local-signed-in-checks-for-qa-and-developers) or sign in manually. Keep credentials, cookies and browser profiles out of tasks, source control and reports. The separate [signed-in workflow](#signed-in-github-actions) uses environment secrets only. Do not sign the browser itself into Chrome sync. A regular Deezer account may be enough, but the account tier and regional availability have not been verified. No subscription or paid service is required or authorized by this setup.

For MV3 run this from the repository root with a clean environment. Use the Playwright browser because regular Chrome builds may reject command-line loading of unpacked extensions.

```sh
npm ci
npx playwright install --no-shell chromium
HEADLESS=1 npm run test:live
```

To repeat the original comparison, copy `tests/live.mjs`, `package.json`, `package-lock.json` and `.gitignore` into their corresponding paths in a separate clean checkout of `3b55a7a`. Run `npm ci` there and set `CHROME_EXECUTABLE` to an MV2-compatible Chromium executable.

For reference, the baseline attempt obtained Chromium 130 using the browser installer from Playwright 1.48.2. That old installer is not a project dependency. Any historical browser used for comparison must stay in a disposable environment. Do not use a personal browser profile.

For a fresh, anonymous baseline (the temporary profile is removed on exit):

```sh
CHROME_EXECUTABLE=/absolute/path/to/chromium npm run test:live
```

For manual login with a saved test profile, use a current MV3 browser in desktop mode. Sign in manually during the login command and press Enter in the terminal to let the runner close the browser.

```sh
unset HEADLESS CHROME_EXECUTABLE
export DEEZER_TEST_PROFILE="$PWD/.test-profile"
npm run test:login
npm run test:live
```

The login command asks you to press Enter after signing in. It does not collect credentials or assert login success. Keep the profile under the ignored `.test-profile` path, or outside this repository. Do not run two browsers against the same profile. Avoid interrupting a run while settings are changed; the runner restores extension sync storage in `finally` during normal completion and caught failures. A forced kill may require resetting the disposable extension profile.

On Linux, install the browser's system libraries through the machine's normal package management. `npx playwright install-deps chromium` describes/installs Playwright's supported dependencies and normally requires administrator access. `HEADLESS=1` opts into Chromium's extension-capable new headless mode; a desktop run is the primary workflow.

## Local signed-in checks for QA and developers

Run the same read-only scenarios as CI with `npm run test:signed-in`. This uses a fresh headless Chromium profile and ignores `DEEZER_TEST_PROFILE`. It works independently of GitHub Actions. GitHub does not let local users download Actions secret values.

1. Use a trusted checkout. Review the extension and runner before giving them a test account. Complete the [automated checks setup](#automated-checks) without credentials, including the full Playwright Chromium install and OS dependencies.
2. The owner shares the dedicated account through a team secret manager with authorized QA and developers. For managed runners, bind the two secret references as `DEEZER_TEST_EMAIL` and `DEEZER_TEST_PASSWORD` for the test process. Run `node tests/signed-in.mjs` directly with those variables injected. Keep them out of install steps, shell profiles, debug logs, command arguments, chat and repository files.
3. For an interactive Bash session, get the two values from the approved vault and enter them at these hidden prompts. The subshell discards them when the test ends. Avoid shell tracing and terminal recording.

```bash
(
  set +x
  ulimit -c 0
  unset DEBUG PWDEBUG NODE_DEBUG
  IFS= read -rs -p 'Test account email: ' DEEZER_TEST_EMAIL || exit 2
  printf '\n'
  IFS= read -rs -p 'Test account password: ' DEEZER_TEST_PASSWORD || exit 2
  printf '\n'
  export DEEZER_TEST_EMAIL DEEZER_TEST_PASSWORD
  node tests/signed-in.mjs
)
```

Check the [status lines and exit code](#interpret-a-run). Missing credentials produce `not_run missing_secrets` and exit 2 without opening a browser. Stop after a login failure or challenge. Never share a browser profile. Coordinate use of the shared account to avoid concurrent sign-ins. When rotating the password, update both the team vault and the GitHub environment secret, and revoke local access when no longer needed.

To test the runner without credentials or network access to Deezer, run `node --test tests/signed-in*.test.mjs` after setup. This exercises the extension with synthetic pages. It cannot confirm live sign-in.

## Manual and anonymous runner results

`test-results/live.json` contains the time, source commit, product working tree flag, product versions, browser version, and check outcomes including theme classes (boolean) and computed background colors. It deliberately omits page HTML, screenshots, network bodies, console messages, storage contents, account identifiers and session state. It is ignored by Git. Each run overwrites it; copy sanitized reports to a named file before comparing versions.

- Exit 0: all attempted automated checks passed with no unavailable checks.
- Exit 1: at least one assertion failed.
- Exit 2: one or more checks could not run, with no assertion failure.

Exit 0 does not cover the manual scenarios below. A missing legacy page selector is reported as unavailable; inspect the signed-in page to distinguish a changed Deezer layout from a login/region/challenge screen. Never relabel an unavailable scenario as passed. The live checks wait for the artist name, navigation and visible album links because the initial HTML is replaced during loading. The runner uses the real unpacked extension, real extension storage/runtime, and `https://www.deezer.com/en/artist/27`; it does not mock Deezer or replace the extension's scripts.

## Feature inventory and coverage

| Existing feature | Automated check | Remaining coverage |
| --- | --- | --- |
| Extension load, install defaults | Real background page/worker and fresh-profile defaults | Current Chrome rejects MV2; verify post-migration on current Chrome |
| Options: seven sidebar checkboxes, dark checkbox | Eight inputs, Actions and Appearance tabs, Home search, first sidebar checkbox saves and survives reload | All individual settings and visual layout |
| Dark theme | Enable/disable through extension storage, reload live Deezer, assert root classes and body background | Full visual review, every CSS selector, flash on load |
| Sidebar filtering | Home present when enabled, removed when disabled, restored after reload | Other six entries, Deezer's current layout, dynamic re-render/navigation |
| Album plus buttons | Legacy artist grid precondition, exactly one button per eligible thumbnail | SPA route changes, lazy loading, menu positioning, playlist reads/writes |
| Add album to existing playlist | Manual only | Dedicated account and disposable playlist; verify exact track IDs/count and clean up |
| Create playlist from album | Manual only | Dedicated account, title/description/privacy/collaboration, verify tracks and clean up |
| History-based SPA navigation | Manual only | Artist → other route → artist, browser back/forward, duplicate handlers/buttons |

The original product uses `webpackJsonp`, Deezer internal modules `api.js` and `Events.js`, and older thumbnail/sidebar selectors. These are likely compatibility risks, but source inspection alone cannot establish whether they fail on today's live site. The original options UI used MooTools 1.3.2 and Fancy Settings-era code; no original package manifest, lockfile, README, test suite, or workflow was present.

## Signed-in GitHub Actions

[Signed-in Deezer checks](.github/workflows/signed-in.yml) runs on pushes to `master` and manual launches on that branch in the public upstream repository. The job skips forks, tags and other branches. Pull requests never start it. Only the browser test step receives the two account secrets. The job uses read-only repository access, a standard Ubuntu runner and a fresh browser profile. It runs one job at a time with a ten-minute limit and uploads no artifacts.

### Configure the test account

1. Use a dedicated account with a unique password. Keep personal data and payment details out of it. Review changes to the extension, tests, dependencies and workflows before they reach `master`. Code on that branch will run with access to the test account.
2. In [Settings → Environments](https://github.com/diktar/deezer-ui-enhancements/settings/environments), create or edit `deezer-tests`. Under **Deployment branches and tags**, choose **Selected branches and tags**. Add only a **Branch** rule for `master`. Check this restriction before adding secrets. A workflow reference alone cannot enforce the environment's branch rules.
3. The account owner enters `DEEZER_TEST_EMAIL` and `DEEZER_TEST_PASSWORD` directly under **Environment secrets** there. Keep these names out of repository and organization secrets. Never upload cookies or a saved session.
4. Once the reviewed workflow is on `master`, inspect its push run or go to **Actions → Signed-in Deezer checks → Run workflow**, select `master` and run once. For rotation, change the dedicated account password on Deezer, replace the environment password and update the email if needed. Revoke old sessions if compromise is suspected. Verify with a new manual run.

### Interpret a run

The runner uses the official Deezer login page. It must confirm an authenticated session before testing Home visibility and restoration, dark theme persistence across reloads, album plus buttons and playlist menu opening and dismissal. It never selects a playlist, creates one, plays music or purchases anything. The manual write scenarios below are outside this workflow.

- **Exit 0** requires verified sign-in and all requested checks passing.
- **Exit 1** indicates a failed assertion or runner error. Check which features actually ran.
- **Exit 2** means coverage is incomplete without a confirmed assertion failure. Missing secrets, blocked sign-in or an unavailable scenario must never count as a pass. GitHub marks both nonzero outcomes unsuccessful.

If sign-in fails or Deezer requires MFA, CAPTCHA, regional access or payment, stop and investigate with the account owner. Do not retry automatically or bypass the restriction. A missing album button can prevent a menu check. Report that menu as untested. Keep diagnostics limited to sanitized status lines. Never attach traces, screenshots, page dumps or session files.

## Manual authenticated routine

1. Use a dedicated test account and a disposable empty playlist. If Deezer requires payment in your region, stop and report that restriction; do not subscribe.
2. Load the extension under test unpacked in a compatible browser. Use current Chrome for account access. Toggle each sidebar option and the dark theme, reload, and record expected/observed behavior. Review layout and options search/tabs.
3. Visit the artist page directly, then navigate to another page and back through Deezer's UI. Scroll/load more albums. Verify exactly one plus button per album and no artist buttons.
4. Open an album's plus menu. Check the account's playlist list, dismissal and positioning. Select only the disposable playlist; compare its tracks with the album. Do not play music or export audio. Remove the added tracks afterward.
5. Create one private test playlist using the extension. Verify its title, description, visibility and track list through Deezer. Delete the test playlist afterward. Test empty-title handling without creating unwanted playlists.
6. Record browser version, extension version/commit, route, check name, expected/observed behavior and cleanup result. Omit account identifiers, cookies, credentials and page dumps. Save failures as baseline defects before making product changes.

## GitHub Actions and cost

On 2026-12-30 the public GitHub repository API confirmed `visibility: public`, `private: false`. GitHub's official [Actions billing documentation](https://docs.github.com/en/billing/concepts/product-billing/github-actions) states that standard hosted runners are free for public repositories and larger runners are billed. No workflow, runner subscription, or paid service was enabled.

The manual `.github/workflows/live.yml` workflow targets the migrated extension. It uses only a standard Ubuntu runner in a public repo and read-only checkout, with no account, secrets for Deezer, uploads, scheduled triggers or paid runners. It has not been run on GitHub. Hosted runner access to Deezer can depend on region and IP. A partial check returns nonzero and the workflow displays a warning. Run locally for diagnosis, the legacy comparison and manual sign-in. Never upload local profiles.
