import { describe, expect, it, vi } from 'vitest';
import { registerPortalWorker } from '@portal/lib/serviceWorker';

describe('registerPortalWorker', () => {
  it('registers after the load, and a refusal of the browser ends quietly', async () => {
    let load: () => void = () => undefined;
    const register = vi.fn(() => Promise.reject(new Error('SecurityError')));
    registerPortalWorker(
      {
        addEventListener: (_type, listener) => {
          load = listener;
        },
        navigator: { serviceWorker: { register } },
      },
      'Frostpact',
    );
    expect(register).not.toHaveBeenCalled();
    load();
    expect(register).toHaveBeenCalledWith('/portal/sw.js?brand=Frostpact', { scope: '/portal/' });
    // An unhandled rejection would fail the run here.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('does nothing in a browser without service workers', () => {
    const addEventListener = vi.fn();
    registerPortalWorker({ addEventListener, navigator: {} }, 'Frostpact');
    expect(addEventListener).not.toHaveBeenCalled();
  });

  it('escapes the name of the installation in the address of the worker', () => {
    let load: () => void = () => undefined;
    const register = vi.fn(() => Promise.resolve());
    registerPortalWorker(
      {
        addEventListener: (_type, listener) => {
          load = listener;
        },
        navigator: { serviceWorker: { register } },
      },
      'Ice & Fire',
    );
    load();
    expect(register).toHaveBeenCalledWith('/portal/sw.js?brand=Ice%20%26%20Fire', { scope: '/portal/' });
  });
});
