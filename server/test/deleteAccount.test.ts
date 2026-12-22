import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ack, ActiveGame, GameHistoryEntry, GameState, GameView, LeaderboardRow } from '@zapzap/shared';
import { createApp } from '../src/app';
import { magicLinkRoutes } from '../src/auth/magicLink';
import { newUserId, signToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { eraseFromGame, eraseFromStandings } from '../src/db/erase';
import { UsersRepo } from '../src/db/users.repo';
import { RoomManager } from '../src/rooms/RoomManager';
import type { Room } from '../src/rooms/Room';
import { recordGameOver } from '../src/rooms/recordGameOver';
import type { GameServer } from '../src/sockets/contract';
import { registerHandlers } from '../src/sockets/handlers';

/**
 * Supprimer son compte, c'est disparaître.
 *
 * Le test ne vérifie pas que chaque endroit connu est nettoyé : il cherche
 * partout. Une table ajoutée demain, un champ de plus dans une vue, et il
 * échouera tant que la suppression n'y pensera pas.
 */

let db: Db;
let users: UsersRepo;
let rooms: RoomManager;
let io: GameServer;
let http: HttpServer;
let url: string;
let awaited: { code: string; playerId: string }[];
const links: string[] = [];
const clients: ClientSocket[] = [];

const STILL = { botDelayMs: 1e8, turnTimeoutMs: 1e8, disconnectGraceMs: 1e8, scoringAutoAdvanceMs: 1e8 };
const openRooms = () =>
  new RoomManager(
    io,
    db,
    STILL,
    (room) => recordGameOver(users, room),
    (room, playerId) => awaited.push({ code: room.code, playerId }),
  );

beforeEach(async () => {
  db = openDatabase(':memory:');
  users = new UsersRepo(db);
  awaited = [];
  const app = createApp(db, () => rooms);
  app.use(
    '/api',
    magicLinkRoutes(db, users, {
      enabled: true,
      provider: 'console',
      sendMagicLink: async (_email, link) => void links.push(link),
    }),
  );
  http = createServer(app);
  io = new Server(http);
  rooms = openRooms();
  registerHandlers({ io, rooms, users });
  await new Promise<void>((resolve) => http.listen(0, resolve));
  url = `http://localhost:${(http.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  rooms.stop();
  void io.close();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  db.close();
});

function api(path: string, userId: string, method = 'GET', body?: unknown): Promise<Response> {
  return fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${signToken(userId)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Un onglet ouvert, et tout ce que le serveur lui envoie. */
interface Tab {
  id: string;
  socket: ClientSocket;
  received: string[];
  view: () => GameView;
  ask: <T>(event: string, payload?: unknown) => Promise<Ack<T>>;
}

async function openTab(id: string): Promise<Tab> {
  const socket = connect(url, { auth: { token: signToken(id) }, transports: ['websocket'], reconnection: false });
  clients.push(socket);
  const received: string[] = [];
  let view: GameView | null = null;
  socket.onAny((...message: unknown[]) => {
    received.push(JSON.stringify(message));
    if (message[0] === 'game:view') view = message[1] as GameView;
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  const ask = <T,>(event: string, payload?: unknown) =>
    new Promise<Ack<T>>((resolve) => {
      if (payload === undefined) socket.emit(event, resolve);
      else socket.emit(event, payload, resolve);
    });
  return { id, socket, received, ask, view: () => view! };
}

/** Attend que tout ce qui était parti vers cet onglet soit arrivé. */
const settle = (tab: Tab) => tab.ask('room:openTables');

const awaitedId = ({ players, round, phase }: GameState): string =>
  players.find((p) => p.seat === (phase === 'dealing' ? round!.dealerSeat : round!.currentSeat))!.id;

/**
 * Une table lancée ; `first` a la main.
 *
 * On y assoit le compte entier, e-mail compris, ce que les gestionnaires ne
 * font pas : l'effacement ne doit pas compter sur la prudence de l'appelant.
 */
function playing(ids: string[], first: string, pace: 'live' | 'async'): Room {
  const room = rooms.create(users.get(ids[0]!)!);
  for (const id of ids.slice(1)) room.apply({ type: 'ADD_PLAYER', player: users.get(id)! });
  room.apply({ type: 'SET_PACE', playerId: ids[0]!, pace });
  room.apply({ type: 'START_GAME', playerId: ids[0]! });
  room.apply({ type: 'DEAL', playerId: awaitedId(room.state), handSize: 5 });
  while (awaitedId(room.state) !== first) {
    const playerId = awaitedId(room.state);
    const [card] = room.state.round!.hands[playerId]!;
    room.apply({ type: 'DISCARD', playerId, cardIds: [`${card!.suit}${card!.rank}`] });
    room.apply({ type: 'DRAW', playerId, from: { source: 'stock' } });
  }
  return room;
}

/** Tout ce que la base contient, table par table, octets compris. */
function everythingStored(): string {
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).pluck().all() as string[];
  expect(tables.length).toBeGreaterThan(8);
  return tables
    .flatMap((name) => (db.prepare(`SELECT * FROM ${name}`).all() as object[]).map((row) => ({ name, row })))
    .map(({ name, row }) => {
      const values = Object.values(row).map((v) => (Buffer.isBuffer(v) ? v.toString('hex') : String(v)));
      return `${name} : ${values.join(' | ')}`;
    })
    .join('\n');
}

const PHOTO = Buffer.concat([
  Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex'),
  Buffer.from('ffc0000b080060006001011100', 'hex'),
  Buffer.from('photo de la personne qui part'),
  Buffer.from([0xff, 0xd9]),
]);

describe('effacer quelqu’un d’un texte', () => {
  it('reconnaît sa ligne, même quand d’anciennes parties partageaient un rang', () => {
    const line = (pseudo: string, score: number) => ({ pseudo, avatar: '⚡', score });
    const erased = (standings: ReturnType<typeof line>[], me: { rank: number; score: number; pseudo: string }) =>
      eraseFromStandings(standings, { line: null, ...me }).findIndex((s) => s.deleted);

    expect(erased([line('Bob', 10), line('Volt', 104), line('Zoé', 104)], { rank: 2, score: 104, pseudo: 'Zoé' })).toBe(2);
    // Il a changé de nom depuis : son rang suffit.
    expect(erased([line('Bob', 10), line('Avant', 104)], { rank: 2, score: 104, pseudo: 'Zoé' })).toBe(1);
    // Un homonyme au même score ne prend pas sa place.
    expect(erased([line('Zoé', 50), line('Zoé', 50)], { rank: 2, score: 50, pseudo: 'Zoé' })).toBe(1);
  });

  it('remplace son identifiant partout où il sert, et pas celui qui lui ressemble', () => {
    const saved = { hostId: 'u_1', notifiedFor: '0:u_1:draw', hands: { u_1: [1], u_10: [2] }, players: [{ id: 'u_10', pseudo: 'Dix' }] };
    expect(JSON.parse(eraseFromGame(JSON.stringify(saved), 'u_1', 'u_x')!)).toEqual({
      hostId: 'u_x',
      notifiedFor: '0:u_x:draw',
      hands: { u_x: [1], u_10: [2] },
      players: [{ id: 'u_10', pseudo: 'Dix' }],
    });
  });
});

describe('un compte supprimé', () => {
  const gone = newUserId();
  const bob = newUserId();
  const chloe = newUserId();
  let traces: string[];

  /** Le compte qui part, avec tout ce qu'un compte peut laisser derrière lui. */
  beforeEach(async () => {
    users.create(gone, 'Ancien-Nom', '🦊');
    users.create(bob, 'Bob', '🔥');
    users.create(chloe, 'Chloé', '💜');

    // Une partie finie sous un pseudo qu'il a changé depuis, puis une sous l'actuel.
    finish(playing([gone, bob], gone, 'live'));
    await api('/api/me', gone, 'PATCH', { pseudo: 'Zébulon', avatar: '🦊' });
    finish(playing([bob, gone, chloe], bob, 'live'));

    const put = await api('/api/me/photo', gone, 'PUT', {
      photo: `data:image/jpeg;base64,${PHOTO.toString('base64')}`,
    });
    const { user } = (await put.json()) as { user: { photo: string } };
    expect(user.photo).toMatch(/^\/api\/photo\//);

    // Un lien utilisé, un lien demandé depuis un autre appareil, et l'adresse au compte.
    await api('/api/auth/magic-link', gone, 'POST', { email: 'zebulon@exemple.be' });
    await fetch(`${url}/api/auth/verify?t=${new URL(links.at(-1)!).searchParams.get('t')}`);
    await fetch(`${url}/api/auth/magic-link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'zebulon@exemple.be' }),
    });
    expect(users.get(gone)!.email).toBe('zebulon@exemple.be');

    db.prepare('INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, 1)').run(
      'https://fcm.googleapis.com/telephone',
      gone,
      'p',
      'a',
    );

    // Deux parties qu'on n'a pas su relire : l'une abîmée, l'autre d'un format inconnu.
    const aside = db.prepare('INSERT INTO live_rooms_aside VALUES (?, ?, 1, ?, 1)');
    const saved = JSON.stringify({ version: 99, players: [{ id: gone, pseudo: 'Zébulon', avatar: '🦊' }, { id: bob }] });
    aside.run('LOIN', saved, 'format 99');
    aside.run('MORT', saved.slice(0, -4), 'JSON coupé');

    traces = [gone, 'Zébulon', 'Ancien-Nom', 'zebulon@exemple.be', user.photo, PHOTO.toString('hex')];
    for (const trace of traces) expect(everythingStored()).toContain(trace.replace(/^.*\/|\.jpg$/g, ''));
  });

  const finish = (room: Room) => {
    for (const { id } of room.state.players.slice(1)) room.forfeit(id);
    expect(room.state.phase).toBe('game-over');
  };

  const expectNoTrace = (where: string, text: string) => {
    for (const trace of traces) {
      const name = trace.replace(/^.*\/|\.jpg$/g, '');
      const line = text.split('\n').find((l) => l.includes(name));
      expect(line, `${where} garde « ${name} »`).toBeUndefined();
    }
  };

  it('ne laisse rien : ni dans la base, ni dans ce que reçoivent les autres', async () => {
    const live = playing([gone, bob, chloe], gone, 'live');
    const slow = playing([bob, gone, chloe], gone, 'async');
    const lobby = rooms.create(users.get(gone)!);
    lobby.apply({ type: 'ADD_PLAYER', player: users.get(chloe)! });
    const alone = rooms.create(users.get(gone)!);
    alone.addBot();

    const mine = await openTab(gone);
    const myOtherTab = await openTab(gone);
    const bobTab = await openTab(bob);
    const chloeTab = await openTab(chloe);
    await mine.ask('room:join', { code: live.code });
    await myOtherTab.ask('room:join', { code: slow.code });
    await bobTab.ask('room:join', { code: live.code });
    await chloeTab.ask('room:join', { code: lobby.code });
    expect(bobTab.view().players.map((p) => p.id)).toContain(gone);
    awaited.length = 0;
    for (const tab of [bobTab, chloeTab]) tab.received.length = 0;

    expect((await api('/api/me', gone, 'DELETE')).status).toBe(200);
    for (const tab of [bobTab, chloeTab]) await settle(tab);

    expectNoTrace('la base', everythingStored());
    for (const tab of [bobTab, chloeTab]) {
      expect(tab.received.join('\n')).toContain('game:view');
      expectNoTrace('ce que reçoivent les autres', tab.received.join('\n'));
    }
    // Ses propres onglets ne restent pas assis à regarder.
    expect(mine.socket.connected).toBe(false);
    expect(myOtherTab.socket.connected).toBe(false);

    // En direct comme en différé, la partie continue pour les autres.
    for (const room of [live, slow]) {
      expect(room.state.phase).toBe('playing');
      expect(room.state.players.filter((p) => p.forfeited)).toHaveLength(1);
      expect([bob, chloe]).toContain(awaitedId(room.state));
      expect([bob, chloe]).toContain(room.state.hostId);
    }
    expect(awaited.map((call) => call.code)).toContain(slow.code);
    // Au salon il rend son siège, et la barre avec ; seul à table, il la ferme.
    expect(lobby.state.players.map((p) => p.id)).toEqual([chloe]);
    expect(lobby.state.hostId).toBe(chloe);
    expect(rooms.get(alone.code)).toBeUndefined();

    // Et rien ne revient : ni à l'écriture suivante, ni au redémarrage.
    const { hands } = live.state.round!;
    const turn = awaitedId(live.state);
    const [card] = hands[turn]!;
    expect(live.apply({ type: 'DISCARD', playerId: turn, cardIds: [`${card!.suit}${card!.rank}`] }).ok).toBe(true);
    rooms.stop();
    rooms = openRooms();
    expect(rooms.get(live.code)!.state.players).toHaveLength(3);
    expect(rooms.get(slow.code)!.state.players).toHaveLength(3);
    for (const { code } of [live, slow, lobby]) {
      expectNoTrace('une partie reprise', JSON.stringify(rooms.get(code)!.state));
    }
    expectNoTrace('la base après redémarrage', everythingStored());
  });

  it('laisse aux adversaires leur historique, sous un nom neutre', async () => {
    const before = users.getHistory(bob);
    await api('/api/me', gone, 'DELETE');

    const { history } = (await (await api('/api/me/history', bob)).json()) as { history: GameHistoryEntry[] };
    expect(history).toHaveLength(2);
    expect(history.map((g) => g.standings.map((s) => s.score))).toEqual(
      before.map((g) => g.standings.map((s) => s.score)),
    );
    for (const game of history) {
      const [ghost, ...others] = game.standings.filter((s) => s.deleted);
      expect(ghost).toEqual({ pseudo: '—', avatar: '👤', score: ghost!.score, deleted: true });
      expect(others).toEqual([]);
      expect(game.standings[game.myRank - 1]!.pseudo).toBe('Bob');
    }
    const board = (await (await api('/api/me/leaderboard', bob)).json()) as { leaderboard: LeaderboardRow[] };
    expect(board.leaderboard.map((row) => row.pseudo).sort()).toEqual(['Bob', 'Chloé']);
    expectNoTrace('l’API des autres', JSON.stringify([history, board]));
  });

  it('laisse finir la partie qu’il ne restait qu’à deux, et la compte sans lui', async () => {
    const duel = playing([gone, bob], bob, 'async');
    await api('/api/me', gone, 'DELETE');
    expect(duel.state.phase).toBe('game-over');
    const [last] = users.getHistory(bob);
    expect(last).toMatchObject({ code: duel.code, won: true });
    expect(last!.standings.filter((s) => s.deleted)).toHaveLength(1);
    expectNoTrace('la base', everythingStored());
  });

  it('disparaît aussi de l’écran de fin d’une partie déjà jouée', async () => {
    const over = playing([gone, bob], bob, 'live');
    finish(over);
    const bobTab = await openTab(bob);
    await bobTab.ask('room:join', { code: over.code });
    bobTab.received.length = 0;
    await api('/api/me', gone, 'DELETE');
    await settle(bobTab);
    expect(bobTab.view().players.filter((p) => p.deleted)).toHaveLength(1);
    expectNoTrace('l’écran de fin', bobTab.received.join('\n'));
  });

  it('ne retire que lui : un homonyme garde son nom, un autre compte ses liens', async () => {
    const twin = newUserId();
    users.create(twin, 'Zébulon', '🦊');
    finish(playing([twin, gone, bob], bob, 'live'));
    db.prepare('INSERT INTO magic_links (token_hash, user_id, email, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)').run('autre', bob, 'bob@exemple.be', 9e15);

    await api('/api/me', gone, 'DELETE');
    const [game] = users.getHistory(twin);
    expect(game!.standings[game!.myRank - 1]!.pseudo).toBe('Zébulon');
    expect(game!.standings.filter((s) => s.deleted)).toHaveLength(1);
    expect(db.prepare('SELECT email FROM magic_links').pluck().all()).toEqual(['bob@exemple.be']);
    // Les parties de côté servent encore aux autres : elles restent, sans lui.
    expect(db.prepare('SELECT code FROM live_rooms_aside').pluck().all()).toEqual(['LOIN']);
    const games = (await (await api('/api/me/games', bob)).json()) as { games: ActiveGame[] };
    expect(games.games).toEqual([]);
  });
});
