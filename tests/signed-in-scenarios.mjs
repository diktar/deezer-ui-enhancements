import { setTimeout as delay } from 'node:timers/promises';
import {
  AuthLostError,
  DARK_BACKGROUND,
  isOfficialDeezerUrl,
  isTrustedArtistUrl,
  makeResult
} from './signed-in-core.mjs';
import { isTrustedArtistPage, themeState } from './signed-in-page.mjs';

async function waitFor(evaluate, timeoutMs, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const matched = await evaluate();
    if (matched) return true;
    if (Date.now() >= deadline) break;
    await delay(intervalMs);
  }
  return Boolean(await evaluate());
}

function pageUrl(page) {
  try {
    return page.url();
  } catch {
    return '';
  }
}

export async function sidebarState(page) {
  if (!isOfficialDeezerUrl(pageUrl(page))) {
    return { official: false, home: false, items: 0 };
  }
  return page.evaluate(() => {
    const visible = node => {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    if (window.top !== window || location.origin !== 'https://www.deezer.com' ||
        location.protocol !== 'https:' || location.hostname !== 'www.deezer.com' ||
        location.port !== '' ||
        /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:login|signup)\/?$/.test(location.pathname)) {
      return { official: false, home: false, items: 0 };
    }
    const links = [...document.querySelectorAll('ul li [data-type]')];
    return {
      official: true,
      home: links.some(link =>
        link.getAttribute('data-type') === 'home' && visible(link)),
      items: links.filter(visible).length
    };
  });
}

export async function checkSidebar({ page, setHome, reloadPage, assertAuth, timeoutMs = 20000 }) {
  try {
    await setHome(true);
    await reloadPage();
    assertAuth && await assertAuth();

    const present = await waitFor(async () => {
      const state = await sidebarState(page);
      return state.official && state.home && state.items > 0;
    }, timeoutMs);
    if (!present) {
      const state = await sidebarState(page);
      return state.official
        ? makeResult('sidebar', 'unavailable', 'sidebar_missing')
        : makeResult('sidebar', 'unavailable', 'page_unavailable');
    }

    await setHome(false);
    await reloadPage();
    assertAuth && await assertAuth();

    const hidden = await waitFor(async () => {
      const state = await sidebarState(page);
      return state.official && !state.home && state.items > 0;
    }, timeoutMs);
    if (!hidden) {
      const state = await sidebarState(page);
      return state.official
        ? makeResult('sidebar', 'failed', 'sidebar_hide')
        : makeResult('sidebar', 'unavailable', 'page_unavailable');
    }

    await setHome(true);
    await reloadPage();
    assertAuth && await assertAuth();

    const restored = await waitFor(async () => {
      const state = await sidebarState(page);
      return state.official && state.home && state.items > 0;
    }, timeoutMs);
    if (!restored) {
      const state = await sidebarState(page);
      return state.official
        ? makeResult('sidebar', 'failed', 'sidebar_restore')
        : makeResult('sidebar', 'unavailable', 'page_unavailable');
    }
    return makeResult('sidebar', 'passed');
  } catch (error) {
    if (error instanceof AuthLostError) throw error;
    return makeResult('sidebar', 'failed', 'unexpected');
  }
}

export async function checkTheme({ page, setDark, reloadPage, assertAuth, timeoutMs = 20000 }) {
  try {
    await setDark(true);
    await reloadPage();
    assertAuth && await assertAuth();

    const darkOn = await waitFor(async () => {
      const state = await themeState(page);
      return state.official && state.enhanced && state.dark && state.background === DARK_BACKGROUND;
    }, timeoutMs);
    if (!darkOn) return makeResult('theme', 'failed', 'theme_on');

    await setDark(false);
    await reloadPage();
    assertAuth && await assertAuth();

    const darkOff = await waitFor(async () => {
      const state = await themeState(page);
      return state.official && !state.enhanced && !state.dark && state.background !== DARK_BACKGROUND;
    }, timeoutMs);
    if (!darkOff) return makeResult('theme', 'failed', 'theme_off');
    return makeResult('theme', 'passed');
  } catch (error) {
    if (error instanceof AuthLostError) throw error;
    return makeResult('theme', 'failed', 'unexpected');
  }
}

