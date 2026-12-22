import { postHandoff, storedToken } from './api';
import { isIos } from './install';
import { keepTrying, type Retrying } from './retry';

/**
 * Chez Apple, le stockage peut être vide sans que le joueur l'ait vidé.
 *
 * Safari l'efface après sept jours d'usage sans visite, et l'icône de l'écran
 * d'accueil ouvre un ZapZap qui a le sien, neuf. Le serveur pose donc un cookie
 * qui, lui, reste et suit (server/src/auth/handoff.ts) : avant de proposer un
 * nouveau compte, on lui demande s'il y en avait un.
 *
 * Ailleurs, rien n'efface le stockage tout seul, et l'application installée lit
 * celui du navigateur.
 */
export const mayHaveLostStorage = (): boolean => isIos() || navigator.vendor === 'Apple Computer, Inc.';

let offering: Retrying | null = null;
let watching = false;

/**
 * Que ce navigateur sache retrouver le compte présent.
 *
 * À chaque ouverture et à chaque retour dans la page : le serveur ne réécrit que
 * ce qui a vieilli ou changé de compte.
 */
export function rememberAccount(): void {
  if (!mayHaveLostStorage()) return;
  offering?.stop();
  offering = keepTrying(postHandoff, (status) => status !== null && status < 500);
  if (watching) return;
  watching = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && storedToken()) rememberAccount();
  });
}
