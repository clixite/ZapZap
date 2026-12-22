import { cardId, type GameAction, type GameState, type TransientEvent } from '@zapzap/shared';

/** Ce que la table annonce d'un coup, ou rien si l'action n'en est pas un. */
export function moveEvent(before: GameState, action: GameAction, after: GameState): TransientEvent | null {
  switch (action.type) {
    case 'DEAL':
      return { type: 'dealt', dealerId: action.playerId, handSize: action.handSize };
    case 'DISCARD': {
      const combo = after.round?.pendingDiscard?.combo;
      return combo ? { type: 'discarded', playerId: action.playerId, combo } : null;
    }
    case 'DRAW': {
      const { from, playerId } = action;
      if (from.source === 'stock') return { type: 'drew-stock', playerId };
      // La carte se lit dans l'état d'avant : ramassée, elle a quitté la défausse.
      const card = before.round?.lastDiscard?.combo.cards.find((c) => cardId(c) === from.cardId);
      return card ? { type: 'drew-discard', playerId, card } : { type: 'drew-stock', playerId };
    }
    case 'CALL_ZAP':
      return { type: 'zap-called', playerId: action.playerId, success: after.round?.zapCall?.success ?? false };
    default:
      return null;
  }
}