export async function albumState(page) {
  return page.evaluate(() => {
    const artistRoute = window.top === window && window.self === window.top &&
      location.protocol === 'https:' &&
      location.hostname === 'www.deezer.com' &&
      location.port === '' &&
      location.origin === 'https://www.deezer.com' &&
      (location.pathname === '/en/artist/27' || location.pathname === '/en/artist/27/') &&
      location.search === '' &&
      location.hash === '';
    if (!artistRoute) {
      return {
        artist: false,
        albums: 0,
        rounded: 0,
        legacy: false,
        counts: [],
        rawCounts: [],
        roundedCounts: []
      };
    }
    const validPlus = container => {
      if (!container || container.tagName.toLowerCase() !== 'li') return false;
      if (!container.classList.contains('action-item') || !container.classList.contains('plus-container')) return false;
      const button = [...container.children].find(child =>
        child.tagName.toLowerCase() === 'button' &&
        child.classList.contains('action-item-btn'));
      if (!button) return false;
      return [...button.children].some(child =>
        child.tagName.toLowerCase() === 'span' &&
        child.classList.contains('icon') &&
        child.classList.contains('plus'));
    };
    const albums = [...document.querySelectorAll('.thumbnail-grid .thumbnail:not(.thumbnail-rounded)')];
    const rounded = [...document.querySelectorAll('.thumbnail-grid .thumbnail.thumbnail-rounded')];
    return {
      artist: true,
      albums: albums.length,
      rounded: rounded.length,
      legacy: typeof window.webpackJsonp === 'function',
      counts: albums.map(album =>
        [...album.querySelectorAll('li.action-item.plus-container')].filter(validPlus).length),
      rawCounts: albums.map(album => album.querySelectorAll('.plus-container').length),
      roundedCounts: rounded.map(album => album.querySelectorAll('.plus-container').length)
    };
  });
}

export async function checkAlbum({ page, assertAuth, timeoutMs = 20000 }) {
  try {
    assertAuth && await assertAuth();
    if (!(await isTrustedArtistPage(page))) {
      return makeResult('album', 'unavailable', 'artist_unavailable');
    }
    let state = await albumState(page);
    const populated = await waitFor(async () => {
      if (!isTrustedArtistUrl(pageUrl(page))) return false;
      state = await albumState(page);
      return state.artist && state.albums > 0;
    }, timeoutMs);
    if (!populated) {
      if (!(await isTrustedArtistPage(page))) {
        return makeResult('album', 'unavailable', 'artist_unavailable');
      }
      return makeResult('album', 'missing', 'album_missing');
    }

    const legacyReady = await waitFor(async () => {
      if (!isTrustedArtistUrl(pageUrl(page))) return false;
      state = await albumState(page);
      return state.artist && state.albums > 0 && state.legacy;
    }, timeoutMs);
    if (!(await isTrustedArtistPage(page))) {
      return makeResult('album', 'unavailable', 'artist_unavailable');
    }
    if (!legacyReady || !state.legacy) {
      return makeResult('album', 'unavailable', 'legacy_missing');
    }

    const onePerAlbum = await waitFor(async () => {
      if (!isTrustedArtistUrl(pageUrl(page))) return false;
      state = await albumState(page);
      return state.artist && state.albums > 0 &&
        state.counts.length === state.albums &&
        state.rawCounts.length === state.albums &&
        state.counts.every(count => count === 1) &&
        state.rawCounts.every(count => count === 1) &&
        state.roundedCounts.every(count => count === 0);
    }, timeoutMs);
    if (!(await isTrustedArtistPage(page))) {
      return makeResult('album', 'unavailable', 'artist_unavailable');
    }
    assertAuth && await assertAuth();
    if (!onePerAlbum) return makeResult('album', 'failed', 'plus_count');
    return makeResult('album', 'passed');
  } catch (error) {
    if (error instanceof AuthLostError) throw error;
    return makeResult('album', 'unavailable', 'page_unavailable');
  }
}

export async function menuState(page) {
  return page.evaluate(() => {
    const artistRoute = window.top === window && window.self === window.top &&
      location.protocol === 'https:' &&
      location.hostname === 'www.deezer.com' &&
      location.port === '' &&
      location.origin === 'https://www.deezer.com' &&
      (location.pathname === '/en/artist/27' || location.pathname === '/en/artist/27/') &&
      location.search === '' &&
      location.hash === '';
    if (!artistRoute) {
      return { official: false, present: false, visible: false, hasPlaylists: false, hasCreate: false };
    }
    const menus = [...document.querySelectorAll('.page-contextmenu.deezerify')];
    const menu = menus[menus.length - 1];
    if (!menu) {
      return { official: true, present: false, visible: false, hasPlaylists: false, hasCreate: false };
    }
    const style = getComputedStyle(menu);
    const rect = menu.getBoundingClientRect();
    return {
      official: true,
      present: true,
      visible: style.display !== 'none' && style.visibility !== 'hidden' &&
        rect.width > 0 && rect.height > 0,
      hasPlaylists: Boolean(menu.querySelector('ul.playlists')),
      hasCreate: Boolean(menu.querySelector('.menu-item.playlist-create'))
    };
  });
}

