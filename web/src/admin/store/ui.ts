import { create } from 'zustand';
import { withShallow } from '@shared/lib/shallow';
import { chooseTheme, initialTheme, onSystemTheme, type Theme } from '@shared/lib/theme';
import { useToasts, type ToastKind } from '@shared/lib/toasts';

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

const useUiStore = create<UiState>((set, get) => ({
  // The saved choice, else the theme of the system (followed below while the person has not chosen).
  theme: initialTheme(),
  toggleTheme: () => {
    const theme: Theme = get().theme === 'dark' ? 'light' : 'dark';
    chooseTheme(theme);
    set({ theme });
  },
  sidebarOpen: false,
  setSidebar: (v) => set({ sidebarOpen: v }),
  sidebarCollapsed: false,
  toggleCollapsed: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  paletteOpen: false,
  setPalette: (v) => set({ paletteOpen: v }),
}));

onSystemTheme((theme) => useUiStore.setState({ theme }));

/** The state of the interface only: the data come from the API through TanStack Query. */
export const useUi = withShallow(useUiStore);

/** A toast after an action; the server's notes go as warnings. */
export const feedback = (title: string, text?: string, kind: ToastKind = 'success') =>
  useToasts.getState().toast({ kind, title, text });
