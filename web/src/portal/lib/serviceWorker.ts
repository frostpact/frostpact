/** What the portal needs of the window to register its service worker: a parameter, so a test hands a fake one. */
export interface WorkerHost {
  addEventListener(type: 'load', listener: () => void): void;
  navigator: { serviceWorker?: { register(url: string, options: { scope: string }): Promise<unknown> } };
}

/**
 * The service worker of the portal, once the page has loaded, so it does not compete with the first
 * paint. A browser that refuses it (private mode, storage blocked) keeps the portal as it is, with no unhandled rejection.
 * The address carries the name of the installation: the worker cannot read the page, and names its fallback notification
 * with it.
 */
export function registerPortalWorker(host: WorkerHost, brand: string): void {
  const sw = host.navigator.serviceWorker;
  if (!sw) return;
  host.addEventListener('load', () => {
    sw.register(`/portal/sw.js?brand=${encodeURIComponent(brand)}`, { scope: '/portal/' }).catch(
      () => undefined,
    );
  });
}
