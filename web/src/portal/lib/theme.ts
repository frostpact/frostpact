import { create } from 'zustand';

type Theme = 'light' | 'dark';

const initialTheme = (): Theme => {
  try {
    return localStorage.getItem('theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
};

/** The theme of the portal; the key `theme` is the one of the panel and of /theme-init.js (before the first paint). */
export const useTheme = create<{ theme: Theme; setTheme: (theme: Theme) => void }>((set) => ({
  theme: initialTheme(),
  setTheme: (theme) => {
    try {
      localStorage.setItem('theme', theme);
    } catch {
      // Storage blocked: the theme lasts until the tab closes.
    }
    document.documentElement.setAttribute('data-theme', theme);
    set({ theme });
  },
}));
