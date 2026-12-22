import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { magicLinkRoutes } from '../src/auth/magicLink';
import { config } from '../src/config';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { PushService } from '../src/push/push';
import { RoomManager } from '../src/rooms/RoomManager';
import type { GameServer } from '../src/sockets/contract';
import { registerHandlers } from '../src/sockets/handlers';

/**
 * « Déconnecter les autres appareils. »
 *
 * Un compte n'a pas de mot de passe à changer : ce bouton est le seul moyen de le
 * reprendre à quelqu'un. S'il oublie une seule clé, l'autre revient par là ; s'il
 * en retire une de trop, c'est le joueur qui perd son compte.
 */

let db: Db;
let users: UsersRepo;
let rooms: RoomManager;
let io: GameServer;
let http: HttpServer;
let url: string;
let mailed: string;
let sockets: Socket[];

async function start(from: Db): Promise<void> {
  db = from;
  users = new UsersRepo(db);
  const app = createApp(db, () => rooms, new PushService(db));
  const mailer = { enabled: true, provider: 'console' as const, sendMagicLink: async (_: string, link: string) => void (mailed = link) };
  app.use('/api', magicLinkRoutes(db, users, mailer));
  http = createServer(app);
  io = new Server(http, { cors: { origin: false } });
  rooms = new RoomManager(io, db, { botDelayMs: 1 });
  registerHandlers({ io, rooms, users });
  await new Promise<void>((resolve) => http.listen(0, resolve));
  url = `http://localhost:${(http.address() as AddressInfo).port}`;
}
async function stop(): Promise<void> {
  rooms.stop();
  await io.close();
  db.close();
}

beforeEach(async () => {
  sockets = [];
  await start(openDatabase(':memory:'));
  users.create('u_alice', 'Alice', '⚡');
  users.create('u_zoe', 'Zoé', '🍀');
});
afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets) socket.disconnect();
  await stop();
});

const DAY = 24 * 60 * 60;
/** Tel que toutes les versions l'ont signé jusqu'ici : ni date limite, ni numéro. */
const oldToken = (sub = 'u_alice', age = 10 * DAY) =>
  jwt.sign({ sub, iat: Math.floor(Date.now() / 1000) - age }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '365d' });

