import type { GameView } from '@zapzap/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VERDICT_AT } from '../src/components/ZapCallout';
import { useStagedView } from '../src/hooks/useStagedView';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/** Le résultat d'une annonce ne doit pas être dans la page avant son verdict. */

const round = { roundIndex: 3, myHand: [], canZap: true, drawOptions: [], legalCombos: [], zapCall: null };
const playing = {
  code: 'ABCD',
  you: 'moi',
  phase: 'playing',
  turnDeadline: 1,
  players: [{ id: 'moi', totalScore: 34 }],
  round,
} as unknown as GameView;
const scoring = {
  ...playing,
  phase: 'round-scoring',
  players: [{ id: 'moi', totalScore: 64 }],
  round: { ...round, zapCall: { playerId: 'lea', success: false } },
} as unknown as GameView;

const Probe = ({ live }: { live: GameView }) => {
  const { view, caller } = useStagedView(live);
  return `${view?.phase} ${view?.players[0].totalScore} ${caller ?? '-'}`;
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('le suspense de l’annonce', () => {
  it('garde le tapis et l’ancien score jusqu’au verdict', () => {
    const table = mount(Probe, { live: playing });
    table.update({ live: scoring });
    expect(table.output()).toBe('playing 34 lea');
    vi.advanceTimersByTime(VERDICT_AT - 50);
    // Une vue qui se répète pendant l'attente ne relance pas le suspense.
    table.update({ live: { ...scoring } });
    expect(table.output()).toBe('playing 34 lea');
    vi.advanceTimersByTime(150);
    expect(table.output()).toBe('round-scoring 64 -');
  });

  it('n’offre plus rien à jouer pendant ce temps', () => {
    let seen: GameView | null = null;
    const Spy = ({ live }: { live: GameView }) => ((seen = useStagedView(live).view), null);
    const table = mount(Spy, { live: playing });
    table.update({ live: scoring });
    expect(seen!.round).toMatchObject({ canZap: false, drawOptions: null, legalCombos: null });
    expect(seen!.turnDeadline).toBeNull();
  });

  it('montre tout de suite le décompte à qui arrive après l’annonce', () => {
    expect(mount(Probe, { live: scoring }).output()).toBe('round-scoring 64 -');
  });

  it('ne retient pas une manche bloquée, qui n’a pas d’annonce', () => {
    const table = mount(Probe, { live: playing });
    table.update({ live: { ...scoring, round } as unknown as GameView });
    expect(table.output()).toBe('round-scoring 64 -');
  });

  it('montre le coup en vol sans se rendre en boucle', () => {
    const inFlight = { kind: 'zap' } as const;
    let seen: GameView | null = null;
    const Spy = ({ live }: { live: GameView }) => ((seen = useStagedView(live, inFlight).view), null);
    mount(Spy, { live: playing });
    expect(seen!.round?.canZap).toBe(false);
  });

  it('laisse passer la donne suivante si elle arrive avant la fin', () => {
    const table = mount(Probe, { live: playing });
    table.update({ live: scoring });
    table.update({ live: { ...scoring, phase: 'dealing' } as unknown as GameView });
    expect(table.output()).toBe('dealing 64 -');
  });
});
