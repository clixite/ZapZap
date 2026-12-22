import { ELIMINATION_SCORE, isEliminated, type Card, type GameView } from '@zapzap/shared';

/** À combien de la sortie : `null` tant que rien ne presse. */
export type ScoreAlert = 'near' | 'danger' | 'out' | null;

/**
 * Les mêmes paliers que mon score en haut du tapis : trente points, c'est une
 * annonce ratée ; quinze, une main ordinaire.
 */
export function scoreAlert(total: number): ScoreAlert {
  if (isEliminated(total)) return 'out';
  const left = ELIMINATION_SCORE - total;
  return left <= 15 ? 'danger' : left <= 30 ? 'near' : null;
}

export interface RecapRow {
  player: GameView['players'][number];
  hand: Card[];
  isCaller: boolean;
  beat: boolean;
  /** Les points de la manche. */
  score: number;
  /** Le nouveau total, manche et rebond compris : c'est celui que le serveur a calculé. */
  total: number;
  alert: ScoreAlert;
}

/**
 * Les lignes du décompte, dans l'ordre où on les lit.
 *
 * L'annonceur d'abord : la manche s'est jouée sur lui. Classé au score, il
 * tombait en dernier précisément quand il ratait — là où tout le monde le
 * cherche des yeux.
 */
export function recapRows(view: GameView): RecapRow[] {
  const round = view.round!;
  const call = round.zapCall;
  const hands = round.revealedHands ?? {};
  const scores = round.roundScores ?? {};

  return view.players
    .filter((player) => hands[player.id] !== undefined)
    .map((player) => ({
      player,
      hand: hands[player.id],
      isCaller: call?.playerId === player.id,
      beat: call?.beatenBy.includes(player.id) ?? false,
      score: scores[player.id] ?? 0,
      total: player.totalScore,
      alert: scoreAlert(player.totalScore),
    }))
    .sort((a, b) => Number(b.isCaller) - Number(a.isCaller) || a.score - b.score || a.total - b.total);
}
