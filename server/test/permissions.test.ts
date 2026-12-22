import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cardId, DEFAULT_VARIANTS, isBotId } from '@zapzap/shared';
import type { Room } from '../src/rooms/Room';
import { awaitedId, expectOk, join, refusal, seat, startServer, type TestPlayer, type TestServer } from './support/server';

/**
 * Qui a le droit de faire quoi, demandé au serveur par la voie normale.
 *
 * Chaque refus est vérifié deux fois : le serveur dit non, **et** la table n'a
 * pas bougé. Un refus poli après avoir agi serait pire qu'une acceptation.
 */

let server: TestServer;

beforeEach(async () => {
  server = await startServer();
});

afterEach(async () => {
  await server.stop();
});

/** Ce qu'une action interdite pourrait changer, figé pour comparaison. */
function snapshot(room: Room): string {
  const { players, variants, pace, visibility, phase, hostId, round, roundIndex } = room.state;
  return JSON.stringify({ players, variants, pace, visibility, phase, hostId, round, roundIndex });
}

describe('ce qui appartient à l’hôte', () => {
  /** Alice est hôte ; Bob et Carole sont invités ; un robot complète la table. */
  async function lobby() {
    const { players, room } = await seat(server, 'alice', 'bob', 'carole');
    expectOk(await players[0].emit('room:addBot'));
    const bot = room.state.players.find((p) => isBotId(p.id))!;
    return { host: players[0], guest: players[1], third: players[2], bot, room };
  }

  type Table = Awaited<ReturnType<typeof lobby>>;
  const HOST_ACTIONS: [string, string, (t: Table) => unknown][] = [
    ['ajouter un robot', 'room:addBot', () => undefined],
    ['retirer un robot', 'room:removeBot', (t) => ({ playerId: t.bot.id })],
    ['exclure un joueur', 'room:kick', (t) => ({ playerId: t.third.id })],
    ['changer le rythme', 'room:setPace', () => ({ pace: 'async' })],
    ['ouvrir la table à tous', 'room:setVisibility', () => ({ visibility: 'public' })],
    ['changer les règles', 'room:setVariants', () => ({ variants: { ...DEFAULT_VARIANTS, zapThreshold: 7 } })],
    ['lancer la partie', 'game:start', () => undefined],
  ];

  it.each(HOST_ACTIONS)('%s : refusé à un invité, accordé à l’hôte', async (_name, event, payload) => {
    const table = await lobby();
    const before = snapshot(table.room);

    expect(refusal(await table.guest.emit(event, payload(table)))).toBe('NOT_HOST');
    expect(snapshot(table.room)).toBe(before);

    expect(refusal(await table.host.emit(event, payload(table)))).toBeNull();
    expect(snapshot(table.room)).not.toBe(before);
  });

  it('retirer un robot ne retire jamais un humain, même demandé par l’hôte', async () => {
    const { host, third, room } = await lobby();
    const before = snapshot(room);
    expect(refusal(await host.emit('room:removeBot', { playerId: third.id }))).toBe('INVALID_PAYLOAD');
    expect(snapshot(room)).toBe(before);
  });

  it('l’exclu ne reçoit plus rien de la table', async () => {
    const { host, third } = await lobby();
    expectOk(await host.emit('room:kick', { playerId: third.id }));
    const last = await third.emit('room:openTables');
    expect(last.ok).toBe(true);
    third.received.length = 0;

    expectOk(await host.emit('room:addBot'));
    expectOk(await host.emit('game:start'));
    expectOk(await third.emit('room:openTables'));
    expect(third.received.map((p) => p.event)).toEqual(['accusé de room:openTables']);
  });

  it('en direct, lui seul passe à la manche suivante', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    const [host, guest] = players;
    expectOk(await host.emit('game:start'));
    room.apply({ type: 'DEAL', playerId: awaitedId(room.state), handSize: 3 });
    const caller = awaitedId(room.state);
    room.state.round!.hands[caller] = [{ suit: 'S', rank: 1 }];
    expect(room.apply({ type: 'CALL_ZAP', playerId: caller }).ok).toBe(true);

    expect(refusal(await guest.emit('game:nextRound'))).toBe('NOT_HOST');
    expect(room.state.phase).toBe('round-scoring');
    expect(refusal(await host.emit('game:nextRound'))).toBeNull();
    expect(room.state.phase).toBe('dealing');
  });
});

describe('chacun son tour', () => {
  /** Une manche distribuée, en asynchrone : personne n'est joué d'office. */
  async function dealt(): Promise<{ current: TestPlayer; other: TestPlayer; room: Room }> {
    const { players, room } = await seat(server, 'alice', 'bob');
    expectOk(await players[0].emit('room:setPace', { pace: 'async' }));
    expectOk(await players[0].emit('game:start'));
    const dealer = players.find((p) => p.id === awaitedId(room.state))!;
    const waiting = players.find((p) => p !== dealer)!;
    expect(refusal(await waiting.emit('game:deal', { handSize: 5 }))).toBe('NOT_DEALER');
    expectOk(await dealer.emit('game:deal', { handSize: 5 }));
    // À deux, celui qui n'a pas donné ouvre la manche.
    return { current: waiting, other: dealer, room };
  }

  it('poser et annoncer attendent son tour', async () => {
    const { other, room } = await dealt();
    // De quoi annoncer sans que la main y soit pour rien : seul le tour manque.
    room.state.round!.hands[other.id] = [{ suit: 'S', rank: 1 }];
    const before = snapshot(room);
    expect(refusal(await other.emit('game:discard', { cardIds: ['S1'] }))).toBe('NOT_YOUR_TURN');
    expect(refusal(await other.emit('game:zap'))).toBe('NOT_YOUR_TURN');
    expect(snapshot(room)).toBe(before);
  });

  it('piocher aussi, au talon comme dans la défausse', async () => {
    const { current, other, room } = await dealt();
    const hand = room.state.round!.hands[current.id];
    expectOk(await current.emit('game:discard', { cardIds: [cardId(hand[0])] }));

    // La table attend une pioche — mais pas la sienne.
    const open = cardId(room.state.round!.lastDiscard!.combo.cards[0]);
    const before = snapshot(room);
    expect(refusal(await other.emit('game:draw', { source: 'stock' }))).toBe('NOT_YOUR_TURN');
    expect(refusal(await other.emit('game:draw', { source: 'discard', cardId: open }))).toBe('NOT_YOUR_TURN');
    expect(snapshot(room)).toBe(before);

    expect(refusal(await current.emit('game:draw', { source: 'stock' }))).toBeNull();
  });

  it('qui n’est à aucune table ne joue nulle part', async () => {
    const { room } = await dealt();
    const outsider = await join(server, 'curieuse');
    const before = snapshot(room);
    expect(refusal(await outsider.emit('game:draw', { source: 'stock' }))).toBe('NOT_IN_ROOM');
    expect(refusal(await outsider.emit('game:zap'))).toBe('NOT_IN_ROOM');
    expect(refusal(await outsider.emit('game:log'))).toBe('NOT_IN_ROOM');
    expect(snapshot(room)).toBe(before);
  });
});
