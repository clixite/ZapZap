import { inspect } from 'node:util';
import type { Server, Socket } from 'socket.io';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cardId, type GameState } from '@zapzap/shared';
import { Room } from '../src/rooms/Room';

/**
 * Ce qui sort du serveur pendant une partie entière.
 *
 * La graine rejoue tout le battage et le talon dit la suite : l'un comme l'autre
 * donneraient la manche à qui les lirait. On écoute donc une vraie table du
 * premier au dernier coup — vues de chacun, événements, journal public, console —
 * et on y cherche ce qui n'aurait pas dû sortir.
 */

afterEach(() => vi.restoreAllMocks());

/** Les cartes que `playerId` n'a aucun moyen légitime de connaître. */
function hiddenFrom(state: GameState, playerId: string | null): Set<string> {
  const round = state.round;
  if (!round) return new Set();
  const hidden = new Set(round.stock.map(cardId));
  if (state.phase === 'playing') {
    for (const [id, hand] of Object.entries(round.hands)) {
      if (id !== playerId) hand.forEach((card) => hidden.add(cardId(card)));
    }
  }
  for (const event of round.log) {
    if (event.type === 'deal') hidden.delete(cardId(event.upCard));
    if (event.type === 'discard') event.combo.cards.forEach((card) => hidden.delete(cardId(card)));
    if (event.type === 'draw-discard') hidden.delete(cardId(event.card));
  }
  return hidden;
}

/**
 * L'humain sans qui la table dort. Il regarde et reste en pause : le serveur
 * joue pour lui, et la partie va seule jusqu'au bout.
 */
const WATCHER = { id: 'u_alice', pseudo: 'Alice', avatar: '⚡' };

/** Tous les noms de champ et toutes les cartes d'un message, à toute profondeur. */
function contents(value: unknown, keys = new Set<string>(), cards = new Set<string>()) {
  if (typeof value === 'object' && value !== null) {
    const { suit, rank } = value as { suit?: string; rank?: number };
    if (suit !== undefined && rank !== undefined) cards.add(`${suit}${rank}`);
    for (const [key, child] of Object.entries(value)) {
      if (!Array.isArray(value)) keys.add(key);
      contents(child, keys, cards);
    }
  }
  return { keys, cards };
}

describe('le secret du paquet', () => {
  it('ne quitte pas le serveur de toute une partie', async () => {
    const printed: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void printed.push(args.map((a) => inspect(a)).join(' ')));
    }

    let messages = 0;
    const leaks: string[] = [];
    const inspectMessage = (playerId: string | null, name: string, payload: unknown) => {
      messages++;
      const secret = room.state.seed.split(':')[1];
      const { keys, cards } = contents(payload);
      if (JSON.stringify(payload).includes(secret)) leaks.push(`${name} : la graine`);
      for (const key of ['seed', 'stock', 'discardPile', 'hands']) {
        // Les mains abattues d'une annonce sont publiques, c'est tout le jeu.
        if (keys.has(key) && !(key === 'hands' && room.state.round?.zapCall)) leaks.push(`${name} : le champ ${key}`);
      }
      const hidden = hiddenFrom(room.state, playerId);
      for (const card of cards) if (hidden.has(card)) leaks.push(`${name} : la carte ${card}`);
    };

    let finished!: () => void;
    const gameOver = new Promise<void>((resolve) => (finished = resolve));
    const io = {
      to: () => ({ emit: (name: string, payload: unknown) => inspectMessage(null, name, payload) }),
    } as unknown as Server;
    const room: Room = new Room(
      io,
      'ABCD',
      WATCHER,
      {
        onChanged: () => inspectMessage(null, 'game:log', room.state.round?.log ?? []),
        onGameOver: () => finished(),
      },
      { botDelayMs: 0, scoringAutoAdvanceMs: 0 },
    );
    while (room.state.players.length < 4) room.addBot();
    // Des jokers, et chacun écoute la table comme le ferait son téléphone.
    room.apply({ type: 'SET_VARIANTS', playerId: room.state.hostId, variants: { ...room.state.variants, jokers: true } });
    for (const { id } of room.state.players) {
      const emit = (name: string, payload: unknown) => inspectMessage(id, name, payload);
      room.attach(id, { emit, join: () => {}, leave: () => {} } as unknown as Socket);
    }
    room.apply({ type: 'START_GAME', playerId: room.state.hostId });
    room.apply({ type: 'SET_AWAY', playerId: WATCHER.id, away: true });
    await gameOver;

    expect(room.state.seed).toMatch(/^ABCD:[0-9a-f]{32}$/);
    expect(leaks).toEqual([]);
    expect(messages).toBeGreaterThan(500);
    expect(printed).toEqual([]);
    room.dispose();
  }, 60_000);

  it('n’apparaît pas dans la console quand un coup automatique échoue', async () => {
    const printed: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => void printed.push(args.map((a) => inspect(a)).join(' ')));
    const io = { to: () => ({ emit: () => {} }) } as unknown as Server;
    const room = new Room(io, 'ABCD', WATCHER, {}, { botDelayMs: 0 });
    room.addBot();
    room.attach(WATCHER.id, { emit: () => {}, join: () => {}, leave: () => {} } as unknown as Socket);
    room.apply({ type: 'START_GAME', playerId: room.state.hostId });
    room.apply({ type: 'SET_AWAY', playerId: WATCHER.id, away: true });
    // Un état abîmé, comme celui qu'une base corrompue pourrait rendre.
    (room.state as { variants: unknown }).variants = null;
    await vi.waitFor(() => expect(printed.length).toBeGreaterThan(0));
    room.dispose();

    const { seed } = room.state;
    for (const line of printed) expect(line).not.toContain(seed.split(':')[1]);
  });
});
