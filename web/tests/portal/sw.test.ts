import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

type Strategy = 'network-first-shell' | 'cache-first' | 'network';
type StrategyFor = (url: URL, mode: string, method?: string) => Strategy;

// The worker is a classic script: run it in a context without `registration`, so it only defines the function.
const source = readFileSync(new URL('../../public/portal/sw.js', import.meta.url), 'utf8');
interface PushView {
  title: string;
  options: {
    body: string;
    icon: string;
    badge: string;
    tag: string;
    renotify: boolean;
    data: { url: string };
  };
}
const self: {
  location: { origin: string; search?: string };
  strategyFor?: StrategyFor;
  pushView?: (text: string) => PushView;
  clickTarget?: (url: string, origin: string) => string;
  openPortal?: (
    list: unknown[],
    target: string,
    origin: string,
    openWindow: (url: string) => Promise<unknown>,
  ) => Promise<void>;
  pickClient?: (list: { url: string }[], target: string, origin: string) => { url: string } | null;
} = {
  location: { origin: 'https://portal.test', search: '?brand=Icefall' },
};
// A bare vm context has no URL (a worker does): hand over the one of Node.
vm.runInNewContext(source, { self, URL, URLSearchParams });
const strategyFor = self.strategyFor as StrategyFor;
const pushView = self.pushView as (text: string) => PushView;
const clickTarget = self.clickTarget as (url: string, origin: string) => string;
const pickClient = self.pickClient as (
  list: { url: string }[],
  target: string,
  origin: string,
) => { url: string } | null;
const openPortal = self.openPortal as NonNullable<typeof self.openPortal>;
const O = 'https://portal.test';
const at = (path: string) => new URL(path, 'https://portal.test');

type Listener = (event: never) => void;
type ShownOptions = { body?: string; data?: { url: string } };

/**
 * sw.js with its listeners on a fake `self`: a registration that records the notifications, the clients, the caches and
 * `fetch` given by the test, as a browser hands them to a worker. `fire` dispatches an event and waits for what it gave
 * to respondWith and to waitUntil.
 */
function fakeWorker(
  over: {
    showNotification?: (title: string, options: ShownOptions) => Promise<void>;
    fetch?: (request: { url: string; mode: string; method: string }) => Promise<Response>;
  } = {},
) {
  const listeners = new Map<string, Listener>();
  const shown: { title: string; options: ShownOptions }[] = [];
  const names = new Set(['portal-v2']);
  const store = new Map<string, Response>();
  const pathOf = (req: string | { url: string }) =>
    typeof req === 'string' ? req : new URL(req.url).pathname;
  const cache = {
    match: async (req: string | { url: string }) => store.get(pathOf(req))?.clone(),
    put: async (req: string | { url: string }, res: Response) => void store.set(pathOf(req), res),
    keys: async () => [...store.keys()].map((path) => ({ url: `${O}${path}` })),
    delete: async (req: { url: string }) => store.delete(pathOf(req)),
  };
  const caches = {
    open: async (name: string) => {
      names.add(name);
      return cache;
    },
    match: (req: string | { url: string }) => cache.match(req),
    keys: async () => [...names],
    delete: async (name: string) => names.delete(name),
  };
  const fakeSelf = {
    location: { origin: O, search: '?brand=Icefall' },
    registration: {
      showNotification: (title: string, options: ShownOptions) => {
        shown.push({ title, options });
        return over.showNotification ? over.showNotification(title, options) : Promise.resolve();
      },
    },
    addEventListener: (type: string, listener: Listener) => void listeners.set(type, listener),
    skipWaiting: () => Promise.resolve(),
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve([]),
      openWindow: () => Promise.resolve(null),
    },
  };
  vm.runInNewContext(source, {
    self: fakeSelf,
    URL,
    URLSearchParams,
    Response,
    caches,
    fetch: over.fetch ?? (() => Promise.reject(new TypeError('offline'))),
  });
  async function fire(type: string, init: Record<string, unknown>) {
    const listener = listeners.get(type);
    if (!listener) throw new Error(`no ${type} listener`);
    const waits: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    listener({
      ...init,
      waitUntil: (p: Promise<unknown>) => void waits.push(p),
      respondWith: (p: Promise<Response>) => void (answer = p),
    } as never);
    const res = answer === undefined ? undefined : await answer;
    await Promise.all(waits);
    return { res, waits: waits.length };
  }
  return { fire, shown, store, names };
}

