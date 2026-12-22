import type { GameView, TransientEvent } from '@zapzap/shared';
import { t } from './i18n';

/**
 * Celui qui a supprimé son compte garde son siège et ses points, pas son nom.
 *
 * Le serveur n'envoie qu'un tiret : il ne sait pas dans quelle langue on le
 * lira. On écrit donc le mot ici, à l'arrivée, plutôt que dans chacun des
 * écrans qui affichent un pseudo — le premier oublié montrerait le tiret.
 */
export function shownPseudo({ pseudo, deleted }: { pseudo: string; deleted?: boolean }): string {
  return deleted ? t().table.deletedPlayer : pseudo;
}

export function nameDeletedPlayers(view: GameView): GameView {
  if (!view.players.some((p) => p.deleted)) return view;
  return { ...view, players: view.players.map((p) => ({ ...p, pseudo: shownPseudo(p) })) };
}

/** Son départ s'annonce après la vue qui l'a déjà renommé : c'est elle qui sait. */
export function nameLeaver(event: TransientEvent, view: GameView | null): TransientEvent {
  if (event.type !== 'player-left') return event;
  const seat = view?.players.find((p) => p.id === event.playerId);
  return seat?.deleted ? { ...event, pseudo: seat.pseudo } : event;
}
