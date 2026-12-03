import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// The fonts from the bot itself, no CDN.
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import '@shared/styles/index.css';
import { followReducedMotion } from '@shared/lib/reducedMotion';
import { applyTheme, onSystemTheme } from '@shared/lib/theme';
import App from '@admin/App';

followReducedMotion();
// The theme of the system, while the person has not chosen one: also on the pages without the shell (Sign in).
onSystemTheme(applyTheme);

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
