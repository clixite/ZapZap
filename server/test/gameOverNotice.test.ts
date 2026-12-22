import type { Server, Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import type { GamePace } from '@zapzap/shared';
import { LOCALES } from '../../client/src/i18n/types';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { stillAwaited } from '../src/push/awaited';
import { PushService, PUSH_COOLDOWN_MS, REMINDER_TICK_MS } from '../src/push/push';
import { gameOverMessage, notifyGameOver } from '../src/rooms/gameOverNotice';
import type { Room } from '../src/rooms/Room';
import { RoomManager } from '../src/rooms/RoomManager';
import { bringToScoring } from './helpers/bench';

/** Une partie « chacun son heure » se termine presque toujours sans la moitié de la tablée. */
let db: Db;
let push: PushService;
let rooms: RoomManager;
let sent: { to: string; title: string; body: string; url: string; silent?: boolean }[];
const FCM = 'https://fcm.googleapis.com/fcm/send/';

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22) });
  db = openDatabase(':memory:');
  const users = new UsersRepo(db);
  push = new PushService(db);
  for (const [id, locale] of [['alice', 'fr'], ['bob', 'nl'], ['carl', 'en-GB']] as const) {
    users.create(`u_${id}`, id, '⚡');
    push.subscribe(`u_${id}`, { endpoint: FCM + id, keys: { p256dh: 'p', auth: 'a' } }, locale);
  }
  const io = { to: () => ({ emit: () => {} }) } as unknown as Server;
  rooms = new RoomManager(io, db, { botDelayMs: 1e8 }, (room) =>
    notifyGameOver(push, room, (id) => stillAwaited(rooms, id)),
  );
  sent = [];
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async (target, payload) => {
    sent.push({ to: target.endpoint.slice(FCM.length), ...JSON.parse(String(payload)) });
    return { statusCode: 201, body: '', headers: {} };
  });
});
afterEach(() => {
  rooms.stop();
  push.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

const player = (name: string) => ({ id: `u_${name}`, pseudo: name, avatar: '⚡' });
const tab = () => ({ emit: () => {}, join: () => {}, leave: () => {} }) as unknown as Socket;

/** Alice regarde ; Bob et Carl sont partis. */
function game(pace: GamePace = 'async'): Room {
  const room = rooms.create(player('alice'));
  for (const name of ['bob', 'carl']) room.apply({ type: 'ADD_PLAYER', player: player(name) });
  room.addBot();
  room.apply({ type: 'SET_PACE', playerId: 'u_alice', pace });
  room.attach('u_alice', tab());
  for (const name of ['bob', 'carl']) room.apply({ type: 'SET_CONNECTED', playerId: `u_${name}`, connected: false });
  room.apply({ type: 'START_GAME', playerId: 'u_alice' });
  return room;
}

/** Quelqu'un passe la barre des cent points : la partie s'arrête pour tous, à ces totaux. */
function finish(room: Room, totals = [0, 20, 40, 200]): void {
  bringToScoring(room);
  // Après le décompte : les mains distribuées au hasard y ajoutent leurs points.
  room.state.players.forEach((p, i) => {
    p.totalScore = totals[i]!;
    p.eliminated ||= p.totalScore > 100;
  });
  room.apply({ type: 'NEXT_ROUND', playerId: room.state.hostId });
  expect(room.state.phase).toBe('game-over');
}
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('la fin d’une partie « chacun son heure »', () => {
  it('se dit aux absents, avec leur rang, dans la langue de leur appareil', async () => {
    const room = game();
    finish(room);
    await flush();
    const rank = (name: string) => room.state.players.find((p) => p.id === `u_${name}`)!.finishRank!;
    expect([rank('bob'), rank('carl')]).toEqual([2, 3]);
    expect(sent.sort((a, b) => a.to.localeCompare(b.to))).toEqual([
      { to: 'bob', title: 'ZapZap — het spel is afgelopen', body: `Tafel ${room.code} — je bent 2e van de 4.`, url: '/historique', table: room.code },
      { to: 'carl', title: 'ZapZap — the game is over', body: `Table ${room.code} — you finished 3rd of 4.`, url: '/historique', table: room.code },
    ]);
  });

  it('dit la victoire partagée à ceux qui ont gagné à égalité', async () => {
    const room = game();
    finish(room, [150, 0, 0, 150]);
    await flush();
    expect(room.state.players.map((p) => p.finishRank)).toEqual([3, 1, 1, 3]);
    expect(sent.map(({ to, body }) => `${to} ${body}`).sort()).toEqual([
      `bob Tafel ${room.code} — een gedeelde overwinning!`,
      `carl Table ${room.code} — a shared win!`,
    ]);
  });

  it('ne se dit pas en direct, ni à qui a abandonné', async () => {
    finish(game('live'));
    await flush();
    expect(sent).toEqual([]);

    const room = game();
    room.forfeit('u_bob');
    finish(room);
    await flush();
    expect(sent.map((s) => s.to)).toEqual(['carl']);
  });

  it('ne se redit pas à un redémarrage', async () => {
    finish(game());
    await flush();
    const before = sent.length;
    rooms.stop();
    rooms = new RoomManager({ to: () => ({ emit: () => {} }) } as unknown as Server, db, {}, (room) =>
      notifyGameOver(push, room, () => null),
    );
    await flush();
    expect(sent).toHaveLength(before);
  });

  it('se montre sans sonner pendant le silence, et sonne à la fin après une table bloquée', async () => {
    // Les deux viennent d'être appelés pour leur tour.
    const turn = () => ({ title: 'à vous', body: '', url: '/' });
    await push.notify('u_bob', turn);
    await push.notify('u_carl', turn);
    sent = [];
    finish(game());
    await flush();
    expect(sent.map(({ to, url, silent }) => ({ to, url, silent })).sort((a, b) => a.to.localeCompare(b.to))).toEqual([
      { to: 'bob', url: '/historique', silent: true },
      { to: 'carl', url: '/historique', silent: true },
    ]);
    sent = [];

    // Entre-temps, une autre table s'est mise à attendre Carl.
    const other = rooms.create(player('carl'));
    other.apply({ type: 'ADD_PLAYER', player: player('alice') });
    other.apply({ type: 'SET_PACE', playerId: 'u_carl', pace: 'async' });
    other.apply({ type: 'START_GAME', playerId: 'u_carl' });
    other.state.round!.dealerSeat = 0;
    other.apply({ type: 'SET_CONNECTED', playerId: 'u_carl', connected: false });

    await vi.advanceTimersByTimeAsync(PUSH_COOLDOWN_MS + 2 * REMINDER_TICK_MS);
    expect(sent.map(({ to, url }) => ({ to, url })).sort((a, b) => a.to.localeCompare(b.to))).toEqual([
      { to: 'bob', url: '/historique' },
      { to: 'carl', url: `/table/${other.code}` },
    ]);
  });

  it.each([...LOCALES])('nomme la table, le rang et la victoire — %s', (locale) => {
    const message = (rank: number, shared = false) => gameOverMessage(locale, 'ABCD', { rank, total: 5, shared });
    const [second, won, tied] = [message(2), message(1), message(1, true)];
    expect(second.body).toMatch(/ABCD.*2.*5/);
    expect(won.body).toContain('ABCD');
    expect(won.body).not.toMatch(/[15]/);
    expect(tied.body).toContain('ABCD');
    expect(tied.body).not.toBe(won.body);
    // Seuls les premiers partagent une victoire : ailleurs, le rang suffit.
    expect(message(2, true)).toEqual(second);
    if (locale !== 'fr') expect(second.title).not.toBe(gameOverMessage('fr', 'ABCD', { rank: 2, total: 5, shared: false }).title);
  });
});
