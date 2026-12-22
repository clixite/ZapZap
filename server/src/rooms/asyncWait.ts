import type { GameState } from '@zapzap/shared';
import { config } from '../config';
import { isAwake, pendingPlayer, turnKey } from './whoseTurn';

/** Une attente sans minuteur : la clé dit laquelle, pour que son début ne bouge pas. */
export interface Awaiting {
  key: string;
  since: number;
  /** Le dernier délai déjà accordé à un joueur présent. Voir `LAST_CALL_MS`. */
  lastCall?: number;
  /** On l'a prévenu qu'il allait être exclu. Voir `warnOverdue`. */
  warned?: boolean;
}

type Waiting = GameState & { awaiting?: Awaiting };

/**
 * Note depuis quand la table attend quelqu'un.
 *
 * La date est enregistrée avec la partie : un déploiement ne la remet pas à
 * zéro. Une partie d'avant n'en a pas, son attente commence quand on la
 * relit. Chaque coup change la clé, donc la date ; une connexion, non. Une
 * pause l'efface — un robot tient le siège, on n'attend plus personne — et le
 * retour rend un délai entier.
 */
export function trackWait(state: Waiting): void {
  const key = waitKey(state);
  if (key === (state.awaiting?.key ?? null)) return;
  if (key) state.awaiting = { key, since: Date.now() };
  else delete state.awaiting;
}

/** L'attente en cours, ou `null` si la table n'attend pas un humain à son heure. */
function waitKey(state: Waiting): string | null {
  if (state.pace !== 'async') return null;
  if (state.phase === 'round-scoring') {
    // On n'y attend personne en particulier : chacun peut relancer.
    return state.players.some((p) => isAwake(p)) ? `scoring:${state.roundIndex}` : null;
  }
  const pending = pendingPlayer(state);
  return pending && isAwake(pending) ? turnKey(state) : null;
}

export function waitDeadline(state: Waiting, notBefore: number): number | null {
  const { awaiting } = state;
  if (!awaiting) return null;
  return Math.max(awaiting.since + config.asyncTurnLimitMs, awaiting.lastCall ?? 0, notBefore);
}
