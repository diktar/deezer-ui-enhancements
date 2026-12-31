import { readFileSync, realpathSync, statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

const root = realpathSync(resolve(import.meta.dirname, '..'));
const deezerMatch = '*://*.deezer.com/*';
const errors = [];

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Keep the supported fields explicit so additions that change access or
// reference new resources require an accompanying validator update.
function checkKeys(object, field, allowed) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      errors.push(field + '.' + key + ' is unsupported. Remove it or update the manifest validator for the intended change.');
    }
  }
}

function checkFile(path, field) {
  if (typeof path !== 'string' || /[\\:\0?#]/.test(path) ||
      path.split('/').some(part => part === '' || part === '.' || part === '..')) {
    errors.push(field + ' must be a relative extension file path.');
    return;
  }

  try {
    const file = realpathSync(resolve(root, path));
    const location = relative(root, file);
    if (location === '..' || location.startsWith('..' + sep) || !statSync(file).isFile()) {
      errors.push(field + ' must point to a file inside the extension: ' + JSON.stringify(path));
    }
  } catch (error) {
    errors.push(field + ' references a missing or inaccessible file: ' + JSON.stringify(path) + ' (' + error.code + ')');
  }
}

function checkIcons(icons, field) {
  if (!isObject(icons) || !Object.keys(icons).length) {
    errors.push(field + ' must map icon sizes to file paths.');
    return;
  }
  for (const [size, path] of Object.entries(icons)) {
    if (!/^[1-9]\d*$/.test(size)) errors.push(field + ' has an invalid icon size: ' + size);
    checkFile(path, field + '.' + size);
  }
}

function checkExactList(list, expected, field) {
  if (!Array.isArray(list) || list.length !== expected.length ||
      expected.some((item, index) => list[index] !== item)) {
    errors.push(field + ' must be ' + JSON.stringify(expected) + ' for Deezerify. Found: ' +
      (list === undefined ? '(missing)' : JSON.stringify(list)));
  }
}

function checkContentScript(script, index) {
  const field = 'content_scripts[' + index + ']';
  if (!isObject(script)) {
    errors.push(field + ' must be an object.');
    return;
  }
  checkKeys(script, field, ['matches', 'js', 'css', 'world', 'run_at']);
  checkExactList(script.matches, [deezerMatch], field + '.matches');

  if (Object.hasOwn(script, 'world') && !['ISOLATED', 'MAIN'].includes(script.world)) {
    errors.push(field + '.world must be ISOLATED or MAIN.');
  }
  if (Object.hasOwn(script, 'run_at') && !['document_start', 'document_end', 'document_idle'].includes(script.run_at)) {
    errors.push(field + '.run_at must be document_start, document_end, or document_idle.');
  }

  let fileCount = 0;
  for (const type of ['js', 'css']) {
    if (!Object.hasOwn(script, type)) continue;
    const files = script[type];
    if (!Array.isArray(files)) {
      errors.push(field + '.' + type + ' must be an array of file paths.');
      continue;
    }
    fileCount += files.length;
    files.forEach((file, fileIndex) => checkFile(file, field + '.' + type + '[' + fileIndex + ']'));
  }
  if (!fileCount) errors.push(field + ' must list at least one JS or CSS file.');
}

function validate(manifest) {
  if (!isObject(manifest)) {
    errors.push('The manifest must be a JSON object.');
    return;
  }

  checkKeys(manifest, 'manifest', [
    'manifest_version', 'name', 'version', 'description', 'icons', 'default_locale',
    'background', 'options_page', 'permissions', 'optional_permissions',
    'host_permissions', 'optional_host_permissions', 'content_scripts', 'action',
    'minimum_chrome_version'
  ]);
  if (manifest.manifest_version !== 3) errors.push('manifest_version must be the number 3.');
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    errors.push('name must be a non-empty string.');
  }
  const version = manifest.version;
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(version) ||
      version.split('.').some(part => Number(part) > 65535) || !/[1-9]/.test(version)) {
    errors.push('version must contain one to four integers from 0 to 65535, without leading zeros or an all-zero version.');
  }

  if (Object.hasOwn(manifest, 'description') && typeof manifest.description !== 'string') {
    errors.push('description must be a string.');
  }
  if (Object.hasOwn(manifest, 'minimum_chrome_version') &&
      (typeof manifest.minimum_chrome_version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(manifest.minimum_chrome_version))) {
    errors.push('minimum_chrome_version must be a dotted numeric string.');
  }

  checkExactList(manifest.permissions, ['storage'], 'permissions');
  for (const field of ['host_permissions', 'optional_host_permissions', 'optional_permissions']) {
    if (Object.hasOwn(manifest, field)) checkExactList(manifest[field], [], field);
  }
  if (!Array.isArray(manifest.content_scripts) || !manifest.content_scripts.length) {
    errors.push('content_scripts must be a non-empty array.');
  } else {
    manifest.content_scripts.forEach(checkContentScript);
  }

  const { background, action } = manifest;
  if (!isObject(background)) {
    errors.push('background must be an object with a service_worker path.');
  } else {
    checkKeys(background, 'background', ['service_worker', 'type']);
    checkFile(background.service_worker, 'background.service_worker');
    if (Object.hasOwn(background, 'type') && background.type !== 'module') {
      errors.push('background.type must be "module" when specified.');
    }
  }
  checkFile(manifest.options_page, 'options_page');
  if (Object.hasOwn(manifest, 'icons')) checkIcons(manifest.icons, 'icons');
  if (Object.hasOwn(manifest, 'action')) {
    if (!isObject(action)) {
      errors.push('action must be an object.');
    } else {
      checkKeys(action, 'action', ['default_icon']);
      if (typeof action.default_icon === 'string') checkFile(action.default_icon, 'action.default_icon');
      else if (Object.hasOwn(action, 'default_icon')) checkIcons(action.default_icon, 'action.default_icon');
    }
  }
  if (Object.hasOwn(manifest, 'default_locale')) {
    const locale = manifest.default_locale;
    if (typeof locale !== 'string' || !/^[a-z]{2,3}(?:_[A-Za-z0-9]+)*$/.test(locale)) {
      errors.push('default_locale must be a locale identifier such as "en" or "en_US".');
    } else {
      checkFile('_locales/' + locale + '/messages.json', 'default_locale');
    }
  }
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8'));
} catch (error) {
  errors.push('Unable to read or parse JSON: ' + error.message);
}
if (!errors.length) validate(manifest);

if (errors.length) {
  for (const error of errors) console.error('manifest.json: ' + error);
  process.exitCode = 1;
} else {
  console.log('manifest.json passed Deezerify MV3 validation.');
}
