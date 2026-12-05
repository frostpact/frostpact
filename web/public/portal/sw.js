// Classic service worker of the portal: caches the app shell, never the API.
// v3: a name without the name of an installation; activate drops every other cache (v2 and the ones before).
const CACHE = 'portal-v3';
const SHELL = '/portal.html';

/** The name of the installation: the portal registers this worker with ?brand=...; Frostpact without. */
const BRAND = (() => {
  const name = new URLSearchParams(self.location.search || '').get('brand');
  return name && name.trim() !== '' ? name.trim() : 'Frostpact';
})();

/** Picks how a request is answered; pure, so the tests run it outside a worker. */
function strategyFor(url, mode, method) {
  if (method && method !== 'GET') return 'network';
  if (url.origin !== self.location.origin) return 'network';
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return 'network';
  if (url.pathname.startsWith('/assets/')) return 'cache-first';
  if (mode === 'navigate' && url.pathname.startsWith('/portal/')) return 'network-first-shell';
  return 'network';
}

self.strategyFor = strategyFor;

/**
 * The notification of a push: the title and the text of the payload, the icon of the portal. One per
 * page (the tag is the url: an occurrence, a channel, a ticket); a new mention of the same channel, a new message of
 * the same ticket and a new message of a followed post ring again.
 */
function pushView(text) {
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  const title =
    data && typeof data.title === 'string' && data.title !== '' ? data.title.slice(0, 120) : BRAND;
  const body = data && typeof data.body === 'string' ? data.body.slice(0, 240) : '';
  const url = data && typeof data.url === 'string' && data.url !== '' ? data.url : '/portal/';
  const renotify = Boolean(
    data && (data.type === 'mention' || data.type === 'ticket' || data.type === 'follow'),
  );
  return {
    title,
    options: {
      body,
      icon: '/portal/icon-192.png',
      badge: '/portal/icon-192.png',
      tag: url,
      renotify,
      data: { url },
    },
  };
}

/** Where a tap goes: only a page of the portal (the staff push opens /portal/staff/requests); anything else: home. */
function clickTarget(url, origin) {
  const home = `${origin}/portal/`;
  try {
    const u = new URL(url, origin);
    return u.origin === origin && (u.pathname === '/portal' || u.pathname.startsWith('/portal/'))
      ? u.href
      : home;
  } catch {
    return home;
  }
}

/** An open tab of the portal to reuse: the one already on the target first, then any page of the portal. */
function pickClient(list, target, origin) {
  const portal = list.filter((c) => {
    try {
      const u = new URL(c.url);
      return u.origin === origin && (u.pathname === '/portal' || u.pathname.startsWith('/portal/'));
    } catch {
      return false;
    }
  });
  return portal.find((c) => c.url === target) ?? portal[0] ?? null;
}

/**
 * Where a tap leads: the tab already there only gets the focus; another tab of the portal is moved (navigate() works
 * only on a tab this worker controls) and the result gets the focus; otherwise a new window. In Chromium focus()
 * uses up the permission to open a window, so it never comes before openWindow().
 */
async function openPortal(list, target, origin, openWindow) {
  const tab = pickClient(list, target, origin);
  if (tab) {
    if (tab.url === target) {
      await tab.focus();
      return;
    }
    const moved = await Promise.resolve()
      .then(() => tab.navigate(target))
      .catch(() => null);
    if (moved) {
      // The tab is already on the target: a refused focus only leaves it in the background.
      await moved.focus().catch(() => undefined);
      return;
    }
  }
  await openWindow(target);
}

/** A navigation the proxy answers 5xx (the bot restarting behind the tunnel): the saved shell is better. */
function prefersShell(status) {
  return status >= 500;
}

/** The files of the build a portal.html asks for: its scripts, styles and preloads under /assets/. */
function assetsOf(html) {
  return [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
}

/**
 * The saved assets to drop when a new portal.html is saved: none while the entry script is the same; with another build,
 * every saved asset the new page does not ask for (cache-first would keep them for ever).
 */
function staleAssets(cachedPaths, oldHtml, newHtml) {
  const entry = (html) => /<script type="module"[^>]*src="([^"]+)"/.exec(html)?.[1] ?? null;
  const before = oldHtml === null ? null : entry(oldHtml);
  if (before === null || before === entry(newHtml)) return [];
  const keep = new Set(assetsOf(newHtml));
  return cachedPaths.filter((p) => p.startsWith('/assets/') && !keep.has(p));
}

/** A new portal.html into the cache, and out the assets of the build before it. */
async function saveShell(res) {
  const cache = await caches.open(CACHE);
  const old = await cache.match(SHELL);
  const oldHtml = old ? await old.text() : null;
  const newHtml = await res.clone().text();
  await cache.put(SHELL, res);
  const requests = await cache.keys();
  const stale = staleAssets(
    requests.map((r) => new URL(r.url).pathname),
    oldHtml,
    newHtml,
  );
  for (const r of requests) if (stale.includes(new URL(r.url).pathname)) await cache.delete(r);
}

self.prefersShell = prefersShell;
self.assetsOf = assetsOf;
self.staleAssets = staleAssets;
self.pushView = pushView;
self.openPortal = openPortal;
self.clickTarget = clickTarget;
self.pickClient = pickClient;

if (typeof self !== 'undefined' && 'registration' in self) {
  self.addEventListener('install', () => {
    void self.skipWaiting();
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
        .then(() => self.clients.claim()),
    );
  });

  // iOS ends the subscription of a page that receives a push without showing a notification: always show one.
  self.addEventListener('push', (event) => {
    const { title, options } = pushView(event.data ? event.data.text() : '');
    // A notification the browser refuses must still be followed by a plain one, or iOS ends the subscription.
    event.waitUntil(
      self.registration.showNotification(title, options).catch(() =>
        self.registration.showNotification(BRAND, {
          body: '',
          icon: '/portal/icon-192.png',
          badge: '/portal/icon-192.png',
          data: { url: '/portal/' },
        }),
      ),
    );
  });

  self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const origin = self.location.origin;
    const target = clickTarget(event.notification.data?.url ?? '/portal/', origin);
    event.waitUntil(
      (async () => {
        const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        await openPortal(list, target, origin, (url) => self.clients.openWindow(url));
      })(),
    );
  });

  self.addEventListener('fetch', (event) => {
    const { request } = event;
    const strategy = strategyFor(new URL(request.url), request.mode, request.method);
    if (strategy === 'network') return;
    if (strategy === 'cache-first') {
      event.respondWith(
        caches.open(CACHE).then(async (cache) => {
          const hit = await cache.match(request);
          if (hit) return hit;
          const res = await fetch(request);
          if (res.ok) event.waitUntil(cache.put(request, res.clone()));
          return res;
        }),
      );
      return;
    }
    // network-first-shell: the page from the network; offline, or a 5xx of the proxy, the last portal.html saved. Only an
    // HTML answer is saved: a navigation to the icon, the manifest or this file is not the shell.
    event.respondWith(
      fetch(request).then(
        async (res) => {
          const html = (res.headers.get('content-type') ?? '').startsWith('text/html');
          if (res.ok && html) event.waitUntil(saveShell(res.clone()));
          else if (prefersShell(res.status)) return (await caches.match(SHELL)) ?? res;
          return res;
        },
        async () => (await caches.match(SHELL)) ?? Response.error(),
      ),
    );
  });
}
