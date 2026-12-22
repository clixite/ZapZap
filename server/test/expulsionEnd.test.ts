import type { Server } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { config } from '../src/config';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { stillAwaited } from '../src/push/awaited';
import { PushService } from '../src/push/push';
import { notifyGameOver } from '../src/rooms/gameOverNotice';
import { recordGameOver } from '../src/rooms/recordGameOver';
import type { Room } from '../src/rooms/Room';
import { EXPULSION_KEPT_MS, RoomManager } from '../src/rooms/RoomManager';
import { bringToScoring, giveTurnTo } from './helpers/bench';

/**
 * Une partie qui finit parce qu'un joueur a été exclu finit une seule fois.
 *
 * Elle est gardée plusieurs jours pour être montrée, et relue à chaque
 * redémarrage : ni l'historique, ni les victoires, ni l'avis de fin ne doivent
 * se répéter pour autant. Même montage que `index.ts`.
 */
const LIMIT = config.asyncTurnLimitMs;
const FCM = 'https://fcm.googleapis.com/fcm/send/';
let db: Db;
let push: PushService;
let rooms: RoomManager;
let sent: string[];

const open = () => {
  const io = { to: () => ({ emit: () => {} }), sockets: { sockets: new Map() } } as unknown as Server;
  const users = new UsersRepo(db);
  return new RoomManager(io, db, { botDelayMs: 1e8, restoreSpreadMs: 0 }, (room) => {
    recordGameOver(users, room);
    notifyGameOver(push, room, (id) => stillAwaited(rooms, id));
  });
};
const player = (name: string) => ({ id: `u_${name}`, pseudo: name, avatar: '⚡' });
const rank = (room: Room, name: string) => room.state.players.find((p) => p.pseudo === name)!.finishRank;

