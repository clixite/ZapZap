import type { Server } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { stillAwaited, waitingTables } from '../src/push/awaited';
import { PushService, PUSH_COOLDOWN_MS, REMINDER_TICK_MS } from '../src/push/push';
import { notifyGameOver } from '../src/rooms/gameOverNotice';
import type { Room } from '../src/rooms/Room';
import { RoomManager } from '../src/rooms/RoomManager';
import { notifyTurn } from '../src/rooms/turnNotice';
import { giveTurnTo } from './helpers/bench';

/**
 * Engagé à plusieurs tables, un joueur doit voir chacune de celles qui
 * l'attendent : il est exclu d'une partie où il ne joue pas pendant un jour.
 * Même montage que `index.ts`, au vrai service de push près.
 */
const MINUTE = 60_000;
const FCM = 'https://fcm.googleapis.com/fcm/send/';
let db: Db;
let push: PushService;
let rooms: RoomManager;
let sent: { title: string; url: string; table?: string; waiting?: number; silent?: boolean }[];

const player = (name: string) => ({ id: `u_${name}`, pseudo: name, avatar: '⚡' });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Une table où tout le monde est parti, et qui se met à attendre Alice. */
async function table(): Promise<Room> {
  const room = rooms.create(player('alice'));
  room.apply({ type: 'ADD_PLAYER', player: player('bob') });
  room.apply({ type: 'SET_PACE', playerId: 'u_alice', pace: 'async' });
  room.apply({ type: 'START_GAME', playerId: 'u_alice' });
  giveTurnTo(room, 'u_alice');
  for (const id of ['u_bob', 'u_alice']) room.apply({ type: 'SET_CONNECTED', playerId: id, connected: false });
  await pass(0);
  return room;
}
const ringing = () => sent.filter((call) => !call.silent);

beforeEach(() => {
  vi.useFakeTimers();
  db = openDatabase(':memory:');
  const users = new UsersRepo(db);
  for (const name of ['alice', 'bob']) users.create(`u_${name}`, name, '⚡');
  push = new PushService(db, (id) => waitingTables(rooms, id));
  push.subscribe('u_alice', { endpoint: `${FCM}alice`, keys: { p256dh: 'p', auth: 'a' } }, 'fr');
  sent = [];
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async (_target, payload) => {
    sent.push(JSON.parse(String(payload)) as (typeof sent)[number]);
    return { statusCode: 201, body: '', headers: {} };
  });
  const io = { to: () => ({ emit: () => {} }), sockets: { sockets: new Map() } } as unknown as Server;
  rooms = new RoomManager(io, db, { botDelayMs: 1e8 }, undefined, (room, id) => {
    void notifyTurn(push, room, id, (who) => stillAwaited(rooms, who));
  });
});
afterEach(() => {
  rooms.stop();
  push.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

describe('trois tables qui m’attendent, à une minute d’intervalle', () => {
  let codes: string[];
  beforeEach(async () => {
    codes = [];
    for (let i = 0; i < 3; i++) {
      codes.push((await table()).code);
      await pass(MINUTE);
    }
  });

  it('chacune le dit, sous son nom, et mène à elle', () => {
    expect(sent.map((call) => call.table)).toEqual(codes);
    expect(sent.map((call) => call.url)).toEqual(codes.map((code) => `/table/${code}`));
  });

  it('le téléphone ne sonne qu’une fois', () => {
    expect(ringing().map((call) => call.table)).toEqual([codes[0]]);
  });

  it('dit combien m’attendent, pour la pastille de l’icône', () => {
    expect(sent.map((call) => call.waiting)).toEqual([1, 2, 3]);
  });

  it('sonne encore une fois à la fin du silence si je ne suis pas venu, puis se tait', async () => {
    await pass(PUSH_COOLDOWN_MS + REMINDER_TICK_MS);
    expect(sent).toHaveLength(4);
    expect(ringing()).toHaveLength(2);
    expect(codes).toContain(ringing()[1].table);
    await pass(10 * PUSH_COOLDOWN_MS);
    expect(sent).toHaveLength(4);
  });

  it('… et pas si je suis venu', async () => {
    push.cancelReminder('u_alice');
    await pass(10 * PUSH_COOLDOWN_MS);
    expect(ringing()).toHaveLength(1);
  });
});

it('une table où j’ai joué et qui m’attend de nouveau se redit sans attendre', async () => {
  const room = await table();
  room.apply({ type: 'SET_CONNECTED', playerId: 'u_alice', connected: true });
  room.apply({ type: 'DEAL', playerId: 'u_alice', handSize: 5 });
  giveTurnTo(room, 'u_bob');
  await pass(MINUTE);
  room.apply({ type: 'SET_CONNECTED', playerId: 'u_alice', connected: false });
  giveTurnTo(room, 'u_alice');
  room.apply({ type: 'SET_CONNECTED', playerId: 'u_bob', connected: false });
  await pass(0);
  expect(sent.map((call) => [call.table, call.silent ?? false])).toEqual([[room.code, false], [room.code, true]]);
});

it('la fin d’une partie remplace le tour qu’elle attendait : c’est la même table', async () => {
  const room = await table();
  notifyGameOver(push, { state: { ...room.state, players: room.state.players.map((p, i) => ({ ...p, finishRank: i + 1 })) } }, () => null);
  await pass(0);
  expect(sent.map((call) => [call.table, call.url])).toEqual([[room.code, `/table/${room.code}`], [room.code, '/historique']]);
});
