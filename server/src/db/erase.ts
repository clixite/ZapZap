import { BOT_AVATARS, botProfile, type GameHistoryEntry } from '@zapzap/shared';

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

/** Ce qu'une partie enregistrée sait de la place d'un joueur. */
export interface Seat {
  line: number | null;
  rank: number;
  score: number;
  pseudo: string;
}

/**
 * Sa ligne dans un classement final.
 *
 * La partie dit quelle ligne est la sienne. Son rang n'y suffit pas : à égalité,
 * plusieurs le partagent, et il a pu changer de nom depuis.
 *
 * Les parties d'avant ne le disent pas, mais leurs rangs étaient uniques et
 * leurs lignes rangées dans cet ordre : la sienne est à son rang. Sauf dans les
 * toutes premières versions, où deux joueurs sortis ensemble partageaient déjà
 * le même — là, son nom départage, s'il n'en a pas changé.
 */
export function lineOf(standings: GameHistoryEntry['standings'], { line, rank, score, pseudo }: Seat): number {
  const seats = [rank - 1, ...standings.keys()].filter((i) => standings[i]?.score === score);
  return line ?? seats.find((i) => standings[i]!.pseudo === pseudo) ?? seats[0] ?? rank - 1;
}

const ROBOTS = BOT_AVATARS.map((_, i) => botProfile(i));
const isRobot = ({ pseudo, avatar }: GameHistoryEntry['standings'][number]): boolean =>
  ROBOTS.some((robot) => robot.pseudo === pseudo && robot.avatar === avatar);

/**
 * La ligne de chacun, quand on les cherche tous ; `undefined` si rien ne la dit.
 *
 * Ensemble, parce qu'une ligne n'a qu'un joueur : celles que la partie nomme
 * d'abord, puis celles que leur pseudo reconnaît, et ce qui reste à ceux qui en
 * ont changé. Ni un robot ni un compte parti ne prend alors leur nom.
 */
export function linesOf(standings: GameHistoryEntry['standings'], seats: readonly Seat[]): (number | undefined)[] {
  const lines: (number | undefined)[] = seats.map(({ line }) => line ?? undefined);
  const share = (suits: (entry: GameHistoryEntry['standings'][number], seat: Seat) => boolean): void =>
    seats.forEach((seat, i) => {
      lines[i] ??= [seat.rank - 1, ...standings.keys()].find((at) => {
        const entry = standings[at];
        return entry?.score === seat.score && !entry.deleted && !lines.includes(at) && suits(entry, seat);
      });
    });
  share((entry, seat) => entry.pseudo === seat.pseudo);
  share((entry) => !isRobot(entry));
  return lines;
}

/** Un classement final, sans cette personne. */
export function eraseFromStandings(
  standings: GameHistoryEntry['standings'],
  seat: Seat,
): GameHistoryEntry['standings'] {
  const theirs = lineOf(standings, seat);
  return standings.map((entry, i) => (i === theirs ? { ...NOBODY, score: entry.score } : entry));
}
