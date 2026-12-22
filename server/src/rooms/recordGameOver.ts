import { createHash } from 'node:crypto';
import { amongStrangers, isBotId, type GameState } from '@zapzap/shared';
import type { UsersRepo } from '../db/users.repo';
import type { Room } from './Room';

/**
 * L'identifiant d'une partie, le même à chaque fois qu'on le demande.
 *
 * Tiré de ce que l'état porte déjà et que rien d'autre ne partage — la graine
 * du paquet — plutôt que d'un champ de plus : les parties déjà commencées en
 * ont un, et il survit à un redémarrage. Le condensat ne laisse pas remonter à
 * la graine, qui décide de toutes les mains.
 */
export function gameIdOf(state: GameState): string {
  return createHash('sha256').update(`${state.code}:${state.createdAt}:${state.seed}`).digest('hex').slice(0, 32);
}

/**
 * Fin de partie : chaque humain repart avec sa ligne d'historique et ses
 * statistiques. Les robots ne comptent pas — personne ne consulte le palmarès
 * de Volt. À égalité, chaque premier gagne ; un robot au même score ne retire
 * rien à personne.
 */
export function recordGameOver(
  users: UsersRepo,
  room: Pick<Room, 'state' | 'zapStats' | 'bestRounds'>,
): void {
  const state = room.state;
  const gameId = gameIdOf(state);
  const playedAt = Date.now();
  const ranked = [...state.players].sort(
    (a, b) => (a.finishRank ?? 99) - (b.finishRank ?? 99) || a.totalScore - b.totalScore,
  );
  const standings = ranked.map((p) => ({
    pseudo: p.pseudo,
    avatar: p.avatar,
    score: p.totalScore,
    ...(p.deleted && { deleted: true }),
  }));

  for (const player of state.players) {
    if (isBotId(player.id) || !users.get(player.id)) continue;
    const line = ranked.indexOf(player);
    const rank = player.finishRank ?? line + 1;
    const zaps = room.zapStats[player.id] ?? { called: 0, won: 0 };
    users.recordGameResult(player.id, rank === 1, zaps.called, zaps.won, room.bestRounds[player.id] ?? 0);
    const entry = {
      code: state.code,
      playedAt,
      playersCount: state.players.length,
      myScore: player.totalScore,
      myRank: rank,
      won: rank === 1,
      standings,
    };
    users.addHistoryEntry(player.id, entry, gameId, line, amongStrangers(state));
  }
}
