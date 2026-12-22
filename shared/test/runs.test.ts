import { describe, expect, it } from 'vitest';
import { cardFromId, cardId, fullDeck, shuffle } from '../src/cards';
import { classify, findCombos, isLegalCombo, type ComboOptions } from '../src/combos';
import { comboOptions } from '../src/rules';
import type { Card } from '../src/types';
import { playGame, sampleGames } from './parties';

const hand = (ids: string): Card[] => ids.split(' ').map(cardFromId);
const key = (cards: readonly Card[]) => cards.map(cardId).sort().join('+');

/** Ce que le moteur accepterait, essayé pose par pose. */
function accepted(cards: readonly Card[], opts: ComboOptions): string[] {
  const out: string[] = [];
  for (let mask = 1; mask < 1 << cards.length; mask++) {
    const pose = cards.filter((_, i) => mask & (1 << i));
    if (isLegalCombo(cards, pose, opts)) out.push(key(pose));
  }
  return out.sort();
}
const proposed = (cards: readonly Card[], opts: ComboOptions) => findCombos(cards, opts).map((c) => key(c.cards)).sort();

const ALL_SUITS: ComboOptions = { minRun: 2, sameSuitRuns: false };

describe('les combinaisons proposées', () => {
  it('offrent la suite avec chacune des cartes d’un même rang', () => {
    // La dame se marie aux deux rois : éteindre l'un des deux priverait le
    // joueur d'un coup légal, et du choix de la carte qu'il garde.
    const runs = findCombos(hand('S13 H2 H13 D9 D12'), ALL_SUITS).filter((c) => c.kind === 'run');
    expect(runs.map((c) => key(c.cards)).sort()).toEqual(['D12+H13', 'D12+S13']);
  });

  it('sont exactement celles que le moteur accepte, sans doublon', () => {
    for (const minRun of [2, 3]) {
      for (const sameSuitRuns of [true, false]) {
        const opts = { minRun, sameSuitRuns };
        for (let i = 0; i < 300; i++) {
          const cards = shuffle(fullDeck(true), `main:${i}`).slice(0, 3 + (i % 6));
          expect(proposed(cards, opts)).toEqual(accepted(cards, opts));
        }
      }
    }
  });

  it('le restent sur les mains de vraies parties, qui ne grossissent jamais', () => {
    for (const options of sampleGames(6, 'poses-légales', { variants: { sameSuitRuns: false, minRun: 2 } })) {
      for (const { after } of playGame(options)) {
        if (after.phase !== 'playing' || after.round!.turnStep !== 'discard') continue;
        const round = after.round!;
        const cards = round.hands[after.players.find((p) => p.seat === round.currentSeat)!.id];
        // On pose au moins une carte avant d'en piocher une seule.
        expect(cards.length).toBeLessThanOrEqual(round.handSize!);
        const opts = comboOptions(after.variants);
        expect(proposed(cards, opts)).toEqual(accepted(cards, opts));
      }
    }
  });
});

describe('leur nombre', () => {
  /** Toutes les façons de répartir `size` cartes entre des rangs, à un décalage près. */
  function* spreads(size: number, ranks: number[] = []): Generator<number[]> {
    if (size === 0) yield ranks;
    else if (ranks.length < 13) {
      for (let n = ranks.length === 0 || ranks.at(-1) === 0 ? 1 : 0; n <= Math.min(4, size); n++) {
        yield* spreads(size - n, [...ranks, n]);
      }
    }
  }
  const worst = (size: number): number => {
    let max = 0;
    for (const ranks of spreads(size)) {
      const cards = ranks.flatMap((n, i) => (['S', 'H', 'D', 'C'] as const).slice(0, n).map((s) => cardFromId(`${s}${i + 1}`)));
      max = Math.max(max, findCombos(cards, ALL_SUITS).length);
    }
    return max;
  };

  it('reste borné dans le réglage le plus permissif', () => {
    // Sept cartes : la plus grosse main du jeu. Huit : la même avec la carte que
    // le robot envisage de ramasser. Toutes les répartitions sont essayées.
    expect(worst(7)).toBe(41);
    expect(worst(8)).toBe(63);
  });

  it('ne change pas quand les suites sont d’une seule couleur', () => {
    const sameSuit = { minRun: 3, sameSuitRuns: true };
    const runs = findCombos(hand('S4 S5 S6 S7 H4 H5 D6'), sameSuit).filter((c) => c.kind === 'run');
    expect(runs.map((c) => key(c.cards)).sort()).toEqual(['S4+S5+S6', 'S4+S5+S6+S7', 'S5+S6+S7']);
    for (const run of runs) expect(classify(run.cards, sameSuit)).toBe('run');
  });
});
