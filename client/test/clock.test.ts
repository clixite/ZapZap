import type { GameView } from '@zapzap/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Le temps qui reste est celui du serveur, quelle que soit l'heure du téléphone. */

const SERVER = 1_700_000_000_000;
const TURN = 45_000;
const sent = (at: number, deadline: number | null = SERVER + TURN) =>
  ({ code: 'ABCD', turnDeadline: deadline, ...(deadline === null ? {} : { serverTime: SERVER + at }) }) as GameView;

let onPhoneClock: typeof import('../src/store/clock').onPhoneClock;
beforeEach(async () => {
  vi.resetModules();
  ({ onPhoneClock } = await import('../src/store/clock'));
});

describe('le compte à rebours sur un téléphone mal réglé', () => {
  it.each([35_000, -35_000, 3_600_000, 0])('montre le vrai temps restant, horloge décalée de %i ms', (off) => {
    const now = SERVER + off + 40;
    expect(onPhoneClock(sent(0), now).turnDeadline! - now).toBe(TURN);
  });

  it('garde la même échéance d’une vue à l’autre, malgré le réseau', () => {
    // Sinon la jauge, qui repart quand l'échéance change, sauterait à chaque coup.
    const first = onPhoneClock(sent(0), SERVER + 35_040).turnDeadline;
    for (const [at, delay] of [[4_000, 90], [9_000, 15], [15_000, 900]]) {
      expect(onPhoneClock(sent(at), SERVER + 35_000 + at + delay).turnDeadline).toBe(first);
    }
  });

  it('se corrige quand la première vue avait traîné', () => {
    onPhoneClock(sent(0), SERVER + 35_000 + 2_000);
    const now = SERVER + 35_000 + 5_020;
    expect(onPhoneClock(sent(5_000), now).turnDeadline! - now).toBe(TURN - 5_000);
  });

  it('se corrige quand le téléphone se remet à l’heure en pleine partie', () => {
    onPhoneClock(sent(0), SERVER - 35_000);
    const now = SERVER + 5_000;
    expect(onPhoneClock(sent(5_000), now).turnDeadline! - now).toBe(TURN - 5_000);
  });

  it('ne change rien aux vues d’un serveur d’avant, ni à une table sans minuteur', () => {
    const old = { code: 'ABCD', turnDeadline: SERVER } as GameView;
    expect(onPhoneClock(old, SERVER)).toBe(old);
    const untimed = sent(0, null);
    expect(onPhoneClock(untimed, SERVER)).toBe(untimed);
  });
});
