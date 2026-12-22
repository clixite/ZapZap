import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reloadOnce } from '../src/reload';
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
