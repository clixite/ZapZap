import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initAudio } from './audio';
import { ErrorBoundary } from './components/ErrorBoundary';
import { initI18n } from './i18n';
import { watchInput } from './inputMode';
import { initInstall } from './install';
import { initPwa } from './pwa';
import './styles/index.css';

const translated = initI18n();
initPwa();
// Avant le premier rendu : `beforeinstallprompt` part très tôt et ne se
// rejoue pas — un écouteur posé après coup ne l'entend jamais.
initInstall();
watchInput();
initAudio();

/*
 * On attend la traduction pour afficher quoi que ce soit, mais pas longtemps.
 *
 * Douze langues sur treize voyaient d'abord l'accueil en français, puis dans la
 * leur. Le plafond vaut pour un réseau qui traîne : mieux vaut alors un écran en
 * français, qui se traduira en arrivant, que pas d'écran du tout.
 */
const PATIENCE_MS = 800;
void Promise.race([translated, new Promise((done) => setTimeout(done, PATIENCE_MS))]).then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  ),
);
