import type { Server, Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { config } from '../src/config';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { deadlineMessage, PUSH_LOCALES, turnMessage } from '../src/push/messages';
import { PushService, PUSH_COOLDOWN_MS } from '../src/push/push';
import { warnExpulsion } from '../src/rooms/expulsionNotice';
import type { Room } from '../src/rooms/Room';
import { RoomManager, WARNINGS_PER_SWEEP } from '../src/rooms/RoomManager';
import { giveTurnTo } from './helpers/bench';

/**
 * « Il vous reste quatre heures » : dit une fois, à celui qu'on attend, avant
 * qu'il ne soit exclu. Même montage que `index.ts`, au vrai service de push près.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LIMIT = config.asyncTurnLimitMs;
const FCM = 'https://fcm.googleapis.com/fcm/send/';
let db: Db;
let push: PushService;
let rooms: RoomManager;
let sent: string[];
/** Ce que répond le service de push : rien, ou un statut d'erreur. */
let failure: number | null;

const open = () => {
  const io = { to: () => ({ emit: () => {} }), sockets: { sockets: new Map() } } as unknown as Server;
  return new RoomManager(io, db, { botDelayMs: 1e8, restoreSpreadMs: 0 }, undefined, undefined, (room, id, leftMs) =>
    warnExpulsion(push, room, id, leftMs),
  );
};
const player = (name: string) => ({ id: `u_${name}`, pseudo: name, avatar: '⚡' });
const tab = () => ({ emit: () => {}, join: () => {}, leave: () => {} }) as unknown as Socket;
const subscribe = (name: string, locale = 'fr') =>
  push.subscribe(`u_${name}`, { endpoint: FCM + name, keys: { p256dh: 'p', auth: 'a' } }, locale);

/** Personne n'est là, et la table attend Alice depuis maintenant. */
function game(host = 'alice'): Room {
  const room = rooms.create(player(host));
  for (const name of ['bob', 'carl']) room.apply({ type: 'ADD_PLAYER', player: player(name) });
  room.apply({ type: 'SET_PACE', playerId: `u_${host}`, pace: 'async' });
  room.apply({ type: 'START_GAME', playerId: `u_${host}` });
  giveTurnTo(room, `u_${host}`);
  for (const name of [host, 'bob', 'carl']) {
    room.apply({ type: 'SET_CONNECTED', playerId: `u_${name}`, connected: false });
  }
  return room;
}
/** `Intl` lie le nombre à son unité par une espace insécable. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');
/** Le temps passe comme en vrai : le balayage tourne chaque minute. */
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22) });
  db = openDatabase(':memory:');
  push = new PushService(db);
  const users = new UsersRepo(db);
  for (const name of ['alice', 'bob', 'carl']) users.create(`u_${name}`, name, '⚡');
  subscribe('alice');
  subscribe('bob');
  sent = [];
  failure = null;
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async (target, payload) => {
    if (failure) throw Object.assign(new Error('refusé'), { statusCode: failure, body: '' });
    const { title, body, url } = JSON.parse(String(payload)) as { title: string; body: string; url: string };
    sent.push(plain(`${target.endpoint.slice(FCM.length)} | ${title} | ${body} | ${url}`));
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

describe('avant l’exclusion', () => {
  it('celui qu’on attend est prévenu une fois, quatre heures avant', async () => {
    const { code } = game();
    await pass(LIMIT - 4 * HOUR - 2 * MINUTE);
    expect(sent).toEqual([]);
    await pass(3 * MINUTE);
    const message =
      `alice | ZapZap — plus que 4 heures pour jouer | ` +
      `Table ${code} — jouez, sinon vous serez exclu de la partie. | /table/${code}`;
    expect(sent).toEqual([message]);
    await pass(3 * HOUR);
    expect(sent).toEqual([message]);
  });

  it('… une fois aussi à travers un redémarrage', async () => {
    game();
    await pass(LIMIT - 4 * HOUR + 2 * MINUTE);
    expect(sent).toHaveLength(1);
    rooms.stop();
    rooms = open();
    await pass(3 * HOUR);
    expect(sent).toHaveLength(1);
  });

  it('prévenu au retour d’une panne qui a couvert ce moment, du temps qu’il reste vraiment', async () => {
    game();
    await pass(HOUR);
    rooms.stop();
    vi.setSystemTime(Date.now() + 30 * HOUR);
    rooms = open();
    await pass(2 * MINUTE);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('plus que 60 minutes pour jouer');
  });

  it('chaque attente a son avertissement', async () => {
    const room = game();
    await pass(LIMIT - 4 * HOUR + 2 * MINUTE);
    room.apply({ type: 'DEAL', playerId: 'u_alice', handSize: 5 });
    giveTurnTo(room, 'u_alice');
    room.apply({ type: 'SET_CONNECTED', playerId: 'u_alice', connected: false });
    await pass(LIMIT - 4 * HOUR + 2 * MINUTE);
    expect(sent).toHaveLength(2);
  });

  it('pas s’il a la table sous les yeux', async () => {
    game().attach('u_alice', tab());
    await pass(LIMIT - HOUR);
    expect(sent).toEqual([]);
  });

  it('pas s’il est en pause', async () => {
    game().apply({ type: 'SET_AWAY', playerId: 'u_alice', away: true });
    await pass(LIMIT - HOUR);
    // Un robot a joué pour lui : c'est le suivant qu'on attend, et qu'on prévient.
    expect(sent.filter((line) => line.startsWith('alice'))).toEqual([]);
  });

  it('trop tard pour revenir : on ne dit plus rien', async () => {
    const room = game();
    const socket = tab();
    room.attach('u_alice', socket);
    // Son onglet tient jusqu'aux dernières minutes, puis se ferme.
    await pass(LIMIT - 10 * MINUTE);
    room.detach('u_alice', socket);
    await pass(5 * MINUTE);
    expect(sent).toEqual([]);
  });

  it('un autre appel vient de partir : l’avertissement attend la fin du silence, sans se perdre', async () => {
    const { code } = game();
    await pass(LIMIT - 4 * HOUR - 5 * MINUTE);
    await push.notify('u_alice', (locale) => turnMessage(locale, 'AUTRE', 2));
    await pass(10 * MINUTE);
    expect(sent).toHaveLength(1);
    // Un redémarrage au milieu ne le fait pas oublier.
    rooms.stop();
    rooms = open();
    await pass(PUSH_COOLDOWN_MS);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain(`Table ${code}`);
  });

  it('deux tables qui l’attendent : chacune finit par le dire', async () => {
    const codes = [game().code, game().code];
    await pass(LIMIT - 4 * HOUR + 2 * MINUTE);
    expect(sent).toHaveLength(1);
    await pass(PUSH_COOLDOWN_MS + 2 * MINUTE);
    expect(sent.map((line) => /Table (\w+)/.exec(line)![1]).sort()).toEqual(codes.sort());
    await pass(2 * HOUR);
    expect(sent).toHaveLength(2);
  });

  it('un envoi refusé en chemin est retenté ; un abonnement mort, oublié', async () => {
    game();
    failure = 500;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await pass(LIMIT - 4 * HOUR + 5 * MINUTE);
    expect(sent).toEqual([]);
    failure = null;
    await pass(2 * MINUTE);
    expect(sent).toHaveLength(1);

    failure = 410;
    const room = game();
    await pass(LIMIT - 4 * HOUR + 5 * MINUTE);
    expect(push.hasSubscription('u_alice')).toBe(false);
    // Plus personne à joindre : on ne redemande pas chaque minute jusqu'au bout.
    expect((room.state as { awaiting?: { warned?: boolean } }).awaiting!.warned).toBe(true);
  });

  it('au retour d’une panne, les envois s’étalent d’un balayage à l’autre', async () => {
    const users = new UsersRepo(db);
    const many = WARNINGS_PER_SWEEP + 20;
    for (let i = 0; i < many; i++) {
      users.create(`u_j${i}`, `j${i}`, '⚡');
      subscribe(`j${i}`);
      game(`j${i}`);
    }
    rooms.stop();
    vi.setSystemTime(Date.now() + LIMIT);
    rooms = open();
    await pass(MINUTE);
    expect(sent).toHaveLength(WARNINGS_PER_SWEEP);
    await pass(MINUTE);
    expect(sent).toHaveLength(many);
  });
});

describe('le message', () => {
  it('compte juste, sans jamais promettre plus que ce qu’il reste', () => {
    const title = (left: number) => plain(deadlineMessage('fr', 'ABCD', left).title);
    expect(title(4 * HOUR)).toBe('ZapZap — plus que 4 heures pour jouer');
    // Le balayage passe une fois par minute : c'est toujours « quatre heures ».
    expect(title(4 * HOUR - 59_000)).toBe('ZapZap — plus que 4 heures pour jouer');
    expect(title(4 * HOUR - 20 * MINUTE)).toBe('ZapZap — plus que 3 heures pour jouer');
    expect(title(HOUR + 58 * MINUTE)).toBe('ZapZap — plus que 115 minutes pour jouer');
    expect(title(17 * MINUTE)).toBe('ZapZap — plus que 15 minutes pour jouer');
  });

  it('parle toutes les langues, et accorde les nombres', () => {
    const all = PUSH_LOCALES.map((locale) => deadlineMessage(locale, 'ABCD', 4 * HOUR));
    expect(new Set(all.map((m) => m.title)).size).toBe(PUSH_LOCALES.length);
    for (const { title, body, url } of all) {
      expect(plain(title)).toMatch(/^ZapZap — .*4 /);
      expect(body).toMatch(/ABCD — .+\.$/);
      expect(url).toBe('/table/ABCD');
    }
    const title = (locale: string, left: number) => plain(deadlineMessage(locale, 'ABCD', left).title);
    expect(title('pl', 4 * HOUR)).toContain('4 godziny');
    expect(title('pl', HOUR)).toContain('60 minut ');
    expect(title('ro', HOUR)).toContain('60 de minute');
  });
});
