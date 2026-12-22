import type { GameHistoryEntry } from '@zapzap/shared';

/**
 * Ce qui reste d'un joueur dont le compte est supprimé : sa place, ses points.
 *
 * Le siège et le score appartiennent aussi aux autres — sans eux leur partie ne
 * tient plus debout — mais plus rien n'y désigne quelqu'un. Le tiret est ce que
 * voit un client d'avant ; les autres écrivent leur propre mot, dans leur
 * langue, en voyant `deleted`.
 */
const NOBODY = { pseudo: '—', avatar: '👤', deleted: true } as const;

/**
 * Une partie enregistrée, sans cette personne : son identifiant partout où il
 * sert de clé — mains, scores, journal, hôte — et tout ce qui est écrit à sa
 * place. Pas seulement les champs connus : un texte de plus, demain, serait
 * encore une trace. Seuls restent ses nombres et ses états, qui sont du jeu.
 *
 * On relit le texte sans supposer sa forme : les parties mises de côté sont
 * justement celles d'un format qu'on ne connaît pas. `null` si ce n'est même pas
 * du JSON — il n'y a alors aucun moyen d'en retirer un nom à coup sûr.
 */
export function eraseFromGame(saved: string, userId: string, ghostId: string): string | null {
  const isThem = (value: unknown): value is object =>
    typeof value === 'object' && value !== null && (value as { id?: unknown }).id === userId;
  const nameless = (player: object) => ({
    id: userId,
    ...Object.fromEntries(Object.entries(player).filter(([, field]) => typeof field !== 'string')),
    ...NOBODY,
    photo: null,
  });
  try {
    const text = JSON.stringify(JSON.parse(saved), (_key, value: unknown) => (isThem(value) ? nameless(value) : value));
    // Entre bornes : `u_1` ne doit pas emporter `u_10`.
    return text.replace(new RegExp(`(?<![\\w-])${userId}(?![\\w-])`, 'g'), ghostId);
  } catch {
    return null;
  }
}

/**
 * Un classement final, sans cette personne.
 *
 * Les lignes sont dans l'ordre des rangs, uniques : la sienne est à son rang.
 * Les premières versions laissaient deux joueurs sortis ensemble partager le
 * même ; à score égal, son nom départage.
 */
export function eraseFromStandings(
  standings: GameHistoryEntry['standings'],
  { rank, score, pseudo }: { rank: number; score: number; pseudo: string },
): GameHistoryEntry['standings'] {
  const seats = [rank - 1, ...standings.keys()].filter((i) => standings[i]?.score === score);
  const theirs = seats.find((i) => standings[i]!.pseudo === pseudo) ?? seats[0] ?? rank - 1;
  return standings.map((line, i) => (i === theirs ? { ...NOBODY, score: line.score } : line));
}
