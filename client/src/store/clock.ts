import type { GameView } from '@zapzap/shared';

/**
 * L'heure du serveur, rapportée à celle du téléphone.
 *
 * La fin du tour arrive en heure du serveur, et le compte à rebours la comparait
 * à l'horloge du téléphone : trente secondes d'écart, et le joueur se croyait
 * pressé dès le début de son tour — ou découvrait qu'on avait joué pour lui
 * alors que sa jauge était pleine.
 *
 * Chaque vue qui porte une échéance dit donc aussi quand elle est partie. On en
 * déduit l'écart, et toute l'application continue de compter avec `Date.now()`.
 */

/** De combien le serveur est en avance sur nous, au mieux de ce qu'on a observé. */
let ahead: number | null = null;

/** Une vue plus fraîche corrige l'écart au-delà de ça ; en deçà, c'est du bruit. */
const NOISE_MS = 100;
/** Et une vue très en retard sur l'estimation : l'horloge du téléphone a été réglée. */
const RESET_MS = 3000;

export function onPhoneClock(view: GameView, now = Date.now()): GameView {
  // Un serveur d'avant n'envoie pas l'heure : l'échéance vaut ce qu'elle valait.
  if (view.turnDeadline == null || view.serverTime === undefined) return view;
  /*
   * Le trajet retarde la vue, donc diminue toujours l'écart mesuré : le plus
   * grand est le plus juste. On ne suit pas ses frémissements — une échéance qui
   * bouge de dix millisecondes ferait repartir la jauge de zéro à chaque coup.
   */
  const seen = view.serverTime - now;
  if (ahead === null || seen > ahead + NOISE_MS || seen < ahead - RESET_MS) ahead = seen;
  return { ...view, turnDeadline: view.turnDeadline - ahead };
}
