import { describe, expect, it } from 'vitest';
import { cardId } from '../src/cards';
import { readRoundMemory } from '../src/memory';
import type { Card, GameState, RoundEvent } from '../src/types';
import { playGame, sampleGames } from './parties';

/**
 * Le journal de la manche est une archive : ce qui y est écrit ne bouge plus.
 *
 * Tout ce que la table affiche des « cartes déjà passées » en est déduit. S'il
 * partage un tableau avec l'état vivant, un coup joué plus tard réécrit un coup
 * passé, et le comptage affiché devient faux sans que rien n'échoue.
 */

const ids = (cards: readonly Card[]) => cards.map(cardId).sort();

/** Ce que la table sait des mains, tenu coup par coup sans passer par le journal. */
function publicHands() {
  const known = new Map<string, Set<string>>();
  const of = (id: string) => known.get(id) ?? known.set(id, new Set()).get(id)!;
  return {
    clear: () => known.clear(),
    took: (id: string, card: string) => of(id).add(card),
    posed: (id: string, cards: readonly string[]) => cards.forEach((card) => of(id).delete(card)),
    read: () =>
      Object.fromEntries([...known].filter(([, cards]) => cards.size > 0).map(([id, cards]) => [id, [...cards].sort()])),
  };
}

describe('le journal de la manche', () => {
  it('n’est jamais réécrit : chaque coup s’ajoute à la suite des précédents', () => {
    for (const options of sampleGames(15, 'journal')) {
      let written: RoundEvent[] = [];
      for (const { action, after } of playGame(options)) {
        if (action.type === 'DEAL') written = [];
        if (after.phase === 'dealing') continue;
        const { log } = after.round!;
        expect(JSON.stringify(log.slice(0, written.length))).toBe(JSON.stringify(written));
        written = log;
      }
    }
  });

  it('garde chaque pose telle qu’elle a été jouée, même reprise ensuite', () => {
    let taken = 0;
    for (const options of sampleGames(20, 'poses')) {
      let posed: string[][] = [];
      for (const { action, after } of playGame(options)) {
        if (action.type === 'DEAL') posed = [];
        if (action.type === 'DISCARD') posed.push([...action.cardIds].sort());
        if (action.type === 'DRAW' && action.from.source === 'discard') taken++;
        if (after.phase !== 'round-scoring') continue;
        const logged = after.round!.log.flatMap((e) => (e.type === 'discard' ? [ids(e.combo.cards)] : []));
        expect(logged).toEqual(posed);
      }
    }
    // Sans reprise dans la défausse, ce test ne prouverait rien.
    expect(taken).toBeGreaterThan(100);
  });

  it('ne partage aucun tableau avec le reste de l’état', () => {
    for (const options of sampleGames(10, 'partage')) {
      for (const { after } of playGame(options)) {
        if (!after.round) continue;
        const { log, ...live } = after.round;
        const shared = arraysOf(log);
        for (const array of arraysOf(live)) expect(shared.has(array)).toBe(false);
      }
    }
  });
});

describe('la mémoire de la table', () => {
  it('ne prête à chacun que les cartes qu’on lui a vu prendre et qu’il a encore', () => {
    for (const options of sampleGames(15, 'mains')) {
      const known = publicHands();
      for (const { action, after } of playGame(options)) {
        if (action.type === 'DEAL') known.clear();
        if (action.type === 'DISCARD') known.posed(action.playerId, action.cardIds);
        if (action.type === 'DRAW' && action.from.source === 'discard') known.took(action.playerId, action.from.cardId);
        if (after.phase !== 'playing' && after.phase !== 'round-scoring') continue;

        const round = after.round!;
        const { held } = readRoundMemory(round.log);
        const heldIds = Object.fromEntries(Object.entries(held).map(([id, cards]) => [id, ids(cards)]));
        expect(heldIds).toEqual(known.read());
        for (const [id, cards] of Object.entries(heldIds)) {
          expect(ids(round.hands[id])).toEqual(expect.arrayContaining(cards));
        }
      }
    }
  });
});

describe('une partie reprise depuis la base', () => {
  it('se joue exactement comme si le serveur n’avait pas redémarré', () => {
    /*
     * Passer par le JSON sépare tous les objets que l'état partageait. Si un
     * seul coup dépend d'un partage — ici ou ailleurs dans l'état — les deux
     * parties divergent.
     */
    const throughDatabase = (state: GameState) => JSON.parse(JSON.stringify(state)) as GameState;
    for (const options of sampleGames(6, 'reprise', { forfeit: 0.002 })) {
      const reloaded = playGame({ ...options, between: throughDatabase });
      for (const { after } of playGame(options)) {
        expect(JSON.stringify(reloaded.next().value?.after)).toBe(JSON.stringify(after));
      }
    }
  });
});

function arraysOf(value: unknown, found = new Set<unknown>()): Set<unknown> {
  if (typeof value !== 'object' || value === null) return found;
  if (Array.isArray(value)) found.add(value);
  for (const child of Object.values(value)) arraysOf(child, found);
  return found;
}
