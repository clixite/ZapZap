import { describe, expect, it } from 'vitest';
import { cardFromId, cardId, fullDeck, shuffle } from '../src/cards';
import { classify, findCombos, isLegalCombo, pickableFrom, type ComboOptions } from '../src/combos';
import { applyAction, createGame } from '../src/engine';
import { DEFAULT_VARIANTS, comboOptions } from '../src/rules';
import type { Card, Combo } from '../src/types';
import { ok, playGame, sampleGames } from './parties';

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

describe('une suite posée', () => {
  let table = createGame('TEST', 'pose', 0, { id: 'p0', pseudo: 'p0', avatar: '⚡' });
  table = ok(table, { type: 'ADD_PLAYER', player: { id: 'p1', pseudo: 'p1', avatar: '⚡' } });
  table = ok(table, { type: 'SET_VARIANTS', playerId: 'p0', variants: { ...DEFAULT_VARIANTS, minRun: 2, sameSuitRuns: false } });
  table = ok(table, { type: 'START_GAME', playerId: 'p0' });
  const dealer = table.players.find((p) => p.seat === table.round!.dealerSeat)!;
  table = ok(table, { type: 'DEAL', playerId: dealer.id, handSize: 7 });
  const { id: playerId } = table.players.find((p) => p.seat === table.round!.currentSeat)!;

  /** Ce que la table voit quand ces cartes-là sont touchées dans cet ordre-là. */
  const pose = (cards: readonly Card[]): Combo => {
    const round = { ...table.round!, hands: { ...table.round!.hands, [playerId]: [...cards] } };
    const res = applyAction({ ...table, round }, { type: 'DISCARD', playerId, cardIds: cards.map(cardId) });
    if (!res.ok) throw new Error(`${cards.map(cardId).join(' ')} : ${res.error}`);
    return res.state.round!.pendingDiscard!.combo;
  };

  /** Toutes les suites de cette longueur, toutes enseignes mêlées. */
  function* everyRun(length: number): Generator<Card[]> {
    for (let from = 1; from + length - 1 <= 13; from++) {
      for (let mix = 0; mix < 4 ** length; mix++) {
        yield Array.from({ length }, (_, i) => cardFromId(`${'SHDC'[Math.floor(mix / 4 ** i) % 4]}${from + i}`));
      }
    }
  }

  it('se lit de la plus petite carte à la plus grande, quelle que soit l’enseigne', () => {
    expect(pose(hand('H2 H3 D1 D4')).cards.map(cardId)).toEqual(['D1', 'H2', 'H3', 'D4']);
    expect(pose(hand('C11 S13 H12')).cards.map(cardId)).toEqual(['C11', 'H12', 'S13']);
    // Un ensemble n'a pas de sens de lecture : il garde l'ordre des enseignes.
    expect(pose(hand('C7 S7 H7')).cards.map(cardId)).toEqual(['S7', 'H7', 'C7']);
  });

  it('montre à ses deux bouts les cartes prenables, pour toute suite légale', () => {
    const wrong: string[] = [];
    let tried = 0;
    for (let length = 2; length <= 7; length++) {
      // Toutes les courtes ; des longues, une sur tant : il y en a cent mille.
      const every = length <= 4 ? 1 : 37 * 4 ** (length - 5);
      let n = 0;
      for (const run of everyRun(length)) {
        if (n++ % every !== 0) continue;
        tried++;
        const combo = pose(shuffle(run, `doigt:${length}:${n}`));
        const shown = combo.cards.map(cardId);
        const ends = pickableFrom(combo, ALL_SUITS).map(cardId);
        const all = pickableFrom(combo, { ...ALL_SUITS, pickMiddle: true }).map(cardId);
        if (`${shown[0]} ${shown.at(-1)}` !== ends.join(' ') || shown.join() !== all.join()) wrong.push(shown.join(' '));
      }
    }
    expect(tried).toBeGreaterThan(3_500);
    expect(wrong).toEqual([]);
  });

  it('se propose dans l’ordre où elle se posera', () => {
    for (let i = 0; i < 200; i++) {
      for (const combo of findCombos(shuffle(fullDeck(true), `ordre:${i}`).slice(0, 7), ALL_SUITS)) {
        expect(pose(combo.cards)).toEqual(combo);
      }
    }
  });
});
