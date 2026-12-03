import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// The fonts from the bot itself, no CDN.
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import '@shared/styles/index.css';
import { configureClient } from '@shared/api/client';
import { brand } from '@shared/lib/brand';
import { followReducedMotion } from '@shared/lib/reducedMotion';
import { applyTheme, onSystemTheme } from '@shared/lib/theme';
import App from './App';
import { firstLanguage, setLanguage } from './i18n';
import { registerPortalWorker } from './lib/serviceWorker';
import { takeLinkCode } from './lib/signIn';

// A change of the portal carries X-Portal, not the header of the panel.
configureClient({ csrfHeader: 'X-Portal' });
followReducedMotion();
// The theme of the system, while the member has not chosen one (the switch of the theme is on the Profile page).
onSystemTheme(applyTheme);
// <html lang> follows the language from the first paint (the browser's, until /me says otherwise); a language other
// than English is a chunk of its own, and the router shows the Splash until it is here.
void setLanguage(firstLanguage);

// The code of a personal link leaves the address bar before anything else loads (a screenshot must not show it).
if (window.location.pathname === '/portal/link') takeLinkCode(window);

// The app shell is cached by the service worker (production only: in development it would hide changes).
if (import.meta.env.PROD) registerPortalWorker(window, brand());

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
