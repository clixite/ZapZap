import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Room } from '../src/rooms/Room';
import { expectOk, seat, startServer, type TestServer } from './support/server';

/** Quand une table sans personne se ferme — et quand elle doit rester. */

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
let server: TestServer;

beforeEach(async () => {
  server = await startServer();
});

afterEach(async () => {
  await server.stop();
});

function emptyTable(pace: 'live' | 'async'): Room {
  const room = server.rooms.create({ id: 'u_a', pseudo: 'a', avatar: '⚡' });
  room.apply({ type: 'ADD_PLAYER', player: { id: 'u_b', pseudo: 'b', avatar: '⚡' } });
  room.apply({ type: 'SET_PACE', playerId: 'u_a', pace });
  room.apply({ type: 'START_GAME', playerId: 'u_a' });
  return room;
}

describe('le balayage des tables vides', () => {
  it('ferme une partie en direct abandonnée, pas une partie « chacun son heure »', () => {
    const live = emptyTable('live');
    const slow = emptyTable('async');

    server.rooms.sweep(Date.now() + 60_000);
    expect(server.rooms.get(live.code)).toBeDefined();

    server.rooms.sweep(Date.now() + 2 * HOUR);
    expect(server.rooms.get(live.code)).toBeUndefined();
    // Vide deux heures, ou trois jours : c'est son état normal.
    expect(server.rooms.get(slow.code)).toBeDefined();
    server.rooms.sweep(Date.now() + 3 * DAY);
    expect(server.rooms.get(slow.code)).toBeDefined();

    server.rooms.sweep(Date.now() + 30 * DAY);
    expect(server.rooms.get(slow.code)).toBeUndefined();
  });

  it('ne ferme jamais une table où quelqu’un est présent', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    server.rooms.sweep(Date.now() + 30 * DAY);
    expect(server.rooms.get(room.code)).toBe(room);
    expectOk(await players[0].emit('room:addBot'));
  });
});
