import {
  botMove,
  defaultDealChoice,
  defaultDiscard,
  defaultDraw,
  isBotId,
  type GameAction,
  type GameState,
} from '@zapzap/shared';
import { dealChoicesFor } from '../sockets/views';

/** Ce que joue un robot, à son propre siège ou à celui d'un humain qu'il remplace. */
export function botAction(state: GameState, playerId: string): GameAction | null {
  const move = botMove(state, playerId, { announce: isBotId(playerId) });
  switch (move?.kind) {
    case 'deal':
      return { type: 'DEAL', playerId, handSize: move.handSize };
    case 'zap':
      return { type: 'CALL_ZAP', playerId };
    case 'discard':
      return { type: 'DISCARD', playerId, cardIds: move.cardIds };
    case 'draw':
      return { type: 'DRAW', playerId, from: move.from };
    default:
      return null;
  }
}

/**
 * Le coup d'un joueur dont le temps est écoulé, le plus neutre possible.
 *
 * Jamais le meilleur — un joueur absent ne doit ni être avantagé, ni voir sa
 * partie sabotée. Surtout, on n'annonce jamais à sa place : une annonce est un
 * pari, elle appartient au joueur.
 */
export function neutralAction(state: GameState, playerId: string): GameAction | null {
  if (state.phase === 'dealing') {
    const choices = dealChoicesFor(state);
    const handSize = choices.includes(defaultDealChoice()) ? defaultDealChoice() : choices[0];
    return { type: 'DEAL', playerId, handSize };
  }
  if (state.phase !== 'playing') return null;
  return state.round!.turnStep === 'discard'
    ? { type: 'DISCARD', playerId, cardIds: defaultDiscard(state, playerId) }
    : { type: 'DRAW', playerId, from: defaultDraw(state) };
}

/** Le coup le plus bête qui soit légal, quand le robot a échoué. */
export function rescueAction(state: GameState, playerId: string): GameAction | null {
  if (state.phase === 'dealing') return { type: 'DEAL', playerId, handSize: defaultDealChoice() };
  const { round } = state;
  if (!round) return null;
  if (round.turnStep === 'draw') return { type: 'DRAW', playerId, from: defaultDraw(state) };
  // Une main vide au moment de défausser n'existe pas dans les règles — mais si
  // l'état y arrive quand même, mieux vaut ne rien poser que planter une seconde
  // fois sur le chemin de secours.
  if ((round.hands[playerId] ?? []).length === 0) return null;
  return { type: 'DISCARD', playerId, cardIds: defaultDiscard(state, playerId) };
}
