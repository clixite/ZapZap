import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inRound, reloadOnce } from '../src/reload';
import { fakeBrowser } from './browser';

/**
 * Se recharger soi-même répare un fichier disparu. Le faire deux fois de suite
 * enfermerait le joueur dans une page qui clignote.
 */

let reload: ReturnType<typeof fakeBrowser>['reload'];
beforeEach(() => {
  vi.useFakeTimers();
  reload = fakeBrowser().reload;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('recharge la première fois, puis laisse l’erreur se montrer', () => {
  expect(reloadOnce()).toBe(true);
  vi.advanceTimersByTime(10_000);
  expect(reloadOnce()).toBe(false);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('recharge de nouveau à la publication suivante', () => {
  reloadOnce();
  vi.advanceTimersByTime(60 * 60_000);
  expect(reloadOnce()).toBe(true);
});

it('ne recharge pas sans mémoire pour s’arrêter', () => {
  vi.stubGlobal('sessionStorage', {
    getItem: () => null,
    setItem: () => {
      throw new Error('refusé');
    },
  });
  expect(reloadOnce()).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});

it('ne recharge pas sans réseau : le navigateur afficherait sa page à lui', () => {
  vi.stubGlobal('navigator', { onLine: false });
  expect(reloadOnce()).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});

describe('installer une nouvelle version', () => {
  /** Une page tout juste ouverte : le module retient l'instant et les gestes. */
  const freshPage = async () => {
    vi.resetModules();
    return (await import('../src/reload')).mayReload;
  };

  it('rouvrir l’application sur sa table : tout de suite, tant qu’on n’a rien touché', async () => {
    const mayReload = await freshPage();
    expect(mayReload(undefined)).toBe(true);
    expect(mayReload('playing')).toBe(true);
  });

  it('un geste a été fait : la manche se termine d’abord', async () => {
    const mayReload = await freshPage();
    window.dispatchEvent(new Event('pointerdown'));
    expect(mayReload('playing')).toBe(false);
    expect(mayReload('dealing')).toBe(false);
    expect(mayReload('round-scoring')).toBe(true);
    expect(mayReload('game-over')).toBe(true);
    expect(mayReload(undefined)).toBe(true);
  });

  it('passé le lancement, aussi', async () => {
    const mayReload = await freshPage();
    vi.advanceTimersByTime(31_000);
    expect(mayReload('playing')).toBe(false);
    expect(mayReload('round-scoring')).toBe(true);
  });

  it('le bandeau ne se montre que pendant une manche', () => {
    expect((['lobby', 'dealing', 'playing', 'round-scoring', 'game-over'] as const).filter(inRound)).toEqual([
      'dealing',
      'playing',
    ]);
  });
});
