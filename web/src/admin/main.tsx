import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// The fonts from the bot itself, no CDN.
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import '@shared/styles/index.css';
import App from '@admin/App';

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
