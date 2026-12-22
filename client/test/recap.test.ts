import { describe, expect, it } from 'vitest';
import type { GameView } from '@zapzap/shared';
import { recapRows, scoreAlert } from '../src/recap';

/** Une vue réduite à ce que le décompte lit. */
function scoring(
  players: { id: string; total: number; score: number; hand?: number[] }[],
  call: { playerId: string; beatenBy: string[] } | null,
): GameView {
  return {
    players: players.map((p, seat) => ({ id: p.id, pseudo: p.id, seat, totalScore: p.total })),
    round: {
      zapCall: call && { ...call, value: 4, success: call.beatenBy.length === 0 },
      roundScores: Object.fromEntries(players.map((p) => [p.id, p.score])),
      revealedHands: Object.fromEntries(players.map((p) => [p.id, (p.hand ?? [2]).map((rank) => ({ suit: 'H', rank }))])),
    },
  } as unknown as GameView;
}

describe('le décompte de manche', () => {
  it('met l’annonceur en tête, même quand il prend le plus de points', () => {
    const view = scoring(
      [
        { id: 'a', total: 20, score: 12 },
        { id: 'b', total: 60, score: 30 },
        { id: 'c', total: 8, score: 0 },
      ],
      { playerId: 'b', beatenBy: ['c'] },
    );
    const rows = recapRows(view);
    expect(rows.map((r) => r.player.id)).toEqual(['b', 'c', 'a']);
    expect(rows[0]).toMatchObject({ isCaller: true, beat: false, score: 30, total: 60 });
    expect(rows[1]).toMatchObject({ isCaller: false, beat: true, score: 0, total: 8 });
  });

  it('classe les autres du plus petit au plus gros, et départage au total', () => {
    const view = scoring(
      [
        { id: 'a', total: 70, score: 9 },
        { id: 'b', total: 40, score: 9 },
        { id: 'c', total: 10, score: 3 },
      ],
      null,
    );
    expect(recapRows(view).map((r) => r.player.id)).toEqual(['c', 'b', 'a']);
  });

  it('ignore qui n’a pas joué la manche', () => {
    const view = scoring([{ id: 'a', total: 1, score: 1 }], null);
    view.players.push({ id: 'parti', pseudo: 'parti', seat: 1, totalScore: 44 } as never);
    expect(recapRows(view).map((r) => r.player.id)).toEqual(['a']);
  });

  it('prévient à l’approche de cent, avec les mêmes seuils que la table', () => {
    expect(scoreAlert(69)).toBeNull();
    expect(scoreAlert(70)).toBe('near');
    expect(scoreAlert(84)).toBe('near');
    expect(scoreAlert(85)).toBe('danger');
    expect(scoreAlert(99)).toBe('danger');
    expect(scoreAlert(100)).toBe('out');
    expect(scoreAlert(121)).toBe('out');
  });
});
