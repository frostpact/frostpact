import { create } from 'zustand';
import { withShallow } from '@shared/lib/shallow';
import { useToasts, type ToastKind } from '@shared/lib/toasts';

type Theme = 'light' | 'dark';
interface UiState {
  theme: Theme;
  toggleTheme: () => void;
  sidebarOpen: boolean;
  setSidebar: (v: boolean) => void;
  sidebarCollapsed: boolean;
  toggleCollapsed: () => void;
  paletteOpen: boolean;
  setPalette: (v: boolean) => void;
}

const initialTheme = (): Theme => {
  try {
    return localStorage.getItem('theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
};

const useUiStore = create<UiState>((set, get) => ({
  theme: initialTheme(),
  toggleTheme: () => {
    const theme: Theme = get().theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem('theme', theme);
    } catch {
      // Storage blocked: the theme lasts until the tab closes.
    }
    document.documentElement.setAttribute('data-theme', theme);
    set({ theme });
  },
  sidebarOpen: false,
  setSidebar: (v) => set({ sidebarOpen: v }),
  sidebarCollapsed: false,
  toggleCollapsed: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  paletteOpen: false,
  setPalette: (v) => set({ paletteOpen: v }),
}));

/** The state of the interface only: the data come from the API through TanStack Query. */
export const useUi = withShallow(useUiStore);

/** A toast after an action; the server's notes go as warnings. */
export const feedback = (title: string, text?: string, kind: ToastKind = 'success') =>
  useToasts.getState().toast({ kind, title, text });