interface Answer {
  status: number;
  body: { token?: string; user?: { id: string }; error?: string; signedOut?: boolean; id?: string; code?: string; until?: number };
  cookie: string | null;
}
async function call(route: string, { token, body, headers = {} }: { token?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Answer> {
  const [method, address] = route.split(' ');
  const res = await fetch(url + address, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {}, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? null };
}
const FRESH = 'POST /api/auth/devices/token';
const SIGN_OUT = 'POST /api/auth/devices/sign-out-others';

/** Tout le geste, tel que l'application le fait. Rend la clé gardée. */
async function signOutOthers(token: string, socket?: string): Promise<string> {
  const fresh = (await call(FRESH, { token })).body.token!;
  expect((await call(SIGN_OUT, { token: fresh, body: { socket } })).status).toBe(200);
  return fresh;
}
const me = async (token: string) => {
  const { status, body } = await call('GET /api/me', { token });
  return status === 200 ? body.user!.id : `${status} ${body.error}${body.signedOut ? ', déconnecté' : ''}`;
};
const OUT = '401 INVALID_TOKEN, déconnecté';

function openSocket(token: string): Promise<Socket> {
  const socket = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}
const closed = (socket: Socket) => new Promise<string>((resolve) => void socket.once('disconnect', resolve));

describe('l’appareil présent garde le compte, les autres le perdent', () => {
  it('à chaque route qui agit au nom du joueur, et à la connexion', async () => {
    const [here, there] = [oldToken(), oldToken('u_alice', DAY)];
    const kept = await signOutOthers(here);
    const routes: [string, unknown?][] = [
      ['GET /api/me'],
      ['GET /api/me/games'],
      ['GET /api/me/history'],
      ['GET /api/me/hidden'],
      ['GET /api/me/leaderboard'],
      ['PATCH /api/me', { pseudo: 'Alice', avatar: '🔥' }],
      ['PUT /api/me/photo', { photo: null }],
      ['POST /api/push/subscribe', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p', auth: 'a' } } }],
      ['POST /api/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/x' }],
      ['POST /api/auth/handoff'],
      ['POST /api/auth/code'],
      ['POST /api/auth/devices/token'],
      ['DELETE /api/me'],
    ];
    // Son propre ancien jeton compris : copié ailleurs, il ne doit plus rien ouvrir.
    for (const token of [there, here]) {
      for (const [route, body] of routes) {
        const { status, body: said } = await call(route, { token, body });
        expect([route, status, said.error, said.signedOut]).toEqual([route, 401, 'INVALID_TOKEN', true]);
      }
      expect((await call(SIGN_OUT, { token, body: {} })).status).toBe(401);
      await expect(openSocket(token)).rejects.toThrow('INVALID_TOKEN');
    }
    for (const [route, body] of routes) expect([200, 204]).toContain((await call(route, { token: kept, body })).status);
  });

  it('les connexions ouvertes ailleurs se ferment aussitôt, celle d’ici tient', async () => {
    const [here, tablet, stranger] = [await openSocket(oldToken()), await openSocket(oldToken()), await openSocket(oldToken('u_zoe'))];
    const gone = closed(tablet);
    const kept = await signOutOthers(oldToken(), here.id);
    expect(await gone).toBe('io server disconnect');
    expect(here.connected && stranger.connected).toBe(true);
    expect((await openSocket(kept)).connected).toBe(true);
  });

  it('nommer la connexion d’un autre ne la protège ni ne la ferme', async () => {
    const [tablet, stranger] = [await openSocket(oldToken()), await openSocket(oldToken('u_zoe'))];
    const gone = closed(tablet);
    await signOutOthers(oldToken(), stranger.id);
    await gone;
    expect(stranger.connected).toBe(true);
  });

  it('ne touche personne d’autre', async () => {
    await signOutOthers(oldToken());
    expect(await me(oldToken('u_zoe'))).toBe('u_zoe');
  });
});

describe('ne coûte son compte à personne', () => {
  it('les jetons d’avant valent tant que personne n’appuie, y compris dans une base d’avant', async () => {
    const folder = mkdtempSync(path(tmpdir(), 'zapzap-appareils-'));
    const file = path(folder, 'zapzap.db');
    try {
      const before = openDatabase(file);
      before.exec(`
        DROP TABLE signed_out_tickets;
        ALTER TABLE handoffs DROP COLUMN held_until;
        DROP TABLE users;
        CREATE TABLE users (
          id TEXT PRIMARY KEY, pseudo TEXT NOT NULL, avatar TEXT NOT NULL, photo TEXT, email TEXT UNIQUE,
          is_guest INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL
        );
        INSERT INTO users (id, pseudo, avatar, created_at, seen_at) VALUES ('u_ancien', 'Ancien', '🦊', 0, 0);
      `);
      before.close();
      await stop();
      await start(openDatabase(file));
      const [phone, tablet] = [oldToken('u_ancien', 300 * DAY), oldToken('u_ancien')];
      expect([await me(phone), await me(tablet)]).toEqual(['u_ancien', 'u_ancien']);
      const kept = await signOutOthers(phone);
      expect([await me(kept), await me(tablet)]).toEqual(['u_ancien', OUT]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it('une réponse perdue en route : la clé d’ici vaut encore, et recommencer aboutit', async () => {
    const here = oldToken();
    // La première réponse n'est jamais arrivée : rien n'a changé.
    await call(FRESH, { token: here });
    expect(await me(here)).toBe('u_alice');
    // La seconde non plus : la clé rangée entre-temps est celle qui reste.
    const fresh = (await call(FRESH, { token: here })).body.token!;
    expect(await me(fresh)).toBe('u_alice');
    await call(SIGN_OUT, { token: fresh, body: {} });
    expect([await me(fresh), await me(here)]).toEqual(['u_alice', OUT]);
    expect((await call(SIGN_OUT, { token: fresh, body: {} })).status).toBe(200);
    expect(await me(fresh)).toBe('u_alice');
  });

  it('un jeton ordinaire ne suffit pas : il pourrait exister ailleurs', async () => {
    const here = oldToken();
    expect(await call(SIGN_OUT, { token: here, body: {} })).toMatchObject({ status: 400 });
    expect(await me(oldToken())).toBe('u_alice');
  });

  it('la clé gardée se prolonge comme les autres', async () => {
    const kept = await signOutOthers(oldToken());
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 200 * DAY * 1000 });
    const { body } = await call('GET /api/me', { token: kept });
    expect(body.token).toBeTruthy();
    expect(await me(body.token!)).toBe('u_alice');
  });

  it('un jeton signé par la version d’avant, si l’on y est revenu, vaut encore ensuite', async () => {
    await signOutOthers(oldToken());
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5_000 });
    expect(await me(oldToken('u_alice', 0))).toBe('u_alice');
  });
});

describe('dans la même seconde', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / 1000) * 1000 }));

  it('un jeton délivré juste avant ne passe pas, un compte rouvert juste après si', async () => {
    const thief = oldToken('u_alice', 0);
    const kept = await signOutOthers(oldToken());
    expect(await me(thief)).toBe(OUT);
    const { code } = (await call('POST /api/auth/code', { token: kept })).body;
    const tablet = (await call('POST /api/auth/code/open', { body: { code } })).body.token!;
    expect(await me(tablet)).toBe('u_alice');
    // Et appuyer de nouveau le ferme, lui aussi.
    const again = await signOutOthers(kept);
    expect([await me(tablet), await me(kept), await me(again)]).toEqual([OUT, OUT, 'u_alice']);
  });

  it('deux appareils appuient : le premier qui aboutit garde le compte', async () => {
    const [first, second] = [oldToken(), oldToken()];
    const [a, b] = [(await call(FRESH, { token: first })).body.token!, (await call(FRESH, { token: second })).body.token!];
    expect((await call(SIGN_OUT, { token: a, body: {} })).status).toBe(200);
    expect((await call(SIGN_OUT, { token: b, body: {} })).status).toBe(401);
    expect([await me(a), await me(b)]).toEqual(['u_alice', OUT]);
  });
});

