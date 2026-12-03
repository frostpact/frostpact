export type Theme = 'light' | 'dark';

/** The key of the choice, the same for the panel, the portal and /theme-init.js. */
const KEY = 'theme';
const DARK = '(prefers-color-scheme: dark)';

/** The theme the person chose, or null when they never chose one (or the storage is blocked). */
export function savedTheme(): Theme | null {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'dark' || saved === 'light' ? saved : null;
  } catch {
    return null;
  }
}

/** The theme of the system; light where there is no window (the tests in Node). */
export function systemTheme(): Theme {
  return typeof matchMedia === 'function' && matchMedia(DARK).matches ? 'dark' : 'light';
}

/** The theme a page starts with, as /theme-init.js decides it before the first paint: the choice, else the system's. */
export function initialTheme(): Theme {
  return savedTheme() ?? systemTheme();
}

/** Puts the theme on the page: the CSS of the dark theme hangs on data-theme. */
export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme);
}

/** An explicit choice: saved, it wins over the system from now on. */
export function chooseTheme(theme: Theme): void {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Storage blocked: the theme lasts until the tab closes.
  }
  applyTheme(theme);
}

/** Calls `listener` with the theme of the system when it changes, as long as the person has not chosen one. */
export function onSystemTheme(listener: (theme: Theme) => void): void {
  if (typeof matchMedia !== 'function') return;
  matchMedia(DARK).addEventListener('change', (e) => {
    if (savedTheme() === null) listener(e.matches ? 'dark' : 'light');
  });
}
