import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView, TransientEvent } from '@zapzap/shared';
import { useLobbyVoice } from '../src/hooks/useNarration';
import { useGame } from '../src/store/game';
import { say, useNarrator } from '../src/store/narrator';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Ce qui a marché, à l'oreille.
 *
 * « Enregistré », « Copié », quelqu'un qui s'assoit : tout cela ne changeait
 * qu'un mot à l'écran, et l'hôte sans écran ne savait pas s'il pouvait commencer.
 */

const view = {
  code: 'KRTL',
  you: 'moi',
  phase: 'lobby',
  players: [
    { id: 'moi', pseudo: 'Marc' },
    { id: 'ami', pseudo: 'Nour' },
  ],
} as unknown as GameView;
const said = () => useNarrator.getState().lines.map((line) => line.text);
const happens = (event: Partial<TransientEvent>) => useGame.setState({ lastEvent: event as TransientEvent });

beforeEach(() => {
  useNarrator.setState({ lines: [] });
  useGame.setState({ serverView: view, lastEvent: null });
});

describe('les confirmations', () => {
  it('se disent sans la coche, qui se lirait comme un mot', () => {
    say('Enregistré ✓');
    expect(said()).toEqual(['Enregistré']);
  });

  it('au salon, on entend qui arrive et qui repart — mais pas soi-même', () => {
    happens({ type: 'player-joined', playerId: 'ancien', pseudo: 'Ancien' });
    const lobby = mount(() => void useLobbyVoice(), {});
    happens({ type: 'player-joined', playerId: 'moi', pseudo: 'Marc' });
    happens({ type: 'player-joined', playerId: 'ami', pseudo: 'Nour' });
    happens({ type: 'player-left', playerId: 'ami', pseudo: 'Nour' });
    expect(said()).toEqual(['Nour rejoint la table', 'Nour quitte la table']);
    lobby.unmount();
    happens({ type: 'player-joined', playerId: 'ami', pseudo: 'Nour' });
    expect(said()).toHaveLength(2);
  });
});
