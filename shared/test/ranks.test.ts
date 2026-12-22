import { describe, expect, it } from 'vitest';
import { hashSeed, mulberry32 } from '../src/cards';
import { createGame } from '../src/engine';
import type { GameState, Player } from '../src/types';
import { ok, playGame } from './parties';

/**
 * Le classement final : à total égal, rang égal.
 *
 * Il départageait par le siège : deux joueurs à égalité, et seul le premier
 * assis gagnait.
 */

/** Une partie au décompte, avec ces totaux ; `gone` l'ont quittée, dans cet ordre. */
function scored(totals: number[], gone: number[] = []): GameState {
  const profile = (i: number) => ({ id: `p${i}`, pseudo: `p${i}`, avatar: '⚡' });
  let state = createGame('TEST', 'rangs', 0, profile(0));
  for (let i = 1; i < totals.length; i++) state = ok(state, { type: 'ADD_PLAYER', player: profile(i) });
  state = ok(state, { type: 'START_GAME', playerId: 'p0' });
  state.phase = 'round-scoring';
  state.players.forEach((p, i) => (p.totalScore = totals[i]!));
  for (const i of gone) state = ok(state, { type: 'FORFEIT', playerId: `p${i}` });
  for (const p of state.players) if (p.totalScore > 100) p.eliminated = true;
  return state;
}

const finish = (state: GameState) => ok(state, { type: 'NEXT_ROUND', playerId: state.hostId });
const ranks = (state: GameState) => state.players.map((p) => p.finishRank);

/** Rang égal si et seulement si total égal ; et le rang dit combien sont devant. */
function expectFair(state: GameState, context: string): { tied: boolean } {
  const played = state.players.filter((p) => !p.forfeited);
  const gone = state.players.filter((p) => p.forfeited);
  for (const p of played) {
    const ahead = played.filter((other) => other.totalScore < p.totalScore).length;
    expect(p.finishRank, `${context}, ${p.id}`).toBe(ahead + 1);
    for (const other of played) {
      expect(p.finishRank === other.finishRank, `${context}, ${p.id}/${other.id}`).toBe(p.totalScore === other.totalScore);
    }
  }
  // Les partants se suivent, sans jamais partager ni remonter.
  const theirs = gone.map((p) => p.finishRank!).sort((a, b) => a - b);
  expect(theirs, context).toEqual(gone.map((_, i) => played.length + i + 1));
  return { tied: new Set(played.map((p: Player) => p.totalScore)).size < played.length };
}

describe('à égalité de points', () => {
  it('la victoire est partagée, et le suivant est troisième', () => {
    expect(ranks(finish(scored([40, 12, 104, 12])))).toEqual([3, 1, 4, 1]);
  });

  it('les autres places aussi, jusqu’à la dernière', () => {
    expect(ranks(finish(scored([12, 40, 40, 104])))).toEqual([1, 2, 2, 4]);
    expect(ranks(finish(scored([12, 104, 104])))).toEqual([1, 2, 2]);
    expect(ranks(finish(scored([104, 104])))).toEqual([1, 1]);
  });

  it('qui est parti reste derrière, même au score des vainqueurs', () => {
    // p1 est parti avant p4 : il est derrière lui, comme avant.
    expect(ranks(finish(scored([12, 12, 12, 104, 0], [1, 4])))).toEqual([1, 5, 1, 3, 4]);
  });

  it('le dernier resté gagne seul, même au score de ceux qui sont partis', () => {
    const state = scored([30, 30, 30], [1]);
    const over = ok(state, { type: 'FORFEIT', playerId: 'p0' });
    expect(over.phase).toBe('game-over');
    expect(ranks(over)).toEqual([2, 3, 1]);
  });

  it('tient sur mille classements tirés au hasard', () => {
    const rand = mulberry32(hashSeed('classements'));
    const int = (n: number) => Math.floor(rand() * n);
    let ties = 0;
    let departures = 0;
    for (let i = 0; i < 1_000; i++) {
      const n = 2 + int(5);
      // Peu de valeurs possibles : l'égalité est fréquente, à toutes les places.
      const totals = Array.from({ length: n }, () => int(4) * 30);
      totals[int(n)] = 101 + int(2);
      const stay = totals.findIndex((total) => total > 100);
      const gone = totals.map((_, j) => j).filter((j) => j !== stay && rand() < 0.2).slice(0, n - 2);
      if (gone.length > 0) departures += 1;
      const over = finish(scored(totals, gone));
      if (expectFair(over, `tirage ${i} [${totals.join(', ')}] sans [${gone.join(', ')}]`).tied) ties += 1;
    }
    expect(ties).toBeGreaterThan(300);
    expect(departures).toBeGreaterThan(200);
  });

  it('et sur de vraies parties, jouées jusqu’au bout', () => {
    for (let i = 0; i < 12; i++) {
      let last: GameState | undefined;
      for (const step of playGame({ seed: `rangs-${i}`, players: 2 + (i % 5), bot: 1, forfeit: i % 4 === 0 ? 0.002 : 0 })) {
        last = step.after;
      }
      expect(last!.phase).toBe('game-over');
      expectFair(last!, `partie ${i}`);
    }
  });
});
