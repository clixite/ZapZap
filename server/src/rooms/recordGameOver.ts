import { isBotId } from '@zapzap/shared';
import type { UsersRepo } from '../db/users.repo';
import type { Room } from './Room';

/**
 * Fin de partie : chaque humain repart avec sa ligne d'historique et ses
 * statistiques. Les robots ne comptent pas — personne ne consulte le palmarès
 * de Volt.
 */
export function recordGameOver(
  users: UsersRepo,
  room: Pick<Room, 'state' | 'zapStats' | 'bestRounds'>,
): void {
  const state = room.state;
  const playedAt = Date.now();
  const ranked = [...state.players].sort(
    (a, b) => (a.finishRank ?? 99) - (b.finishRank ?? 99) || a.totalScore - b.totalScore,
  );
  const standings = ranked.map((p) => ({ pseudo: p.pseudo, avatar: p.avatar, score: p.totalScore }));

  for (const player of state.players) {
    if (isBotId(player.id) || !users.get(player.id)) continue;
    const rank = player.finishRank ?? ranked.findIndex((p) => p.id === player.id) + 1;
    const zaps = room.zapStats[player.id] ?? { called: 0, won: 0 };
    users.recordGameResult(player.id, rank === 1, zaps.called, zaps.won, room.bestRounds[player.id] ?? 0);
    users.addHistoryEntry(player.id, {
      code: state.code,
      playedAt,
      playersCount: state.players.length,
      myScore: player.totalScore,
      myRank: rank,
      won: rank === 1,
      standings,
    });
  }
}