describe('aucune autre clé ne ramène l’appareil déconnecté', () => {
  const DEVICE = { 'x-zapzap-device': 'browser' };

  it('son cookie : il n’ouvre plus rien, et la réponse dit pourquoi', async () => {
    const cookie = (await call('POST /api/auth/handoff', { token: oldToken() })).cookie!;
    const kept = await signOutOthers(oldToken());
    const claim = () => call('POST /api/auth/handoff/claim', { headers: { cookie, ...DEVICE } });
    expect(await claim()).toMatchObject({ status: 404, body: { error: 'NO_HANDOFF', signedOut: true } });
    // Encore le lendemain : l'explication attend que le joueur ait un compte.
    expect((await claim()).body.signedOut).toBe(true);
    const unknown = { cookie: `${cookie.split('=')[0]}=${randomBytes(32).toString('base64url')}`, ...DEVICE };
    expect((await call('POST /api/auth/handoff/claim', { headers: unknown })).body).toEqual({ error: 'NO_HANDOFF' });

    // L'appareil présent, lui, reçoit un cookie neuf à son prochain passage.
    const mine = (await call('POST /api/auth/handoff', { token: kept, headers: { cookie } })).cookie!;
    expect(mine).not.toBe(cookie);
    expect((await call('POST /api/auth/handoff/claim', { headers: { cookie: mine, ...DEVICE } })).body.user?.id).toBe('u_alice');
  });

  it('les codes : celui qui est affiché, et celui qui vient de servir', async () => {
    const proof = { 'x-zapzap-device': 'v'.repeat(64) };
    const open = (code?: string) => call('POST /api/auth/code/open', { body: { code }, headers: proof });
    const used = (await call('POST /api/auth/code', { token: oldToken() })).body.code;
    const thief = (await open(used)).body.token!;
    const live = (await call('POST /api/auth/code', { token: thief })).body.code;
    await signOutOthers(oldToken());
    expect([(await open(used)).status, (await open(live)).status]).toEqual([400, 400]);
  });

  it('les liens : une adresse que lui seul lit n’est plus rattachée au compte', async () => {
    const proof = { 'x-zapzap-device': 'v'.repeat(64) };
    const ask = async (token: string) => {
      await call('POST /api/auth/magic-link', { token, body: { email: 'voleur@exemple.test' } });
      return `GET /api/auth/verify${new URL(mailed).search}`;
    };
    const thief = oldToken();
    const pending = await ask(thief);
    const kept = await signOutOthers(oldToken());
    expect((await call(pending, { headers: proof })).status).toBe(400);
    // Demandé après coup, avec un jeton mort : c'est un autre compte.
    expect((await call(await ask(thief), { headers: proof })).body.user!.id).not.toBe('u_alice');
    expect(users.get('u_alice')!.email).toBeNull();
    expect(await me(kept)).toBe('u_alice');
  });

  it('un lien qui vient de servir ne se rejoue pas', async () => {
    const proof = { 'x-zapzap-device': 'v'.repeat(64) };
    users.attachEmail('u_alice', 'alice@exemple.test');
    await call('POST /api/auth/magic-link', { body: { email: 'alice@exemple.test' } });
    const link = `GET /api/auth/verify${new URL(mailed).search}`;
    expect((await call(link, { headers: proof })).status).toBe(200);
    await signOutOthers(oldToken());
    expect((await call(link, { headers: proof })).status).toBe(400);
  });

  it('les notifications ne partent plus vers lui', async () => {
    const add = (endpoint: string, userId: string) =>
      db.prepare("INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, 'p', 'a', 0)").run(endpoint, userId);
    add('tablette', 'u_alice');
    add('chez-zoe', 'u_zoe');
    await signOutOthers(oldToken());
    expect(db.prepare('SELECT endpoint FROM push_subscriptions').pluck().all()).toEqual(['chez-zoe']);
  });
});

