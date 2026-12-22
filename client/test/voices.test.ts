import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView, TransientEvent } from '@zapzap/shared';
import { EventTicker, TurnCountdown } from '../src/components/LiveFeedback';
import { ZapCallout } from '../src/components/ZapCallout';
import { say, useNarrator } from '../src/store/narrator';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Une seule voix à la table.
 *
 * Le décompte s'annonçait à chaque seconde en coupant la parole : dix messages,
 * chacun interrompant le précédent, et aucun n'allait au bout.
 */

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Les zones que le lecteur d'écran surveille dans ce que le composant rend. */
function liveRegions(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(liveRegions);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const props = (node as { props: Record<string, unknown> }).props;
  const live = props['aria-live'] ?? (['status', 'alert'].includes(props.role as string) ? props.role : null);
  return [...(live ? [String(live)] : []), ...liveRegions(props.children)];
}

const view = { you: 'me', players: [{ id: 'volt', pseudo: 'Volt' }] } as unknown as GameView;

describe('ce que l’écran montre et que le narrateur dit', () => {
  it('le décompte ne s’annonce plus à chaque seconde', () => {
    const clock = mount(TurnCountdown, { deadline: Date.now() + 8_000, mine: true });
    expect(clock.text()).toMatch(/8 s/);
    expect(liveRegions(clock.output())).toEqual([]);
  });

  it('la ligne d’annonce et le voile de ZapZap sont muets', () => {
    const zap: TransientEvent = { type: 'zap-called', playerId: 'volt', success: true };
    const ticker = mount(EventTicker, { view, lastEvent: zap });
    const callout = mount(ZapCallout, { event: zap, nameOf: () => 'Volt' });
    expect(ticker.text() && callout.text()).toBeTruthy();
    expect([...liveRegions(ticker.output()), ...liveRegions(callout.output())]).toEqual([]);
  });
});

describe('la voix', () => {
  it('redit une phrase répétée, et n’efface pas celle qu’on écoute', () => {
    say('À vous de défausser.');
    say('À vous de défausser.');
    say('Plus que 10 secondes pour jouer.', true);
    expect(useNarrator.getState().lines.map((line) => line.urgent)).toEqual([false, false, true]);
    vi.advanceTimersByTime(20_000);
    expect(useNarrator.getState().lines).toEqual([]);
  });
});
