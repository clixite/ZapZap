import { postHandoff, storedToken } from './api';
import { isInstalled, isIos } from './install';
import { keepTrying, type Retrying } from './retry';

/**
 * Safari et l'application installée ne partagent rien.
 *
 * Chez Apple, l'icône de l'écran d'accueil ouvre un ZapZap au stockage vide : le
 * compte joué dans Safari n'y est pas. Seuls les cookies sont copiés, à
 * l'installation. Safari en tient donc un prêt (server/src/auth/handoff.ts), que
 * l'application échange contre le compte à sa première ouverture.
 *
 * Android n'a rien de tout cela à faire : Chrome et l'application installée
 * lisent le même stockage.
 */
const storageSplits = (): boolean => isIos() || navigator.vendor === 'Apple Computer, Inc.';

/** L'application installée, sans compte : il y en a peut-être un à reprendre. */
export const expectsHandoff = (): boolean => storageSplits() && isInstalled();

/**
 * iOS ne copie les cookies que depuis sa version 17.2.
 *
 * Un iPad se présente comme un Mac et tait sa version : on le suppose à jour.
 */
export function cookiesFollowInstall(): boolean {
  const [, major, minor] = /OS (\d+)_(\d+)(?:_\d+)? like Mac/.exec(navigator.userAgent) ?? [];
  return !major || Number(major) > 17 || (Number(major) === 17 && Number(minor) >= 2);
}

let offering: Retrying | null = null;
let watching = false;

/**
 * Tenir le passage prêt, au nom du compte présent.
 *
 * Rien ne prévient que le joueur est en train d'installer. On s'en occupe donc à
 * chaque ouverture et à chaque retour dans la page ; le serveur ne refait que ce
 * qui a servi ou vieilli.
 */
export function offerHandoff(): void {
  if (!storageSplits() || isInstalled()) return;
  offering?.stop();
  offering = keepTrying(postHandoff, (status) => status !== null && status < 500);
  if (watching) return;
  watching = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && storedToken()) offerHandoff();
  });
}
