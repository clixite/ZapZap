import type { GameView, TransientEvent } from '@zapzap/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventTicker, useEmoteBubbles } from '../src/components/LiveFeedback';
import { ZapCallout } from '../src/components/ZapCallout';
import { useTableSounds } from '../src/hooks/useTableSounds';
import { createTimers } from '../src/hooks/useTimers';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));
const heard: string[] = [];
vi.mock('../src/audio', () => ({ play: (name: string) => heard.push(name), isMuted: () => true }));

/**
 * Ce qui s'affiche un instant doit s'effacer, même si la table continue.
 *
 * Le défaut ne se voyait que lorsqu'un **autre** événement suivait dans la
 * foulée : c'est-à-dire toujours, contre des robots qui jouent toutes les 0,8 s.
 */

const zap: TransientEvent = { type: 'zap-called', playerId: 'lea', success: true };
const emote = (playerId: string): TransientEvent => ({ type: 'emote', playerId, emote: 'clap' });
const dealt: TransientEvent = { type: 'dealt', dealerId: 'tom', handSize: 5 };
const view = { you: 'moi', players: [{ id: 'lea', pseudo: 'Léa' }, { id: 'tom', pseudo: 'Tom' }] } as unknown as GameView;

beforeEach(() => {
  vi.useFakeTimers();
  heard.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('le voile de l’annonce', () => {
  const start = () => mount(ZapCallout, { event: zap as TransientEvent | null, nameOf: () => 'Léa' });

  it('montre le nom, puis le verdict, puis s’efface', () => {
    const callout = start();
    expect(callout.text()).toContain('Léa');
    expect(callout.text()).not.toContain('Réussi');
    vi.advanceTimersByTime(1_000);
    expect(callout.text()).toContain('Réussi');
    vi.advanceTimersByTime(1_500);
    expect(callout.output()).toBeNull();
  });

  it('s’efface aussi quand la donne suivante arrive une seconde après', () => {
    const callout = start();
    vi.advanceTimersByTime(1_000);
    callout.update({ event: dealt });
    expect(callout.text()).toContain('Réussi');
    vi.advanceTimersByTime(1_500);
    expect(callout.output()).toBeNull();
  });

  it('livre son verdict même si une réaction s’intercale avant', () => {
    const callout = start();
    vi.advanceTimersByTime(300);
    callout.update({ event: emote('tom') });
    vi.advanceTimersByTime(700);
    expect(callout.text()).toContain('Réussi');
    vi.advanceTimersByTime(1_500);
    expect(callout.output()).toBeNull();
  });
});

describe('les bulles de réaction', () => {
  const Bubbles = ({ event }: { event: TransientEvent | null }) => Object.keys(useEmoteBubbles(event)).join('+');

  it('s’effacent même si quelqu’un joue entre-temps', () => {
    const bubbles = mount(Bubbles, { event: emote('lea') as TransientEvent | null });
    expect(bubbles.text()).toBe('lea');
    vi.advanceTimersByTime(800);
    bubbles.update({ event: { type: 'drew-stock', playerId: 'tom' } });
    vi.advanceTimersByTime(2_000);
    expect(bubbles.text()).toBe('');
  });

  it('vivent chacune leur durée', () => {
    const bubbles = mount(Bubbles, { event: emote('lea') as TransientEvent | null });
    vi.advanceTimersByTime(2_000);
    bubbles.update({ event: emote('tom') });
    expect(bubbles.text()).toBe('lea+tom');
    vi.advanceTimersByTime(700);
    expect(bubbles.text()).toBe('tom');
    vi.advanceTimersByTime(2_000);
    expect(bubbles.text()).toBe('');
  });
});

describe('la ligne d’annonce', () => {
  it('s’efface même si l’événement suivant n’a rien à dire', () => {
    const ticker = mount(EventTicker, { view, lastEvent: { type: 'drew-stock', playerId: 'lea' } as TransientEvent | null });
    expect(ticker.text()).toContain('Léa');
    vi.advanceTimersByTime(1_000);
    ticker.update({ lastEvent: emote('tom') });
    vi.advanceTimersByTime(3_000);
    expect(ticker.text()).toBe('');
  });
});

describe('le son du verdict', () => {
  const Sounds = ({ event }: { event: TransientEvent | null }) => {
    useTableSounds(event, 'moi');
    return null;
  };

  it('se joue même si un événement suit l’annonce', () => {
    const table = mount(Sounds, { event: zap as TransientEvent | null });
    expect(heard).toEqual(['zapCall']);
    vi.advanceTimersByTime(300);
    table.update({ event: emote('tom') });
    vi.advanceTimersByTime(700);
    expect(heard).toEqual(['zapCall', 'zapWin']);
  });

  it('passe avant celui de l’élimination, que le serveur annonce pourtant en premier', () => {
    const table = mount(Sounds, { event: { type: 'player-eliminated', playerId: 'tom' } as TransientEvent | null });
    table.update({ event: { ...zap, success: false } });
    expect(heard).toEqual(['zapCall']);
    vi.advanceTimersByTime(2_000);
    expect(heard).toEqual(['zapCall', 'zapFail', 'eliminated']);
  });

  it('se tait si l’on a quitté la table', () => {
    const table = mount(Sounds, { event: zap as TransientEvent | null });
    table.unmount();
    vi.advanceTimersByTime(2_000);
    expect(heard).toEqual(['zapCall']);
  });
});

describe('des minuteries nommées', () => {
  it('ne remplacent que leur homonyme', () => {
    const timers = createTimers();
    const fired: string[] = [];
    timers.set('a', 100, () => fired.push('a1'));
    timers.set('b', 100, () => fired.push('b'));
    timers.set('a', 200, () => fired.push('a2'));
    vi.advanceTimersByTime(300);
    expect(fired).toEqual(['b', 'a2']);
  });
});
