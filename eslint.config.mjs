const extensionGlobals = { chrome: 'readonly' };
const domGlobals = {
  alert: 'readonly',
  document: 'readonly',
  getComputedStyle: 'readonly',
  location: 'readonly',
  MutationObserver: 'readonly',
  window: 'readonly'
};

export default [
  {
    rules: {
      'no-constant-binary-expression': 'error',
      'no-dupe-args': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-global-assign': 'error',
      'no-invalid-regexp': 'error',
      'no-redeclare': 'error',
      'no-undef': 'error',
      'no-unreachable': 'error',
      'use-isnan': 'error',
      'valid-typeof': 'error'
    }
  },
  {
    files: ['src/**/*.js'],
    languageOptions: { sourceType: 'script' }
  },
  {
    files: ['src/bg/**/*.js'],
    languageOptions: { globals: { ...extensionGlobals, self: 'readonly' } }
  },
  {
    files: ['src/inject/**/*.js', 'src/options_custom/**/*.js'],
    languageOptions: { globals: domGlobals }
  },
  {
    files: [
      'src/inject/dark-theme/dark-theme.js',
      'src/inject/menu-content/menu-content.js',
      'src/options_custom/settings.js'
    ],
    languageOptions: { globals: extensionGlobals }
  },
  {
    // The isolated content script and options page load manifest.js first.
    files: ['src/inject/menu-content/menu-content.js', 'src/options_custom/settings.js'],
    languageOptions: { globals: { manifest: 'readonly' } }
  },
  {
    files: ['src/inject/plus-button/plus-button.js'],
    languageOptions: { globals: { webpackJsonp: 'readonly' } }
  },
  {
    files: ['tests/**/*.{js,mjs,cjs}', 'scripts/**/*.{js,mjs,cjs}'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly', setTimeout: 'readonly', URL: 'readonly' }
    }
  },
  {
    // Playwright evaluates these callbacks inside Chromium.
    files: [
      'tests/browser.mjs',
      'tests/live.mjs',
      'tests/signed-in.mjs',
      'tests/signed-in-page.mjs',
      'tests/signed-in-login.mjs',
      'tests/signed-in-scenarios.mjs'
    ],
    languageOptions: { globals: { ...domGlobals, ...extensionGlobals } }
  }
];
