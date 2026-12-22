import { cardId, isJoker, sortHand, sortHandByRank } from './cards';
import type { Card, Combo, ComboKind } from './types';

/**
 * Ce qu'on a le droit de poser.
 *
 * Le module est volontairement isolé du reste du moteur : il ne connaît ni les
 * joueurs, ni le tour, ni le score. Il répond à une seule question — étant donné
 * une main et les réglages de la table, quelles combinaisons peut-on poser ? —
 * et il y répond par énumération exhaustive.
 *
 * L'exhaustivité est abordable ici : une main plafonne à 7 cartes et ne grossit
 * jamais, puisqu'on en pose au moins une avant d'en piocher une seule. Cela
 * laisse 41 combinaisons au pire, dans le réglage le plus permissif. Aucune
 * heuristique n'est nécessaire, et l'énumération complète a un mérite décisif —
 * l'interface peut proposer *toutes* les défausses légales, et le robot les
 * évaluer une par une.
 */

export interface ComboOptions {
  /** Longueur minimale d'une suite : 3 par défaut, 2 en variante. */
  minRun: number;
  /** Les suites doivent-elles être d'une seule couleur ? */
  sameSuitRuns: boolean;
  /** Peut-on reprendre une carte au milieu d'une suite posée ? Absent : non. */
  pickMiddle?: boolean;
}

export const DEFAULT_COMBO_OPTIONS: ComboOptions = { minRun: 3, sameSuitRuns: true, pickMiddle: false };

/**
 * Clé de regroupement pour les ensembles.
 *
 * Les jokers ne se groupent qu'entre eux : ils n'ont pas de rang comparable, et
 * les règles sont explicites — ils se posent seuls ou par paire de jokers. Sans
 * cette clé séparée, un joker de rang interne 1 formerait une paire avec un As.
 */
function setKey(card: Card): string {
  return isJoker(card) ? 'J' : `r${card.rank}`;
}

/** Toutes les parties de taille ≥ 2 d'un groupe de cartes de même rang. */
function subsetsOfAtLeastTwo(cards: Card[]): Card[][] {
  const out: Card[][] = [];
  const n = cards.length;
  for (let mask = 1; mask < 1 << n; mask++) {
    const pick: Card[] = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) pick.push(cards[i]);
    if (pick.length >= 2) out.push(pick);
  }
  return out;
}

/**
 * Toutes les suites d'une main.
 *
 * On travaille couleur par couleur (ou sur la main entière en variante « toutes
 * couleurs »), sur les rangs distincts triés.
 *
 * En « toutes couleurs », deux 7 donnent deux suites : elles valent autant, mais
 * ne laissent pas la même carte en main ni sur la table. N'en proposer qu'une
 * éteignait l'autre 7 à l'écran alors que le moteur l'accepte. On énumère donc
 * chaque choix de carte ; le premier rencontré de chaque rang sort en tête, et
 * c'est lui que garde le robot, qui départage à valeur égale par l'ordre.
 */
function findRuns(hand: readonly Card[], opts: ComboOptions): Combo[] {
  const out: Combo[] = [];
  const playable = hand.filter((c) => !isJoker(c));
  const groups: Card[][] = opts.sameSuitRuns
    ? (['S', 'H', 'D', 'C'] as const).map((s) => playable.filter((c) => c.suit === s))
    : [playable];

  for (const group of groups) {
    const byRank = new Map<number, Card[]>();
    for (const card of group) {
      const same = byRank.get(card.rank);
      if (same) same.push(card);
      else byRank.set(card.rank, [card]);
    }
    const ranks = [...byRank.keys()].sort((a, b) => a - b);

    // On repère chaque plage de rangs consécutifs, puis on en extrait toutes les
    // sous-suites de longueur suffisante.
    let start = 0;
    while (start < ranks.length) {
      let end = start;
      while (end + 1 < ranks.length && ranks[end + 1] === ranks[end] + 1) end++;
      const runLength = end - start + 1;
      for (let len = opts.minRun; len <= runLength; len++) {
        for (let from = start; from + len - 1 <= end; from++) {
          let picks: Card[][] = [[]];
          for (const rank of ranks.slice(from, from + len)) {
            picks = picks.flatMap((pick) => byRank.get(rank)!.map((card) => [...pick, card]));
          }
          for (const cards of picks) out.push({ kind: 'run', cards });
        }
      }
      start = end + 1;
    }
  }
  return out;
}

