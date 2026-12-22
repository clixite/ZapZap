import type { RoomManager } from '../rooms/RoomManager';
import { turnMessage } from './messages';
import type { Compose } from './push';

/**
 * À l'échéance d'un rappel : quelle table attend encore ce joueur ?
 *
 * Relu au dernier moment plutôt que retenu : en un quart d'heure, il a pu jouer,
 * la table se fermer, ou une autre se mettre à l'attendre. S'il a l'une de ces
 * tables sous les yeux, il sait — mêmes règles que pour la première
 * notification, voir Room.notifyAwaitedPlayer.
 */
export function stillAwaited(rooms: RoomManager | null, playerId: string): Compose | null {
  for (const game of rooms?.gamesOf(playerId) ?? []) {
    if (!game.myTurn || game.pace !== 'async') continue;
    const me = rooms?.get(game.code)?.state.players.find((p) => p.id === playerId);
    if (!me || me.away) continue;
    return me.connected ? null : (locale) => turnMessage(locale, game.code, game.playersCount - 1);
  }
  return null;
}

/** Le nombre de tables qui attendent ce joueur, pour la pastille de l'icône. */
export function waitingTables(rooms: RoomManager | null, playerId: string): number {
  return (rooms?.gamesOf(playerId) ?? []).filter((game) => game.myTurn && game.pace === 'async').length;
}