/** Tous sont partis, et la table attend Alice. */
function game(others: string[]): Room {
  const room = rooms.create(player('alice'));
  for (const name of others) room.apply({ type: 'ADD_PLAYER', player: player(name) });
  room.apply({ type: 'SET_PACE', playerId: 'u_alice', pace: 'async' });
  room.apply({ type: 'START_GAME', playerId: 'u_alice' });
  giveTurnTo(room, 'u_alice');
  for (const name of ['alice', ...others]) room.apply({ type: 'SET_CONNECTED', playerId: `u_${name}`, connected: false });
  return room;
}
const overdue = async () => {
  vi.setSystemTime(Date.now() + LIMIT + 60_000);
  rooms.sweep();
  await vi.advanceTimersByTimeAsync(0);
};
const history = () => db.prepare('SELECT user_id AS who, my_rank AS rank, won FROM game_history ORDER BY user_id').all();
const stats = () => db.prepare('SELECT user_id AS who, games_played AS played, games_won AS won FROM stats WHERE games_played > 0 ORDER BY user_id').all();

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22) });
  db = openDatabase(':memory:');
  push = new PushService(db);
  const users = new UsersRepo(db);
  for (const name of ['alice', 'bob', 'carl']) {
    users.create(`u_${name}`, name, '⚡');
    push.subscribe(`u_${name}`, { endpoint: FCM + name, keys: { p256dh: 'p', auth: 'a' } }, 'fr');
  }
  sent = [];
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async (target, payload) => {
    sent.push(`${target.endpoint.slice(FCM.length)} : ${(JSON.parse(String(payload)) as { body: string }).body}`);
    return { statusCode: 201, body: '', headers: {} };
  });
  rooms = open();
});
afterEach(() => {
  rooms.stop();
  push.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

describe('une partie finie par une exclusion', () => {
  it('s’enregistre une fois, l’exclu dernier même s’il menait', async () => {
    const room = game(['bob']);
    room.state.players.find((p) => p.pseudo === 'bob')!.totalScore = 90;
    await overdue();
    expect(room.state.phase).toBe('game-over');

    const lines = [
      { who: 'u_alice', rank: 2, won: 0 },
      { who: 'u_bob', rank: 1, won: 1 },
    ];
    const totals = [
      { who: 'u_alice', played: 1, won: 0 },
      { who: 'u_bob', played: 1, won: 1 },
    ];
    expect(history()).toEqual(lines);
    expect(stats()).toEqual(totals);

    // Gardée pour être montrée : ni les balayages ni un redémarrage ne la refinissent.
    rooms.sweep();
    rooms.stop();
    rooms = open();
    await overdue();
    expect(rooms.get(room.code)!.state.phase).toBe('game-over');
    expect(history()).toEqual(lines);
    expect(stats()).toEqual(totals);
    expect(sent).toHaveLength(1);
  });

  it('l’avis de fin va au vainqueur ; l’exclu, lui, a déjà son message', async () => {
    const room = game(['bob']);
    await overdue();
    expect(sent).toEqual([`bob : Table ${room.code} — vous avez gagné !`]);
    expect(rooms.expulsionsOf('u_alice')).toEqual([{ code: room.code, pseudo: null }]);
  });

  it('exclu plus tôt, il reste derrière deux vainqueurs à égalité, et n’est pas prévenu de la fin', async () => {
    const room = game(['bob', 'carl']);
    await overdue();
    expect(room.state.phase).toBe('dealing');
    expect(history()).toEqual([]);

    bringToScoring(room);
    for (const p of room.state.players) if (p.pseudo !== 'alice') Object.assign(p, { totalScore: 120, eliminated: true });
    room.apply({ type: 'NEXT_ROUND', playerId: 'u_bob' });
    await vi.advanceTimersByTimeAsync(0);
    expect([rank(room, 'bob'), rank(room, 'carl'), rank(room, 'alice')]).toEqual([1, 1, 3]);
    expect(history()).toHaveLength(3);
    expect(sent.map((line) => line.split(' ')[0]).sort()).toEqual(['bob', 'carl']);
    // Ce n'est pas l'exclusion qui a fini cette partie-là.
    expect(rooms.expulsionsOf('u_bob')).toEqual([]);
  });

  it('l’exclu a supprimé son compte depuis : l’accueil ne montre pas un tiret', async () => {
    const room = game(['bob']);
    await overdue();
    rooms.forgetPlayer('u_alice');
    expect(rooms.expulsionsOf('u_bob')).toEqual([{ code: room.code, pseudo: '—', deleted: true }]);
    expect(rooms.expulsionsOf('u_alice')).toEqual([]);
  });
});

describe('la place qu’elle occupe', () => {
  const MINUTE = 60_000;
  /** Le temps passe comme en vrai : le balayage tourne chaque minute. */
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const stays = async (room: Room) => {
    await pass(EXPULSION_KEPT_MS - 5 * MINUTE);
    expect(rooms.get(room.code)).toBeDefined();
    await pass(10 * MINUTE);
    expect(rooms.get(room.code)).toBeUndefined();
  };
  /** Alice et trois robots : sans elle, plus personne ne fait finir la partie. */
  const withBots = () => {
    const room = rooms.create(player('alice'));
    for (let i = 0; i < 3; i++) room.addBot();
    room.apply({ type: 'SET_PACE', playerId: 'u_alice', pace: 'async' });
    room.apply({ type: 'START_GAME', playerId: 'u_alice' });
    giveTurnTo(room, 'u_alice');
    room.apply({ type: 'SET_CONNECTED', playerId: 'u_alice', connected: false });
    return room;
  };

  it('est rendue après trois jours, le temps que chacun l’apprenne', async () => {
    const room = game(['bob']);
    await pass(LIMIT + 2 * MINUTE);
    expect(room.state.phase).toBe('game-over');
    await stays(room);
  });

  it('l’est aussi quand il ne reste que des robots, qui ne finiront jamais', async () => {
    const room = withBots();
    await pass(LIMIT + 2 * MINUTE);
    expect(room.state.phase).not.toBe('game-over');
    expect(rooms.expulsionsOf('u_alice')).toHaveLength(1);
    await stays(room);
  });

  it('… et tout de suite si le dernier humain est parti de lui-même', async () => {
    const room = withBots();
    await pass(2 * MINUTE);
    expect(rooms.get(room.code)).toBeDefined();
    room.forfeit('u_alice');
    await pass(2 * MINUTE);
    expect(rooms.get(room.code)).toBeUndefined();
  });
});
