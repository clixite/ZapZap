import { isBotId, type GameState, type Player } from '@zapzap/shared';

/*
 * Qui la table attend, et qui joue à sa place.
 *
 * Rien ici n'agit : ces fonctions lisent la partie et répondent. `Room` décide
 * quoi en faire.
 */

/** Ceux dont la coupure est trop récente pour les compter absents. */
interface Graces {
  has(playerId: string): boolean;
}

/**
 * Le joueur attendu, et à quel titre.
 *
 * En phase de donne c'est le donneur, sinon c'est celui dont c'est le tour.
 * `null` quand la table n'attend personne — salon, décompte, fin de partie.
 */
export function pendingPlayer(state: GameState): Player | null {
  const round = state.round;
  if (!round) return null;
  if (state.phase === 'dealing') {
    return state.players.find((p) => p.seat === round.dealerSeat) ?? null;
  }
  if (state.phase !== 'playing') return null;
  return state.players.find((p) => p.seat === round.currentSeat) ?? null;
}

/** Identifie le tour en cours : change dès que la main passe ou que l'étape avance. */
export function turnKey(state: GameState): string | null {
  const pending = pendingPlayer(state);
  if (!pending) return null;
  const round = state.round!;
  return `${state.phase}:${round.roundIndex}:${pending.id}:${round.turnStep}:${round.turnsPlayed}`;
}

/** Un humain encore en jeu et qui tient sa place : la partie peut l'attendre. */
export function isAwake(player: Player): boolean {
  return !isBotId(player.id) && !player.eliminated && !player.away;
}

/** Un humain connecté, ou coupé depuis trop peu de temps pour le compter absent. */
export function isAround(player: Player, graces: Graces): boolean {
  if (isBotId(player.id) || player.forfeited) return false;
  return player.connected || graces.has(player.id);
}

/** Un humain a la table sous les yeux. Celui qui a abandonné est parti pour de bon. */
export function isWatched(state: GameState): boolean {
  return state.players.some((p) => !isBotId(p.id) && !p.forfeited && p.connected);
}

/**
 * Qui laisse la machine jouer : les robots, les joueurs en pause, les absents.
 *
 * Le remplaçant d'un joueur en pause est le même robot que les adversaires
 * artificiels — il compte les cartes des autres, il ne les voit pas. Ce n'est
 * donc pas un avantage : c'est exactement ce que la table sait déjà.
 */
export function playsItself(state: GameState, player: Player, graces: Graces): boolean {
  return isBotId(player.id) || player.away || isAbsent(state, player, graces);
}

/**
 * En direct, coupé et pas revenu dans les temps : un robot tient le siège.
 *
 * L'absence se **déduit** de la connexion, elle ne s'enregistre pas à côté de
 * la pause. L'une est subie, l'autre choisie : se reconnecter met fin à la
 * première d'elle-même et ne peut pas annuler la seconde par accident.
 *
 * En asynchrone il n'y a pas d'absent — n'avoir l'application ouverte que de
 * temps en temps est le principe du mode, et personne n'y est remplacé.
 */
function isAbsent(state: GameState, player: Player, graces: Graces): boolean {
  return state.pace !== 'async' && !isBotId(player.id) && !isAround(player, graces);
}

/**
 * Le tour en cours a-t-il une limite de temps ?
 *
 * Uniquement en temps réel, et jamais pour un robot : en asynchrone personne
 * n'est joué à sa place, c'est tout l'intérêt du mode, et un robot a son
 * propre délai.
 *
 * Et seulement si un **autre** humain attend. Le minuteur protège la table,
 * pas l'horloge : seul face à des robots, on peut répondre à la porte et
 * retrouver son tour. Un joueur en pause ou absent n'attend pas — un robot
 * tient son siège — et il fait repartir le minuteur en revenant.
 */
export function isTurnTimed(state: GameState, graces: Graces): boolean {
  const pending = pendingPlayer(state);
  if (!pending || state.pace === 'async' || isBotId(pending.id)) return false;
  return state.players.some((p) => p.id !== pending.id && isAwake(p) && isAround(p, graces));
}