async function findPlusTrigger(page) {
  let binding;
  try {
    binding = await page.evaluateHandle(() => {
      const artistRoute = window.top === window && window.self === window.top &&
        location.protocol === 'https:' &&
        location.hostname === 'www.deezer.com' &&
        location.port === '' &&
        location.origin === 'https://www.deezer.com' &&
        (location.pathname === '/en/artist/27' || location.pathname === '/en/artist/27/') &&
        location.search === '' &&
        location.hash === '';
      if (!artistRoute) return { ok: false, reason: 'artist' };
      const albums = [...document.querySelectorAll('.thumbnail-grid .thumbnail:not(.thumbnail-rounded)')];
      const matches = [];
      for (const album of albums) {
        const containers = [...album.querySelectorAll('li.action-item.plus-container')];
        if (containers.length !== 1) continue;
        const container = containers[0];
        const button = [...container.children].find(child =>
          child.tagName.toLowerCase() === 'button' &&
          child.classList.contains('action-item-btn'));
        if (!button) continue;
        const span = [...button.children].find(child =>
          child.tagName.toLowerCase() === 'span' &&
          child.classList.contains('icon') &&
          child.classList.contains('plus'));
        if (!span) continue;
        matches.push({ album, button, span });
      }
      if (matches.length === 0) return { ok: false, reason: 'plus_missing' };
      const first = matches[0];
      return { ok: true, album: first.album, button: first.button, span: first.span };
    });
  } catch {
    return { ok: false, reason: 'page' };
  }
  let info;
  try {
    info = await binding.evaluate(value => value?.ok
      ? { ok: true }
      : { ok: false, reason: value?.reason || 'page' });
  } catch {
    return { ok: false, reason: 'page' };
  }
  if (!info?.ok) return { ok: false, reason: info?.reason || 'page' };
  try {
    return {
      ok: true,
      album: (await binding.getProperty('album')).asElement(),
      button: (await binding.getProperty('button')).asElement(),
      span: (await binding.getProperty('span')).asElement()
    };
  } catch {
    return { ok: false, reason: 'page' };
  }
}

export async function checkMenu({ page, assertAuth, timeoutMs = 20000 }) {
  try {
    assertAuth && await assertAuth();
    if (!(await isTrustedArtistPage(page))) {
      return makeResult('menu', 'not_run', 'artist_unavailable');
    }
    const trigger = await findPlusTrigger(page);
    if (!trigger.ok) {
      if (trigger.reason === 'plus_missing') return makeResult('menu', 'not_run', 'plus_missing');
      if (trigger.reason === 'artist') return makeResult('menu', 'not_run', 'artist_unavailable');
      return makeResult('menu', 'unavailable', 'page_unavailable');
    }
    if (!trigger.album || !trigger.button || !trigger.span) {
      return makeResult('menu', 'not_run', 'plus_missing');
    }
    try {
      await trigger.album.hover({ timeout: 10000 });
      await trigger.button.click({ timeout: 10000 });
    } catch {
      assertAuth && await assertAuth();
      if (!(await isTrustedArtistPage(page))) {
        return makeResult('menu', 'not_run', 'artist_unavailable');
      }
      return makeResult('menu', 'failed', 'menu_open');
    }

    const opened = await waitFor(async () => {
      const state = await menuState(page);
      return state.official && state.visible && state.hasPlaylists && state.hasCreate;
    }, timeoutMs);
    if (!opened) {
      assertAuth && await assertAuth();
      if (!(await isTrustedArtistPage(page))) {
        return makeResult('menu', 'not_run', 'artist_unavailable');
      }
      return makeResult('menu', 'failed', 'menu_open');
    }

    try {
      await page.evaluate(() => {
        if (document.body) document.body.click();
      });
    } catch {
      assertAuth && await assertAuth();
      return makeResult('menu', 'failed', 'menu_dismiss');
    }

    const dismissed = await waitFor(async () => {
      const state = await menuState(page);
      return state.official && !state.visible;
    }, timeoutMs);
    assertAuth && await assertAuth();
    if (!dismissed) return makeResult('menu', 'failed', 'menu_dismiss');
    return makeResult('menu', 'passed');
  } catch (error) {
    if (error instanceof AuthLostError) throw error;
    return makeResult('menu', 'failed', 'unexpected');
  }
}
