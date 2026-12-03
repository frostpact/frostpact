import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// The fonts from the bot itself, no CDN.
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import '@shared/styles/index.css';
import { followReducedMotion } from '@shared/lib/reducedMotion';
import App from '@admin/App';

followReducedMotion();

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
