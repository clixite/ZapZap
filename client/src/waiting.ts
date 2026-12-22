import type { ActiveGame } from '@zapzap/shared';

/**
 * Ce que le téléphone dit des tables qui attendent, tenu d'accord avec le jeu.
 *
 * Le service worker montre une notification par table (public/push-sw.js) et
 * pose une pastille sur l'icône. Une fois la table ouverte ou le tour joué, elles
 * mentent : c'est la page qui les retire. Sur un autre appareil elles restent
 * jusqu'à la prochaine ouverture — un message qui ne montre rien coûte
 * l'abonnement chez Apple, on ne peut donc pas en envoyer un pour ranger.
 *
 * Tout échoue en silence : ni les notifications ni la pastille n'existent partout.
 */

/** Vrai si quelque chose, ici, est à tenir à jour. */
export function hasSomethingToKeep(): boolean {
  return 'setAppBadge' in navigator || (typeof Notification !== 'undefined' && Notification.permission === 'granted');
}

async function closeCalls(isOver: (code: string) => boolean): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    for (const shown of (await registration?.getNotifications?.()) ?? []) {
      const [, code] = /^\/table\/(\w+)$/.exec((shown.data as { url?: string } | null)?.url ?? '') ?? [];
      if (code && isOver(code)) shown.close();
    }
  } catch {
    /* navigateur qui refuse : elles se ferment d'un geste */
  }
}

/** On a cette table sous les yeux : elle n'a plus à appeler. */
export function tableSeen(code: string): Promise<void> {
  return closeCalls((other) => other === code.toUpperCase());
}

/** Accorde les notifications et la pastille avec mes parties en cours, telles que le serveur vient de les dire. */
export async function keepWaiting(games: ActiveGame[]): Promise<void> {
  // Au décompte personne n'est attendu en particulier, mais la table a pu appeler.
  const calling = new Set(games.filter((game) => game.myTurn || game.phase === 'round-scoring').map((game) => game.code));
  await closeCalls((code) => !calling.has(code));
  try {
    await navigator.setAppBadge?.(games.filter((game) => game.myTurn && game.pace === 'async').length);
  } catch {
    /* pastille refusée : le nombre se lit à l'accueil */
  }
}
