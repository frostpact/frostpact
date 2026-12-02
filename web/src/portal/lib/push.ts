import type { PortalLanguage, PushSubscriptionBody } from '@api/portal';
import { apiFetch } from '@shared/api/client';

export type PushSupport = 'ready' | 'install' | 'blocked' | 'unsupported' | 'off';

export interface PushEnv {
  /** A service worker, PushManager and Notification in this browser. */
  hasPush: boolean;
  permission: NotificationPermission | null;
  /** iPhone or iPad: pushes only from the portal added to the Home Screen. */
  ios: boolean;
  standalone: boolean;
}

export function pushSupport(env: PushEnv, serverKey: string | null): PushSupport {
  if (serverKey === null) return 'off';
  if (env.ios && !env.standalone) return 'install';
  if (!env.hasPush) return 'unsupported';
  if (env.permission === 'denied') return 'blocked';
  return 'ready';
}

export function browserPushEnv(): PushEnv {
  const nav = navigator as Navigator & { standalone?: boolean };
  return {
    hasPush: 'serviceWorker' in nav && 'PushManager' in window && 'Notification' in window,
    permission: 'Notification' in window ? Notification.permission : null,
    ios: /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1),
    standalone: nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches,
  };
}

export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replaceAll('-', '+').replaceAll('_', '/');
  const raw = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** A subscription made with another key of the server (keys generated again) must be made again. */
export function sameKey(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (a === null || a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a);
  return x.every((v, i) => v === b[i]);
}

/** The body of the push route: only the endpoint and the two keys (never `expirationTime`); null for a broken subscription. */
export function subscriptionBody(
  sub: PushSubscriptionJSON,
  language: PortalLanguage,
): PushSubscriptionBody | null {
  const { endpoint, keys } = sub;
  if (typeof endpoint !== 'string' || typeof keys?.p256dh !== 'string' || typeof keys.auth !== 'string')
    return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, language };
}

/** The mark of a browser where this person turned the pushes on. */
export const PUSH_MARK_PREFIX = 'portal-push:';

function storage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function hasPushMark(identityId: string, store: Pick<Storage, 'getItem'> | null = storage()): boolean {
  try {
    return store?.getItem(PUSH_MARK_PREFIX + identityId) === '1';
  } catch {
    return false;
  }
}

export function setPushMark(
  identityId: string,
  on: boolean,
  store: Pick<Storage, 'setItem' | 'removeItem'> | null = storage(),
): void {
  try {
    if (on) store?.setItem(PUSH_MARK_PREFIX + identityId, '1');
    else store?.removeItem(PUSH_MARK_PREFIX + identityId);
  } catch {
    // Storage blocked: no mark, so no automatic renewal on this browser.
  }
}

/** The subscription of this browser with the key of the server: reused, or made again when the key changed. */
export async function ensureSubscription(
  reg: Pick<ServiceWorkerRegistration, 'pushManager'>,
  key: string,
): Promise<PushSubscription> {
  const wanted = keyBytes(key);
  const current = await reg.pushManager.getSubscription();
  if (current && sameKey(current.options.applicationServerKey, wanted)) return current;
  if (current) await current.unsubscribe();
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
}

async function tellServer(sub: PushSubscription, language: PortalLanguage): Promise<void> {
  const body = subscriptionBody(sub.toJSON(), language);
  if (body === null) throw new Error('the browser gave a subscription without keys');
  await apiFetch<void>('/api/portal/push/subscriptions', { method: 'POST', body });
}

/** The registration of the portal, or null (development has no service worker). */
async function portalRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration('/portal/')) ?? null;
}

/** The subscription of this browser, if any (the switch of the Notifications card). */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await portalRegistration();
  return reg === null ? null : reg.pushManager.getSubscription();
}

export class PushDenied extends Error {
  constructor() {
    super('notifications are not allowed');
    this.name = 'PushDenied';
  }
}

/** From a tap: the permission, the subscription with the key of the server, the server told, the mark set. */
export async function turnOnPush(identityId: string, key: string, language: PortalLanguage): Promise<void> {
  if ((await Notification.requestPermission()) !== 'granted') throw new PushDenied();
  const reg = await portalRegistration();
  if (reg === null) throw new Error('the portal has no service worker here');
  await tellServer(await ensureSubscription(reg, key), language);
  setPushMark(identityId, true);
}

/**
 * Off on this browser (also before Sign out, and after Delete my data with `tellServer: false`: the server already
 * forgot it): the mark goes, the server forgets the subscription, the browser drops it.
 */
export async function turnOffPush(
  identityId: string,
  opts: { tellServer: boolean } = { tellServer: true },
): Promise<void> {
  setPushMark(identityId, false);
  const reg = await portalRegistration();
  const sub = reg === null ? null : await reg.pushManager.getSubscription();
  if (sub === null) return;
  if (opts.tellServer) {
    await apiFetch<void>('/api/portal/push/subscriptions', {
      method: 'DELETE',
      body: { endpoint: sub.endpoint },
    }).catch(() => undefined);
  }
  await sub.unsubscribe();
}

/** The end of a renewal of syncPush, for the switch already on the screen (it may end after it mounted). */
const syncs = new EventTarget();

/** Calls `listener` after every syncPush that told the server; returns what stops it. */
export function onPushSynced(listener: () => void): () => void {
  syncs.addEventListener('synced', listener);
  return () => syncs.removeEventListener('synced', listener);
}

/**
 * At every start: only where this person turned the pushes on and the permission is still granted. A
 * subscription made with another key, or lost by the browser, is made again; the server is told again (the push route is
 * idempotent).
 */
export async function syncPush(identityId: string, language: PortalLanguage): Promise<void> {
  if (
    !hasPushMark(identityId) ||
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted'
  )
    return;
  const reg = await portalRegistration();
  if (reg === null) return;
  const { key } = await apiFetch<{ key: string | null }>('/api/portal/push/key');
  if (key === null) return;
  await tellServer(await ensureSubscription(reg, key), language);
  syncs.dispatchEvent(new Event('synced'));
}