describe('un appareil entré par un code attend trois jours avant de pouvoir couper les autres', () => {
  // Après l'heure réelle : les limites de débit déjà entamées ne reculent pas.
  const NOW = Math.ceil(Date.now() / 1000) * 1000 + DAY * 1000;
  const until = NOW + 3 * DAY * 1000;
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
  const wait = (ms: number) => void vi.setSystemTime(Date.now() + ms);

  let entered = 0;
  const show = async (token: string) => (await call('POST /api/auth/code', { token })).body.code!;
  const open = (code: string, proof: string) =>
    call('POST /api/auth/code/open', { body: { code }, headers: { 'x-zapzap-device': proof } });
  /** Un appareil neuf, qui recopie le code affiché par celui-là. */
  const enter = async (from: string) => (await open(await show(from), String(++entered).padStart(64, '0'))).body.token!;

  const MAIL = 'POST /api/auth/magic-link';
  const ACTS: [string, string, unknown?][] = [
    ['déconnecter les autres', FRESH],
    ['les déconnecter, sans passer par la première étape', SIGN_OUT, {}],
    ['rattacher une adresse', MAIL, { email: 'voleur@exemple.test' }],
    ['supprimer le compte', 'DELETE /api/me'],
  ];
  /** Ce que répondent les quatre portes : la date, quand elles sont fermées. */
  async function held(token: string): Promise<(number | string)[]> {
    const answers = [];
    for (const [, route, body] of ACTS) {
      const res = await call(route, { token, body });
      answers.push(res.body.error === 'CODE_DEVICE' && res.status === 403 ? res.body.until! : `${res.status}`);
    }
    return answers;
  }
  const refused = (date = until) => ACTS.map(() => date);

  it.each(ACTS)('%s : refusé ici, possible d’où vient le code', async (_, route, body) => {
    mailed = '';
    const here = oldToken();
    const guest = await enter(here);
    expect(await call(route, { token: guest, body })).toMatchObject({ status: 403, body: { error: 'CODE_DEVICE', until } });
    expect([mailed, db.prepare('SELECT count(*) FROM magic_links').pluck().get()]).toEqual(['', 0]);
    expect([await me(guest), await me(here)]).toEqual(['u_alice', 'u_alice']);
    if (route === SIGN_OUT) return void (await signOutOthers(here));
    expect([200, 204]).toContain((await call(route, { token: here, body })).status);
  });

  it('tout le reste marche', async () => {
    const guest = await enter(oldToken());
    for (const [route, body] of [
      ['GET /api/me'],
      ['GET /api/me/games'],
      ['GET /api/me/history'],
      ['PATCH /api/me', { pseudo: 'Alice', avatar: '🔥' }],
      ['PUT /api/me/photo', { photo: null }],
      ['POST /api/auth/handoff'],
      ['POST /api/auth/code'],
    ] as [string, unknown?][]) {
      expect([route, (await call(route, { token: guest, body })).status]).toEqual([route, route.includes('handoff') ? 204 : 200]);
    }
    expect((await openSocket(guest)).connected).toBe(true);
  });

  describe('rien ne raccourcit l’attente', () => {
    it('ni le jeton renouvelé', async () => {
      const aged = jwt.sign({ sub: 'u_alice', iat: NOW / 1000 - 300 * DAY, heldUntil: until }, config.jwtSecret, { expiresIn: '365d' });
      const { token } = (await call('GET /api/me', { token: aged })).body;
      expect(token).toBeTruthy();
      expect(await held(token!)).toEqual(refused());
    });

    it.each(['browser', 'app'])('ni le cookie, repris par « %s »', async (device) => {
      const cookie = (await call('POST /api/auth/handoff', { token: await enter(oldToken()) })).cookie!;
      wait(DAY * 1000);
      const first = await call('POST /api/auth/handoff/claim', { headers: { cookie, 'x-zapzap-device': device } });
      expect(await held(first.body.token!)).toEqual(refused());
      // Et le cookie que cette reprise a rendu, à son tour.
      const again = await call('POST /api/auth/handoff/claim', { headers: { cookie: first.cookie!, 'x-zapzap-device': device } });
      expect(await held(again.body.token!)).toEqual(refused());
    });

    it('ni un cookie que ce navigateur tenait déjà pour ce compte', async () => {
      const cookie = (await call('POST /api/auth/handoff', { token: oldToken() })).cookie!;
      await call('POST /api/auth/handoff', { token: await enter(oldToken()), headers: { cookie } });
      const { token } = (await call('POST /api/auth/handoff/claim', { headers: { cookie, 'x-zapzap-device': 'browser' } })).body;
      expect(await held(token!)).toEqual(refused());
    });

    it('ni un second code, demandé depuis cet appareil', async () => {
      const guest = await enter(oldToken());
      wait(DAY * 1000);
      expect(await held(await enter(guest))).toEqual(refused(until + DAY * 1000));
      expect(await held(guest)).toEqual(refused());
    });

    it('ni la réponse redemandée, qui ne la rallonge pas non plus', async () => {
      const code = await show(oldToken());
      await open(code, 'r'.repeat(64));
      wait(60_000);
      expect(await held((await open(code, 'r'.repeat(64))).body.token!)).toEqual(refused());
    });

    it('ni l’adresse demandée sans dire qui l’on est : c’est un autre compte', async () => {
      await enter(oldToken());
      await call(MAIL, { body: { email: 'voleur@exemple.test' } });
      const { body } = await call(`GET /api/auth/verify${new URL(mailed).search}`);
      expect(body.user!.id).not.toBe('u_alice');
    });

    it('ni l’appareil d’origine empêché d’agir par des refus répétés', async () => {
      const here = oldToken();
      const guest = await enter(here);
      for (let i = 0; i < 30; i++) await call(FRESH, { token: guest });
      expect((await call(FRESH, { token: here })).status).toBe(200);
    });
  });

  it('elle finit toute seule, même si plus aucun autre appareil ne reste', async () => {
    // L'ancien téléphone a été réinitialisé dans l'heure : il ne demandera plus rien.
    const [phone, tablet] = [await enter(oldToken()), await enter(oldToken())];
    wait(3 * DAY * 1000 - 1);
    expect([await held(phone), await held(tablet)]).toEqual([refused(), refused()]);
    wait(1);
    const kept = await signOutOthers(phone);
    expect(await me(tablet)).toBe(OUT);
    expect((await call(MAIL, { token: kept, body: { email: 'alice@exemple.test' } })).status).toBe(200);
    expect((await call('DELETE /api/me', { token: kept })).status).toBe(200);
  });

  it('elle part avec l’appareil quand celui d’origine le déconnecte', async () => {
    const here = oldToken();
    const guest = await enter(here);
    const cookie = (await call('POST /api/auth/handoff', { token: guest })).cookie!;
    const kept = await signOutOthers(here);
    expect(await me(guest)).toBe(OUT);
    expect((await call('POST /api/auth/handoff/claim', { headers: { cookie, 'x-zapzap-device': 'browser' } })).status).toBe(404);
    // L'appareil gardé, lui, n'attend rien.
    await signOutOthers(kept);
  });

  it('elle ne concerne pas qui entre par un lien, et ce lien la lève sur l’appareil', async () => {
    users.attachEmail('u_alice', 'alice@exemple.test');
    const guest = await enter(oldToken());
    const { cookie } = await call('POST /api/auth/handoff', { token: guest });
    // Le compte a une adresse : la prouver est permis, cela n'en rattache aucune.
    await call(MAIL, { token: guest, body: { email: 'alice@exemple.test' } });
    const { token } = (await call(`GET /api/auth/verify${new URL(mailed).search}`)).body;
    await call('POST /api/auth/handoff', { token, headers: { cookie: cookie! } });
    const claimed = await call('POST /api/auth/handoff/claim', { headers: { cookie: cookie!, 'x-zapzap-device': 'browser' } });
    await signOutOthers(claimed.body.token!);
  });
});

it('une boucle est freinée, et ne freine que ce compte', async () => {
  const here = oldToken();
  const statuses = [];
  for (let i = 0; i < 30; i++) statuses.push((await call(FRESH, { token: here })).status);
  expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
  expect(statuses.at(-1)).toBe(429);
  expect((await call(FRESH, { token: oldToken('u_zoe') })).status).toBe(200);
});
