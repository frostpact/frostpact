// The theme before the first paint (the CSP allows no inline script): the choice saved by the panel or the portal,
// else the theme of the system. The same rule as initialTheme in src/shared/lib/theme.ts. A block: no global name.
{
  let saved = null;
  try {
    saved = localStorage.getItem('theme');
  } catch {
    // Private mode or storage blocked: the theme of the system.
  }
  if (saved === 'dark' || (saved !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
}