/**
 * Qui doit relancer la manche suivante, quand personne ne le fait.
 *
 * Le décompte de manche n'attend **personne** au sens du tour : ni donneur ni
 * joueur actif. `pendingPlayer` y rend donc `null`, et ni le robot ni le
 * minuteur ne s'armaient. Or en temps réel, seul l'hôte peut relancer : dès
 * qu'il se met en pause, la table restait figée sur l'écran des scores, sans
 * aucune issue, jusqu'à ce qu'elle expire. Se mettre en pause revenait à
 * arrêter la partie de tout le monde — l'exact contraire de ce que la pause
 * promet, puisqu'un robot est censé jouer à votre place.
 *
 * Rend le joueur au nom duquel le serveur doit relancer, ou `null` quand un
 * humain est en mesure de le faire lui-même — c'est alors à lui de donner le
 * rythme, et la table lit ses scores tant qu'elle veut.
 */
export function scoringAdvancer(state: GameState, graces: Graces): Player | null {
  if (state.phase !== 'round-scoring') return null;

  if (state.pace === 'async') {
    // Chacun peut relancer : la table n'est bloquée que si plus personne
    // n'est en mesure de le faire.
    if (state.players.some((p) => isAwake(p))) return null;
    return state.players.find((p) => !p.eliminated) ?? null;
  }

  // En direct, la barre est à l'hôte, et à lui seul.
  const host = state.players.find((p) => p.id === state.hostId);
  if (!host) return null;
  if (playsItself(state, host, graces) || host.eliminated) return host;
  // Un hôte coupé est aussi absent qu'un hôte en pause, tant qu'il reste
  // quelqu'un devant les scores. S'il est seul, rien ne presse : la table
  // l'attend, et il retrouve son décompte au lieu d'une manche entamée.
  return !host.connected && isWatched(state) ? host : null;
}

/** Est-ce au serveur de faire avancer la table, et non à un humain qui est là ? */
export function awaitsServer(state: GameState, graces: Graces): boolean {
  const { phase, players, hostId } = state;
  if (phase === 'lobby' || phase === 'game-over') return false;
  if (isTurnTimed(state, graces)) return true; // son temps est écoulé depuis longtemps
  const expected = phase === 'round-scoring' ? players.find((p) => p.id === hostId) : pendingPlayer(state);
  return !expected || !isAwake(expected) || !expected.connected;
}

/**
 * Plus personne pour qui jouer.
 *
 * Au redémarrage du serveur, chaque table asynchrone dont le joueur attendu
 * est en pause reprenait sa partie toute seule, à un coup par 800 ms, vers
 * zéro socket — et comme chaque coup rafraîchit `updatedAt`, le balayage ne
 * la fermait jamais. Trente tables restaurées, c'était plusieurs minutes de
 * processeur et de disque après chaque bascule de conteneur.
 *
 * L'absence de spectateur ne suffit pourtant pas à s'arrêter : une table
 * asynchrone est vide par nature. Tant qu'un humain tient sa place, les robots
 * finissent leurs tours — quelques coups, pas davantage, puisque la chaîne
 * s'arrête sur lui et le fait prévenir. S'arrêter avant, c'était laisser la
 * partie en suspens sur un robot que personne n'attendait plus.
 *
 * En temps réel on continue le temps de la grâce : la table est vide parce que
 * quelqu'un a perdu sa connexion trente secondes, et elle doit tourner pour
 * lui. Au-delà, tout le monde est parti. Continuer reviendrait à finir la
 * partie entre robots et à inscrire une défaite à des joueurs absents ; elle
 * attend plutôt le premier qui revient, ou le balayage.
 */
export function isDormant(state: GameState, graces: Graces): boolean {
  if (state.pace !== 'async') return !state.players.some((p) => isAround(p, graces));
  return !isWatched(state) && !state.players.some((p) => isAwake(p));
}
