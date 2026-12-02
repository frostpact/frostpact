import type { StoreApi, UseBoundStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

/**
 * Wraps a zustand store so that EVERY selector is compared shallowly.
 * So `useData(s => s.items.filter(...))` or `useUi(s => ({ a: s.a, b: s.b }))` cause no render loop.
 */
export function withShallow<S>(store: UseBoundStore<StoreApi<S>>) {
  function useStore(): S;
  function useStore<T>(selector: (s: S) => T): T;
  function useStore<T>(selector?: (s: S) => T) {
    const sel = (selector ?? ((s: S) => s)) as (s: S) => T;
    return store(useShallow(sel));
  }
  return Object.assign(useStore, {
    getState: store.getState,
    setState: store.setState,
    subscribe: store.subscribe,
  });
}
