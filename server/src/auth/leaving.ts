import type { ActiveGame } from '@zapzap/shared';
import type { UsersRepo } from '../db/users.repo';

/** Les tables d'un joueur, là où elles vivent : en mémoire. */
export type GamesOf = (userId: string) => Pick<ActiveGame, 'phase'>[];

/** Ce qu'un joueur quitte en ouvrant un autre compte sur son appareil, par un code ou par un lien. */
export const leaving = (users: UsersRepo, gamesOf: GamesOf, userId: string) => ({
  games: users.getStats(userId).gamesPlayed,
  playing: gamesOf(userId).some((game) => game.phase !== 'lobby'),
});
