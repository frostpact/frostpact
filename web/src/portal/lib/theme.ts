import { create } from 'zustand';
import { chooseTheme, initialTheme, onSystemTheme, type Theme } from '@shared/lib/theme';

/**
 * The theme of the portal: the choice saved under the key `theme` (the one of the panel and of /theme-init.js), else
 * the theme of the system, which it follows while the member has not chosen.
 */
export const useTheme = create<{ theme: Theme; setTheme: (theme: Theme) => void }>((set) => ({
  theme: initialTheme(),
  setTheme: (theme) => {
    chooseTheme(theme);
    set({ theme });
  },
}));

onSystemTheme((theme) => useTheme.setState({ theme }));
