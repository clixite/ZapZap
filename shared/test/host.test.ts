import { describe, expect, it } from 'vitest';
import { applyAction, botProfile, createGame, isBotId, type GameAction, type GameState } from '../src';

/**
 * Un robot ne tient la barre que s'il n'y a personne d'autre.
 *
 * Il ne lance pas la partie, ne règle rien, n'invite personne : une table
 * dirigée par un robot est une table que plus personne ne peut faire démarrer.
 */
const human = (n: number) => ({ id: `u_${n}`, pseudo: `J${n}`, avatar: '⚡' });

function play(state: GameState, ...actions: GameAction[]): GameState {
  return actions.reduce((current, action) => {
    const result = applyAction(current, action);
    if (!result.ok) throw new Error(`${action.type} refusé : ${result.error}`);
    return result.state;
  }, state);
}

const lobby = () => createGame('ABCD', 'graine', 0, human(0));
const withBot = () => play(lobby(), { type: 'ADD_PLAYER', player: botProfile(0) });

describe('l’hôte est un humain', () => {
  it('dès qu’un humain arrive à une table tenue par un robot', () => {
    const orphan = play(withBot(), { type: 'REMOVE_PLAYER', playerId: 'u_0' });
    expect(isBotId(orphan.hostId)).toBe(true); // il ne reste que lui

    expect(play(orphan, { type: 'ADD_PLAYER', player: human(1) }).hostId).toBe('u_1');
  });

  it('dès qu’un humain arrive à une table dont l’hôte n’est plus là', () => {
    // Un salon enregistré avant ce correctif : l'hôte retiré, personne à sa place.
    const orphan = play(lobby(), { type: 'ADD_PLAYER', player: human(1) }, { type: 'REMOVE_PLAYER', playerId: 'u_1' });
    orphan.hostId = 'u_9';
    orphan.players = [];
    const joined = play(orphan, { type: 'ADD_PLAYER', player: human(1) });
    expect(joined.hostId).toBe('u_1');
    expect(play(joined, { type: 'ADD_PLAYER', player: human(2) }).hostId).toBe('u_1');

    // Un robot qui arrive le premier garde la place au chaud, sans plus.
    const kept = play(orphan, { type: 'ADD_PLAYER', player: botProfile(0) }, { type: 'ADD_PLAYER', player: human(2) });
    expect(kept.hostId).toBe('u_2');
  });

  it('dès qu’un humain déjà assis se reconnecte, sur une table enregistrée avant ce correctif', () => {
    const old = play(
      withBot(),
      { type: 'ADD_PLAYER', player: human(1) },
      { type: 'REMOVE_PLAYER', playerId: 'u_0' },
      { type: 'SET_CONNECTED', playerId: 'u_1', connected: false },
    );
    old.hostId = 'bot:0';
    expect(play(old, { type: 'SET_CONNECTED', playerId: 'u_1', connected: true }).hostId).toBe('u_1');
  });

  it('et le reste : personne ne prend la barre en arrivant ou en revenant', () => {
    const state = play(
      withBot(),
      { type: 'ADD_PLAYER', player: human(1) },
      { type: 'SET_CONNECTED', playerId: 'u_1', connected: false },
      { type: 'SET_CONNECTED', playerId: 'u_1', connected: true },
    );
    expect(state.hostId).toBe('u_0');
  });

  it('un robot n’en hérite pas quand un robot rejoint la table', () => {
    const orphan = play(withBot(), { type: 'REMOVE_PLAYER', playerId: 'u_0' });
    expect(play(orphan, { type: 'ADD_PLAYER', player: botProfile(1) }).hostId).toBe('bot:0');
  });

  it('à l’abandon de l’hôte, un joueur présent passe avant un absent', () => {
    const state = play(
      withBot(),
      { type: 'ADD_PLAYER', player: human(1) },
      { type: 'ADD_PLAYER', player: human(2) },
      { type: 'START_GAME', playerId: 'u_0' },
      { type: 'SET_CONNECTED', playerId: 'u_1', connected: false },
      { type: 'FORFEIT', playerId: 'u_0' },
    );
    expect(state.hostId).toBe('u_2');
  });

  it('mais celui qui a abandonné ne la reprend pas en revenant voir', () => {
    const state = play(
      withBot(),
      { type: 'ADD_PLAYER', player: botProfile(1) },
      { type: 'START_GAME', playerId: 'u_0' },
      { type: 'FORFEIT', playerId: 'u_0' },
      { type: 'SET_CONNECTED', playerId: 'u_0', connected: false },
      { type: 'SET_CONNECTED', playerId: 'u_0', connected: true },
    );
    expect(isBotId(state.hostId)).toBe(true);
  });
});

describe('passer la barre', () => {
  it('au salon comme en jeu, à un humain encore en lice', () => {
    const state = play(withBot(), { type: 'ADD_PLAYER', player: human(1) }, { type: 'PASS_HOST', playerId: 'u_1' });
    expect(state.hostId).toBe('u_1');
  });

  it('jamais à un robot, ni à un inconnu', () => {
    expect(applyAction(withBot(), { type: 'PASS_HOST', playerId: 'bot:0' }).ok).toBe(false);
    expect(applyAction(withBot(), { type: 'PASS_HOST', playerId: 'u_9' }).ok).toBe(false);
  });
});