describe('strategyFor', () => {
  it('exposes the function outside a worker without registering listeners', () => {
    expect(typeof strategyFor).toBe('function');
  });

  it('never caches the API or the auth routes', () => {
    expect(strategyFor(at('/api/portal/me'), 'cors')).toBe('network');
    expect(strategyFor(at('/auth/link/abc'), 'navigate')).toBe('network');
  });

  it('never touches another origin', () => {
    expect(strategyFor(new URL('https://cdn.example/assets/x.js'), 'no-cors')).toBe('network');
  });

  it('serves hashed assets cache-first', () => {
    expect(strategyFor(at('/assets/x.js'), 'no-cors')).toBe('cache-first');
  });

  it('answers portal navigations network-first with the saved shell', () => {
    expect(strategyFor(at('/portal/profile'), 'navigate')).toBe('network-first-shell');
  });

  it('leaves other navigations and non-GET requests to the network', () => {
    expect(strategyFor(at('/admin/'), 'navigate')).toBe('network');
    expect(strategyFor(at('/portal/profile'), 'navigate', 'POST')).toBe('network');
    expect(strategyFor(at('/assets/x.js'), 'no-cors', 'POST')).toBe('network');
  });
});

describe('pushView', () => {
  it('shows the title, the text and the icon of the portal, one notification per page', () => {
    const v = pushView('{"type":"event","title":"T","body":"B","url":"/portal/events?o=7"}');
    expect(v.title).toBe('T');
    expect(v.options).toMatchObject({
      body: 'B',
      icon: '/portal/icon-192.png',
      badge: '/portal/icon-192.png',
      tag: '/portal/events?o=7',
      renotify: false,
      data: { url: '/portal/events?o=7' },
    });
  });

  it('rings again for a mention and for a new message of a ticket, not for the others', () => {
    const v = pushView('{"type":"mention","title":"T","body":"B","url":"/portal/chat/1"}');
    expect(v.options.renotify).toBe(true);
    const ticket = pushView('{"type":"ticket","title":"T","body":"B","url":"/portal/tickets/1"}');
    expect(ticket.options).toMatchObject({ tag: '/portal/tickets/1', renotify: true });
    const follow = pushView('{"type":"follow","title":"T","body":"B","url":"/portal/chat/forum/1/2"}');
    expect(follow.options.renotify).toBe(true);
    for (const type of ['event', 'request', 'staff']) {
      expect(pushView(JSON.stringify({ type, title: 'T', url: '/portal/' })).options.renotify).toBe(false);
    }
  });

  it('still shows a notification for a payload it cannot read (iOS ends the subscription otherwise)', () => {
    for (const text of ['not json', '']) {
      const v = pushView(text);
      expect(v.title).toBe('Icefall');
      expect(v.options.data.url).toBe('/portal/');
    }
  });

  it('names the notification Frostpact when the page registered the worker without a name', () => {
    const bare: { location: { origin: string }; pushView?: (text: string) => PushView } = {
      location: { origin: O },
    };
    vm.runInNewContext(source, { self: bare, URL, URLSearchParams });
    expect(bare.pushView?.('not json').title).toBe('Frostpact');
  });

  it('turns an empty or missing url into the home of the portal (an empty tag would be refused)', () => {
    for (const url of ['""', '5', 'null']) {
      const v = pushView(`{"type":"mention","title":"T","url":${url}}`);
      expect(v.options.tag).toBe('/portal/');
      expect(v.options.data.url).toBe('/portal/');
    }
  });

  it('cuts a long title', () => {
    expect(pushView(JSON.stringify({ title: 'x'.repeat(500) })).title).toHaveLength(120);
  });
});

describe('clickTarget', () => {
  it('opens only pages of the portal of the same origin', () => {
    expect(clickTarget('/portal/chat/1', O)).toBe(`${O}/portal/chat/1`);
    expect(clickTarget('/portal/staff/requests', O)).toBe(`${O}/portal/staff/requests`);
  });

  it('sends everything else home', () => {
    for (const url of [
      '/portal/../admin',
      '/portal/%2e%2e/admin',
      '//evil.test/portal/',
      '\\\\evil.test/portal/',
      '/PORTAL/x',
      '/portalx',
      'https://portal.test@evil.test/portal/',
      'https://portal.test:8443/portal/',
      '/admin/x',
      'javascript:x',
      'https://admin.example.org/admin/requests',
      'http://evil.test/',
    ])
      expect(clickTarget(url, O)).toBe(`${O}/portal/`);
  });
});

