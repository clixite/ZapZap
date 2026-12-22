import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ack, OpenTable } from '@zapzap/shared';
import { createApp } from '../src/app';
import { signToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { RoomManager } from '../src/rooms/RoomManager';
import { registerHandlers } from '../src/sockets/handlers';

/**
 * Le salon ouvert par « Jouer maintenant » et quitté avant que quiconque arrive.
 *
 * Une table publique dont l'occupant est parti ressemble à une table ouverte :
 * si on la propose encore, le joueur suivant attend un hôte qui ne reviendra
 * pas — soit exactement l'impasse que « Jouer maintenant » doit éviter.
 */

let http: HttpServer;
let ioServer: Server;
let rooms: RoomManager;
let db: Db;
let url: string;
const clients: ClientSocket[] = [];

beforeEach(async () => {
  db = openDatabase(':memory:');
  http = createServer(createApp(db, () => rooms));
  ioServer = new Server(http, { cors: { origin: false } });
  // Un délai de grâce long : on veut observer la table *pendant* l'absence,
  // pas après que le serveur a déjà libéré le siège.
  rooms = new RoomManager(ioServer, db, { botDelayMs: 1, disconnectGraceMs: 60_000 });
  registerHandlers({ io: ioServer, rooms, users: new UsersRepo(db) });
  await new Promise<void>((resolve) => http.listen(0, resolve));
  url = `http://localhost:${(http.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  rooms.stop();
  ioServer.close();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  db.close();
});

async function player(pseudo: string) {
  const id = `u_${pseudo}`;
  const users = new UsersRepo(db);
  if (!users.get(id)) users.create(id, pseudo, '⚡');
  const socket = connect(url, { auth: { token: signToken(id) }, transports: ['websocket'] });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  const emit = <T,>(event: string, payload?: unknown) =>
    new Promise<Ack<T>>((resolve) => {
      if (payload === undefined) socket.emit(event, resolve);
      else socket.emit(event, payload, resolve);
    });
  return { id, socket, emit };
}

function ok<T>(ack: Ack<T>): T {
  if (!ack.ok) throw new Error(`Refusé : ${ack.error.code}`);
  return ack as T;
}

async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition jamais remplie');
}

type Quick = { code: string; created: boolean };

describe('le salon d’une partie rapide', () => {
  it('n’est plus proposé dès que son seul occupant a perdu la connexion', async () => {
    const alice = await player('alice');
    const { code } = ok(await alice.emit<Quick>('room:quickMatch'));
    alice.socket.disconnect();
    await until(() => rooms.get(code)!.connectedCount() === 0);

    const bob = await player('bob');
    expect(ok(await bob.emit<{ tables: OpenTable[] }>('room:openTables')).tables).toHaveLength(0);
    const quick = ok(await bob.emit<Quick>('room:quickMatch'));
    expect(quick.created).toBe(true);
    expect(quick.code).not.toBe(code);
  });

  it('attend quand même son occupant : à son retour, il retrouve la même table, de nouveau ouverte', async () => {
    const alice = await player('alice');
    const { code } = ok(await alice.emit<Quick>('room:quickMatch'));
    alice.socket.disconnect();
    await until(() => rooms.get(code)!.connectedCount() === 0);

    const back = await player('alice');
    ok(await back.emit('room:join', { code }));
    const bob = await player('bob');
    const quick = ok(await bob.emit<Quick>('room:quickMatch'));
    expect(quick).toMatchObject({ code, created: false });
  });

  it('disparaît quand son dernier humain le quitte de lui-même, robots compris', async () => {
    const alice = await player('alice');
    const { code } = ok(await alice.emit<Quick>('room:quickMatch'));
    ok(await alice.emit('room:addBot'));
    ok(await alice.emit('room:leave'));

    expect(rooms.get(code)).toBeUndefined();
    const saved = db.prepare('SELECT COUNT(*) AS n FROM live_rooms WHERE code = ?').get(code) as { n: number };
    expect(saved.n).toBe(0);
    // Le code ne doit pas ouvrir sur un salon sans hôte, que personne ne pourrait lancer.
    const bob = await player('bob');
    const ack = await bob.emit('room:join', { code });
    expect(ack.ok ? null : ack.error.code).toBe('ROOM_NOT_FOUND');
  });

  it('reste ouvert si quelqu’un d’autre y est encore', async () => {
    const alice = await player('alice');
    const { code } = ok(await alice.emit<Quick>('room:quickMatch'));
    const bob = await player('bob');
    expect(ok(await bob.emit<Quick>('room:quickMatch')).code).toBe(code);
    ok(await alice.emit('room:leave'));

    expect(rooms.get(code)?.state.hostId).toBe(bob.id);
    const carol = await player('carol');
    expect(ok(await carol.emit<Quick>('room:quickMatch')).code).toBe(code);
  });
});
