import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnCountdown } from '../src/components/LiveFeedback';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Une table où personne ne joue ne doit rien coûter.
 *
 * Le compte à rebours se redessinait quatre fois par seconde pendant tout le
 * tour, avec une transition plus longue que l'intervalle : le téléphone, tenu
 * éveillé par le verrou d'écran, recalculait la page à chaque image pour rien.
 */

const START = 1_000_000;
const counted = () => {
  let renders = 0;
  const view = mount((props: { deadline: number; mine: boolean }) => (renders++, TurnCountdown(props)), {
    deadline: START + 45_000,
    mine: true,
  });
  return { view, renders: () => renders };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => void vi.useRealTimers());

describe('le compte à rebours du tour', () => {
  it('ne se redessine pas tant que rien ne presse', () => {
    const { renders } = counted();
    const first = renders();
    vi.advanceTimersByTime(34_000);
    expect(renders()).toBe(first);
  });

  it('compte les dix dernières secondes, une par une', () => {
    const { view, renders } = counted();
    vi.advanceTimersByTime(34_900);
    expect(view.text().trim()).toBe('');
    const calm = renders();
    vi.advanceTimersByTime(200);
    expect(view.text().trim()).toMatch(/^10 s/);
    vi.advanceTimersByTime(3_000);
    expect(view.text().trim()).toMatch(/^7 s/);
    vi.advanceTimersByTime(20_000);
    expect(view.text().trim()).toMatch(/^0 s/);
    expect(renders() - calm).toBeLessThanOrEqual(12);
  });

  it('repart en silence quand le tour change', () => {
    const { view } = counted();
    vi.advanceTimersByTime(40_000);
    expect(view.text().trim()).toMatch(/^5 s/);
    view.update({ deadline: START + 85_000 });
    expect(view.text().trim()).toBe('');
  });
});