describe('pickClient', () => {
  it('prefers the tab already on the target, then any tab of the portal', () => {
    const a = { url: `${O}/portal/profile` };
    const b = { url: `${O}/portal/events` };
    expect(pickClient([a, b], `${O}/portal/events`, O)).toBe(b);
    expect(pickClient([a, b], `${O}/portal/chat/1`, O)).toBe(a);
  });

  it('never takes a tab of another origin or outside the portal, and gives null without tabs', () => {
    expect(
      pickClient([{ url: 'https://evil.test/portal/' }, { url: `${O}/admin/` }], `${O}/portal/`, O),
    ).toBeNull();
    expect(pickClient([], `${O}/portal/`, O)).toBeNull();
  });
});

describe('openPortal', () => {
  const T = `${O}/portal/events`;
  const tabAt = (url: string, navigate?: () => Promise<unknown>) => {
    const calls: string[] = [];
    const tab = {
      url,
      focus: () => {
        calls.push('focus');
        return Promise.resolve();
      },
      navigate: (u: string) => {
        calls.push(`navigate ${u}`);
        return navigate ? navigate() : Promise.resolve(null);
      },
    };
    return { tab, calls };
  };

  it('only focuses the tab that is already there', async () => {
    const { tab, calls } = tabAt(T);
    const open = vi.fn();
    await openPortal([tab], T, O, open);
    expect(calls).toEqual(['focus']);
    expect(open).not.toHaveBeenCalled();
  });

  it('moves another tab and focuses the result', async () => {
    const moved = tabAt(T);
    const { tab, calls } = tabAt(`${O}/portal/`, () => Promise.resolve(moved.tab));
    const open = vi.fn();
    await openPortal([tab], T, O, open);
    expect(calls).toEqual([`navigate ${T}`]);
    expect(moved.calls).toEqual(['focus']);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens a window, without a focus before, when navigate throws or gives null', async () => {
    for (const nav of [() => Promise.reject(new Error('not controlled')), () => Promise.resolve(null)]) {
      const { tab, calls } = tabAt(`${O}/portal/`, nav);
      const open = vi.fn(() => Promise.resolve());
      await openPortal([tab], T, O, open);
      expect(calls).toEqual([`navigate ${T}`]);
      expect(open).toHaveBeenCalledWith(T);
    }
  });

  it('opens a window when there is no tab of the portal', async () => {
    const open = vi.fn(() => Promise.resolve());
    await openPortal([], T, O, open);
    expect(open).toHaveBeenCalledWith(T);
  });

  it('ends quietly when the moved tab refuses the focus: it is already on the page', async () => {
    const moved = { url: T, focus: () => Promise.reject(new Error('not allowed')) };
    const { tab, calls } = tabAt(`${O}/portal/`, () => Promise.resolve(moved));
    const open = vi.fn(() => Promise.resolve());
    await expect(openPortal([tab], T, O, open)).resolves.toBeUndefined();
    expect(calls).toEqual([`navigate ${T}`]);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('the push listener (iOS ends a subscription that shows nothing)', () => {
  const payload = { text: () => '{"type":"event","title":"T","body":"B","url":"/portal/events?o=7"}' };

  it('shows the notification of the payload, inside waitUntil', async () => {
    const w = fakeWorker();
    const { waits } = await w.fire('push', { data: payload });
    expect(waits).toBe(1);
    expect(w.shown.map((s) => s.title)).toEqual(['T']);
    expect(w.shown[0]?.options).toMatchObject({ body: 'B', data: { url: '/portal/events?o=7' } });
  });

  it('shows a plain one when the browser refuses the first', async () => {
    let first = true;
    const w = fakeWorker({
      showNotification: () => {
        if (!first) return Promise.resolve();
        first = false;
        return Promise.reject(new TypeError('bad icon'));
      },
    });
    await w.fire('push', { data: payload });
    expect(w.shown.map((s) => s.title)).toEqual(['T', 'Icefall']);
    expect(w.shown[1]?.options).toMatchObject({ body: '', data: { url: '/portal/' } });
  });

  it('shows one for a push without data', async () => {
    const w = fakeWorker();
    await w.fire('push', { data: null });
    expect(w.shown.map((s) => s.title)).toEqual(['Icefall']);
    expect(w.shown[0]?.options).toMatchObject({ data: { url: '/portal/' } });
  });
});

describe('the fetch listener', () => {
  const nav = (path: string) => ({ request: { url: `${O}${path}`, mode: 'navigate', method: 'GET' } });
  const shell = (entry: string, more = '') =>
    `<!doctype html><script type="module" crossorigin src="/assets/${entry}"></script>${more}`;
  // The server sends portal.html as HTML; a string body alone would be text/plain.
  const ok =
    (body: string, type = 'text/html; charset=utf-8') =>
    () =>
      Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': type } }));

  it('answers a navigation with the saved shell when the proxy answers 502, and the 502 with nothing saved', async () => {
    const w = fakeWorker({ fetch: () => Promise.resolve(new Response('Bad gateway', { status: 502 })) });
    expect((await w.fire('fetch', nav('/portal/chat'))).res?.status).toBe(502);
    w.store.set('/portal.html', new Response(shell('portal-A.js')));
    const { res } = await w.fire('fetch', nav('/portal/chat'));
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe(shell('portal-A.js'));
  });

  it('passes a 404 of a page through, without the shell', async () => {
    const w = fakeWorker({ fetch: () => Promise.resolve(new Response('Not found', { status: 404 })) });
    w.store.set('/portal.html', new Response(shell('portal-A.js')));
    expect((await w.fire('fetch', nav('/portal/x'))).res?.status).toBe(404);
  });

  it('saves a new shell and drops the assets of the build before, not the ones the new page asks for', async () => {
    const next = shell('portal-B.js', '<link rel="modulepreload" crossorigin href="/assets/i18n-B.js">');
    const w = fakeWorker({ fetch: ok(next) });
    w.store.set('/portal.html', new Response(shell('portal-A.js')));
    for (const p of ['/assets/portal-A.js', '/assets/chat-A.js', '/assets/portal-B.js', '/assets/i18n-B.js'])
      w.store.set(p, new Response('x'));
    const { waits } = await w.fire('fetch', nav('/portal/'));
    expect(waits).toBe(1);
    expect([...w.store.keys()].sort()).toEqual(['/assets/i18n-B.js', '/assets/portal-B.js', '/portal.html']);
    expect(await w.store.get('/portal.html')?.text()).toBe(next);
  });

  it('keeps every asset when the new shell is of the same build', async () => {
    const w = fakeWorker({ fetch: ok(shell('portal-A.js')) });
    w.store.set('/portal.html', new Response(shell('portal-A.js')));
    w.store.set('/assets/chat-A.js', new Response('x'));
    await w.fire('fetch', nav('/portal/'));
    expect([...w.store.keys()].sort()).toEqual(['/assets/chat-A.js', '/portal.html']);
  });

  it('saves only an HTML page as the shell: a navigation to an icon, the manifest or the worker keeps the saved one', async () => {
    for (const [path, type] of [
      ['/portal/icon-512.png', 'image/png'],
      ['/portal/manifest.webmanifest', 'application/manifest+json'],
      ['/portal/sw.js', 'text/javascript; charset=utf-8'],
    ] as const) {
      const w = fakeWorker({ fetch: ok('not a page', type) });
      w.store.set('/portal.html', new Response(shell('portal-A.js')));
      w.store.set('/assets/portal-A.js', new Response('x'));
      const { res, waits } = await w.fire('fetch', nav(path));
      expect(await res?.text()).toBe('not a page');
      expect(waits).toBe(0);
      expect([...w.store.keys()].sort()).toEqual(['/assets/portal-A.js', '/portal.html']);
      expect(await w.store.get('/portal.html')?.text()).toBe(shell('portal-A.js'));
    }
  });

  it('hands the saving of an asset to waitUntil', async () => {
    const w = fakeWorker({ fetch: ok('js', 'text/javascript; charset=utf-8') });
    const { res, waits } = await w.fire('fetch', {
      request: { url: `${O}/assets/x.js`, mode: 'no-cors', method: 'GET' },
    });
    expect(await res?.text()).toBe('js');
    expect(waits).toBe(1);
    expect(w.store.has('/assets/x.js')).toBe(true);
  });

  it('drops every other cache when it activates (portal-v2 and the ones before), and keeps its own', async () => {
    const w = fakeWorker();
    w.names.add('portal-v3');
    await w.fire('activate', {});
    expect([...w.names]).toEqual(['portal-v3']);
  });
});
