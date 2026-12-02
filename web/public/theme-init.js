// The theme before the first paint (the CSP allows no inline script): the choice saved by the panel.
try {
  if (localStorage.getItem('theme') === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
} catch {
  // Private mode or storage blocked: the light theme.
}
