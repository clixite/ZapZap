import { HIDDEN_AVATAR, type GameView, type HiddenName, type Player, type TransientEvent } from '@zapzap/shared';
import { t } from './i18n';

/**
 * Les noms qu'on n'écrit pas tels quels.
 *
 * Celui qui a supprimé son compte garde son siège et ses points, pas son nom ;
 * celui qu'on a masqué garde tout, mais on ne veut plus le voir. Dans les deux
 * cas on écrit le mot neutre ici, à l'arrivée, plutôt que dans chacun des écrans
 * qui affichent un pseudo — le premier oublié montrerait le vrai, ou un tiret.
 *
 * Le serveur envoie la même partie à toute la table : lui faire neutraliser les
 * noms pour chacun reviendrait à refaire la vue autant de fois qu'il y a de
 * joueurs. La liste des masqués n'arrive qu'une fois, et c'est le téléphone qui
 * l'applique.
 */
export function shownPseudo({ pseudo, deleted, hidden }: { pseudo: string; deleted?: boolean } & HiddenName): string {
  if (deleted) return t().table.deletedPlayer;
  return hidden ? t().parcours.hiddenPlayer : pseudo;
}

export function neutralView(view: GameView, hidden: ReadonlySet<string>): GameView {
  // Dans l'ordre où on les a masqués : en masquer un de plus ne renomme pas les précédents.
  const here = [...hidden].filter((id) => view.players.some((p) => p.id === id && !p.deleted));
  if (here.length === 0 && !view.players.some((p) => p.deleted)) return view;

  const neutral = (player: Player): Player => {
    const rank = here.indexOf(player.id);
    if (rank < 0) return player.deleted ? { ...player, pseudo: shownPseudo(player) } : player;
    const word = shownPseudo({ pseudo: '', hidden: true });
    // Deux masqués à la même table doivent se distinguer : on joue contre eux.
    return { ...player, pseudo: rank === 0 ? word : `${word} ${rank + 1}`, avatar: HIDDEN_AVATAR, photo: null };
  };
  return { ...view, players: view.players.map(neutral) };
}

/**
 * Un événement, avec le nom que l'écran connaît ; `null` s'il ne doit pas se voir.
 *
 * Un départ s'annonce après la vue qui a déjà renommé le joueur : c'est elle qui sait.
 */
export function neutralEvent(
  event: TransientEvent,
  view: GameView | null,
  hidden: ReadonlySet<string>,
): TransientEvent | null {
  // Une réaction ne dit rien du jeu : c'est le moyen le plus simple d'embêter quelqu'un.
  if (event.type === 'emote') return hidden.has(event.playerId) ? null : event;
  if (event.type !== 'player-joined' && event.type !== 'player-left' && event.type !== 'player-expelled') return event;
  const seat = view?.players.find((p) => p.id === event.playerId);
  if (seat && (seat.deleted || hidden.has(seat.id))) return { ...event, pseudo: seat.pseudo };
  return hidden.has(event.playerId) ? { ...event, pseudo: shownPseudo({ ...event, hidden: true }) } : event;
}