/**
 * Une combinaison, cartes rangées comme la table les lit.
 *
 * Une suite se range par rang : ses deux bouts affichés sont alors la tête et la
 * queue, les seules prenables. L'ordre de la main, par enseigne, la couperait en
 * morceaux dès qu'elle mêle les couleurs. Un joker n'y a pas de place à tenir :
 * il ne se pose que seul ou avec l'autre.
 */
export function orderedCombo({ kind, cards }: Combo): Combo {
  return { kind, cards: kind === 'run' ? sortHandByRank(cards) : sortHand(cards) };
}

/** Toutes les combinaisons posables depuis cette main. */
export function findCombos(hand: readonly Card[], opts: ComboOptions = DEFAULT_COMBO_OPTIONS): Combo[] {
  const combos: Combo[] = hand.map((card) => ({ kind: 'single' as const, cards: [card] }));

  const groups = new Map<string, Card[]>();
  for (const card of hand) {
    const key = setKey(card);
    const group = groups.get(key);
    if (group) group.push(card);
    else groups.set(key, [card]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const subset of subsetsOfAtLeastTwo(group)) combos.push({ kind: 'set', cards: subset });
  }

  combos.push(...findRuns(hand, opts));
  return combos.map(orderedCombo);
}

/** La combinaison la mieux nommée pour un jeu de cartes donné, ou `null`. */
export function classify(cards: readonly Card[], opts: ComboOptions = DEFAULT_COMBO_OPTIONS): ComboKind | null {
  if (cards.length === 0) return null;
  if (cards.length === 1) return 'single';

  const jokers = cards.filter(isJoker);
  if (jokers.length > 0) {
    // Un joker ne se mélange à rien : soit la pose n'est que des jokers, soit
    // elle est invalide. Un joker ne bouche jamais un trou dans une suite.
    return jokers.length === cards.length && cards.length === 2 ? 'set' : null;
  }

  const ranks = cards.map((c) => c.rank);
  if (ranks.every((r) => r === ranks[0])) {
    // Quatre cartes maximum par rang : au-delà, la pose vient de deux paquets.
    return cards.length <= 4 ? 'set' : null;
  }

  if (cards.length < opts.minRun) return null;
  if (opts.sameSuitRuns && !cards.every((c) => c.suit === cards[0].suit)) return null;
  const sorted = [...ranks].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) return null;
  }
  return 'run';
}

/** La pose est-elle légale, et effectivement tirée de la main ? */
export function isLegalCombo(
  hand: readonly Card[],
  cards: readonly Card[],
  opts: ComboOptions = DEFAULT_COMBO_OPTIONS,
): boolean {
  if (cards.length === 0) return false;

  // Chaque carte posée doit exister dans la main, et ne peut servir qu'une fois.
  const pool = new Map<string, number>();
  for (const c of hand) pool.set(cardId(c), (pool.get(cardId(c)) ?? 0) + 1);
  for (const c of cards) {
    const left = pool.get(cardId(c)) ?? 0;
    if (left === 0) return false;
    pool.set(cardId(c), left - 1);
  }

  return classify(cards, opts) !== null;
}

/**
 * Les cartes qu'on peut reprendre dans une défausse.
 *
 * Sur une suite, seules la tête et la queue — prendre au milieu casserait la
 * suite en deux et rendrait la défausse illisible pour la table — sauf si l'hôte
 * a ouvert toute la suite. Sur un ensemble, n'importe laquelle, elles sont
 * interchangeables. Sur une carte seule, elle.
 *
 * Les réglages n'ont pas de valeur par défaut ici : les oublier ferait appliquer
 * une autre règle que celle de la table, sans que rien ne le signale.
 */
export function pickableFrom(combo: Combo, opts: ComboOptions): Card[] {
  if (combo.kind !== 'run') return [...combo.cards];
  const sorted = [...combo.cards].sort((a, b) => a.rank - b.rank);
  if (opts.pickMiddle) return sorted;
  const head = sorted[0];
  const tail = sorted[sorted.length - 1];
  return head === tail ? [head] : [head, tail];
}
