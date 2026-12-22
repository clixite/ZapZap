import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

/**
 * Le même navigateur partout : Chromium complet, jamais `chromium_headless_shell`.
 *
 * Sans indication, Playwright lance la version allégée. `Notification.permission`
 * y vaut toujours « denied » : l'application affiche alors « bloquées », et le
 * réglage des notifications que la suite cherche n'existe pas. C'était une des
 * deux raisons pour lesquelles la CI échouait là où un poste de travail passait.
 *
 * On désigne donc l'exécutable : celui que `npx playwright install chromium`
 * pose, sinon le Chromium déjà présent dans le dossier des navigateurs.
 */
export function launchBrowser(options = {}) {
  const candidates = [chromium.executablePath()];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) candidates.push(join(process.env.PLAYWRIGHT_BROWSERS_PATH, 'chromium'));
  const executablePath = candidates.find((path) => existsSync(path));
  if (!executablePath) {
    throw new Error(`Chromium est introuvable (${candidates.join(', ')}). Lancez : npx playwright install chromium`);
  }
  return chromium.launch({ ...options, executablePath });
}
