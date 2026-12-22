import { describe, expect, it } from 'vitest';
import { cardId, fullDeck } from '../src/cards';
import { applyAction } from '../src/engine';
import { readRoundMemory } from '../src/memory';
import type { Card, Combo, GameState } from '../src/types';
import { playGame, sampleGames } from './parties';

/**
 * Prendre au milieu d'une suite, si l'hôte l'a voulu.
 *
 * La règle tient en une ligne ; ce qui se casse est autour. On essaie donc toutes
 * les cartes du paquet à chaque pioche de vraies parties, avec et sans l'option,
 * et on regarde ce que devient une suite où il manque une carte.
 */
const ids = (cards: readonly Card[]) => cards.map(cardId).sort();
const deck = ids(fullDeck(true));

/** La règle, redite ici sans passer par le code qu'elle vérifie. */
function allowed(combo: Combo, pickMiddle: boolean): string[] {
  if (combo.kind !== 'run' || pickMiddle) return ids(combo.cards);
  const ranks = combo.cards.map((c) => c.rank);
  return ids(combo.cards.filter((c) => c.rank === Math.min(...ranks) || c.rank === Math.max(...ranks)));
}

/** Les cartes de l'intérieur d'une suite : celles que seule l'option rend prenables. */
function inside(state: GameState): string[] {
  const combo = state.round?.lastDiscard?.combo;
  if (combo?.kind !== 'run') return [];
  const ends = allowed(combo, false);
  return ids(combo.cards).filter((id) => !ends.includes(id));
}

/** Des suites faciles : sans elles, une carte du milieu ne se présente presque jamais. */
const runs = { sameSuitRuns: false, minRun: 3 } as const;

describe('la carte du milieu d’une suite', () => {
  it('se prend si l’hôte l’a choisi, et seulement alors', () => {
    for (const pickMiddle of [true, false, undefined]) {
      let offered = 0;
      for (const options of sampleGames(3, 'milieu', { variants: { ...runs, pickMiddle } })) {
        for (const { after } of playGame(options)) {
          if (after.phase !== 'playing' || after.round!.turnStep !== 'draw') continue;
          const { currentSeat, lastDiscard } = after.round!;
          const playerId = after.players.find((p) => p.seat === currentSeat)!.id;
          const middle = inside(after);
          // Essayer tout le paquet à chaque pioche serait long : on garde les
          // suites, et de quoi vérifier que le reste n'a pas bougé.
          if (middle.length === 0 && after.round!.turnsPlayed % 40 !== 0) continue;
          offered += middle.length;
          const taken = deck.filter(
            (id) => applyAction(after, { type: 'DRAW', playerId, from: { source: 'discard', cardId: id } }).ok,
          );
          // Sa propre pose n'y est jamais : elle attend le joueur suivant.
          expect(taken).toEqual(lastDiscard ? allowed(lastDiscard.combo, pickMiddle === true) : []);
        }
      }
      expect(offered).toBeGreaterThan(20);
    }
  });

  it('laisse un trou que ni le compte des cartes ni la mémoire de la table ne manquent', () => {
    let holes = 0;
    let byBot = 0;
    for (const bot of [0.5, 1]) {
      for (const options of sampleGames(8, 'trou', { bot, forfeit: 0.002, variants: { ...runs, pickMiddle: true } })) {
        for (const { before, action, after } of playGame(options)) {
          if (action.type !== 'DRAW' || action.from.source !== 'discard') continue;
          const card = action.from.cardId;
          if (!inside(before).includes(card)) continue;
          holes++;
          if (bot === 1) byBot++;

          const round = after.round!;
          const posed = ids(before.round!.lastDiscard!.combo.cards);
          const left = posed.filter((id) => id !== card);
          expect(ids(round.hands[action.playerId])).toContain(card);
          expect(ids(round.discardPile)).toEqual(expect.arrayContaining(left));
          expect(ids(round.discardPile)).not.toContain(card);

          // Le reste de la suite est enterré, la carte prise est chez son preneur.
          const { dead, held } = readRoundMemory(round.log);
          expect(ids(dead)).toEqual(expect.arrayContaining(left));
          expect(ids(dead)).not.toContain(card);
          expect(ids(held[action.playerId])).toContain(card);

          // Le journal garde la suite entière, et dit quelle carte en est partie.
          const poses = round.log.flatMap((e) => (e.type === 'discard' ? [ids(e.combo.cards)] : []));
          expect(poses.at(-2)).toEqual(posed);
          expect(round.log.at(-1)).toMatchObject({ type: 'draw-discard', playerId: action.playerId });

          const everywhere = [
            ...Object.values(round.hands).flat(),
            ...round.stock,
            ...round.discardPile,
            ...round.lastDiscard!.combo.cards,
          ];
          expect(ids(everywhere)).toEqual(ids(fullDeck(false)));
        }
      }
    }
    expect(holes).toBeGreaterThan(20);
    // Les robots s'en servent d'eux-mêmes, pas seulement les coups tirés au sort.
    expect(byBot).toBeGreaterThan(5);
  });
});
