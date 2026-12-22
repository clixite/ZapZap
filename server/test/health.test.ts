import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardId } from '@zapzap/shared';
import { createApp } from '../src/app';
import { signToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { describeError } from '../src/log';
import { Metrics, metrics, observeSockets } from '../src/metrics';
import { RoomManager } from '../src/rooms/RoomManager';
import type { GameServer } from '../src/sockets/contract';
import { registerHandlers } from '../src/sockets/handlers';
import { killServers, startServer } from './serverProcess';

let http: HttpServer;
let url: string;

async function serve(db: Db): Promise<void> {
  http = createServer(createApp(db));
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => http.close(() => resolve()));
});

describe('la sonde de santé', () => {
  it('décrit le service sans rien de personnel', async () => {
    const db = openDatabase(':memory:');
    new UsersRepo(db).create('u_alice', 'Alice', '⚡');
    await serve(db);
    const res = await fetch(`${url}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    // La liste est fermée exprès : ajouter un champ à une route publique doit
    // être un geste réfléchi.
    expect(Object.keys(body).sort()).toEqual(
      [
        'commit',
        'concerns',
        'connections',
        'databaseMs',
        'loopLagMs',
        'ok',
        'rooms',
        'stalledTables',
        'uptimeS',
        'version',
      ].sort(),
    );
    expect(body.ok).toBe(true);
    db.close();
  });

  it('passe à 503 quand la base ne répond plus, et la vie du processus reste à 200', async () => {
    const db = openDatabase(':memory:');
    await serve(db);
    db.close();
    const res = await fetch(`${url}/api/health`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false });
    // Docker regarde celle-ci : redémarrer ne répare pas une base, mais coupe
    // toutes les parties.
    expect((await fetch(`${url}/api/health/live`)).status).toBe(200);
  });

  it('voit une base en lecture seule, que toutes les lectures disent saine, puis son retour', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zapzap-health-'));
    const path = join(dir, 'zapzap.db');
    openDatabase(path).close();
    const db = new Database(path);
    db.pragma('query_only = ON');
    await serve(db);
    vi.useFakeTimers({ toFake: ['Date'] });

    expect((await fetch(`${url}/api/health`)).status).toBe(503);
    db.pragma('query_only = OFF');
    vi.advanceTimersByTime(3_000);
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('n’écrit pas sur le disque à chaque appel', async () => {
    const db = openDatabase(':memory:');
    await serve(db);
    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    await fetch(`${url}/api/health`);
    const after = changes();
    for (let i = 0; i < 20; i++) await fetch(`${url}/api/health`);
    expect(changes()).toBe(after);
    db.close();
  });
});

describe('les compteurs', () => {
  it('ne répondent pas à une requête venue d’un proxy', async () => {
    const db = openDatabase(':memory:');
    await serve(db);
    expect((await fetch(`${url}/api/metrics`)).status).toBe(200);
    for (const header of ['x-forwarded-for', 'x-real-ip', 'forwarded']) {
      expect((await fetch(`${url}/api/metrics`, { headers: { [header]: '127.0.0.1' } })).status).toBe(404);
    }
    db.close();
  });

  it('suivent les parties, les coups et les refus en regardant passer les réponses', async () => {
    const db = openDatabase(':memory:');
    const users = new UsersRepo(db);
    users.create('u_alice', 'Alice', '⚡');
    http = createServer(createApp(db));
    const io: GameServer = new Server(http);
    const rooms = new RoomManager(io, db, { botDelayMs: 1, turnTimeoutMs: 60_000 });
    observeSockets(io);
    registerHandlers({ io, rooms, users });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

    const names = ['gamesStarted', 'moves', 'rateLimited', 'forfeits'] as const;
    const before = Object.fromEntries(names.map((name) => [name, metrics.value(name)]));
    const gained = () => Object.fromEntries(names.map((name) => [name, metrics.value(name) - before[name]]));

    const socket: Socket = connect(url, { auth: { token: signToken('u_alice') }, transports: ['websocket'] });
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    await socket.emitWithAck('room:create');
    await socket.emitWithAck('room:addBot');
    await socket.emitWithAck('game:start');
    // Un coup refusé n'est pas un coup joué.
    await socket.emitWithAck('game:discard', { cardIds: ['S9', 'H2'] });
    expect(gained()).toEqual({ gamesStarted: 1, moves: 0, rateLimited: 0, forfeits: 0 });

    // Le premier donneur est tiré au sort : on donne si c'est à nous, sinon on défausse.
    for (let i = 0; i < 100 && gained().moves === 0; i++) {
      const { phase, round } = rooms.findRoomOf('u_alice')!.state;
      if (phase === 'dealing') await socket.emitWithAck('game:deal', { handSize: 5 });
      const card = round?.hands['u_alice']?.[0];
      if (phase === 'playing' && card) await socket.emitWithAck('game:discard', { cardIds: [cardId(card)] });
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(gained().moves).toBeGreaterThan(0);
    expect(metrics.moveDurations()!.max).toBeGreaterThan(0);

    for (let i = 0; i < 60; i++) socket.emit('room:setPace', {}, () => {});
    await socket.emitWithAck('room:setPace', {});
    expect(gained().rateLimited).toBeGreaterThan(0);

    socket.close();
    rooms.stop();
    await io.close();
    http = createServer().listen(0);
    db.close();
  });
});

describe('les seuils de capacité', () => {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Occupe le fil par à-coups, comme le ferait une diffusion trop lourde. */
  async function work(durationMs: number): Promise<void> {
    const end = performance.now() + durationMs;
    while (performance.now() < end) {
      const until = performance.now() + 100;
      while (performance.now() < until);
      await pause(1);
    }
  }

  beforeEach(() => {
    http = createServer().listen(0);
  });

  it('sonnent quand le fil est occupé et en retard, puis se taisent', async () => {
    const measured = new Metrics(600);
    await work(700);
    expect(measured.capacity().loopBusyPercent).toBeGreaterThan(60);
    expect([measured.exceeds('loopBusyPercent'), measured.exceeds('loopLagP99Ms')]).toEqual([true, true]);
    await pause(700);
    measured.loop();
    expect(measured.exceeds('loopBusyPercent')).toBe(false);
  });

  it('laissent passer l’effort du démarrage', async () => {
    const measured = new Metrics(60_000);
    await work(300);
    expect(measured.capacity().loopBusyPercent).toBeGreaterThan(60);
    expect(measured.exceeds('loopBusyPercent')).toBe(false);
  });

  it('comptent les connexions, limite comprise', async () => {
    const measured = new Metrics(20);
    await pause(30);
    let connections = 10_000;
    measured.gauge('connections', () => connections);
    expect(measured.exceeds('connections')).toBe(false);
    connections += 1;
    expect(measured.exceeds('connections')).toBe(true);
  });
});

describe('un port déjà pris', () => {
  afterEach(killServers);

  it('arrête le second serveur avec un message clair, sans toucher au premier', async () => {
    http = createServer().listen(0);
    const first = await startServer({ DB_PATH: ':memory:' });
    const second = spawnSync(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
      env: { ...process.env, PORT: new URL(first.url).port, JWT_SECRET: 'x', MAIL_PROVIDER: 'none', DB_PATH: ':memory:' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(second.status).toBe(1);
    expect(second.stdout + second.stderr).toMatch(/server\.listen_failed.*EADDRINUSE/);
    expect((await fetch(`${first.url}/api/health`)).ok).toBe(true);
  }, 60_000);
});

describe('le journal', () => {
  afterEach(killServers);

  it('n’emballe pas le serveur quand plus personne ne le lit', async () => {
    http = createServer().listen(0);
    // Sous NODE_ENV=test, Express n'écrit rien et le test ne prouverait rien.
    const server = await startServer({ DB_PATH: ':memory:', NODE_ENV: 'production' });
    server.child.stdout!.destroy();
    server.child.stderr!.destroy();
    // Un corps illisible fait écrire une erreur, sur une sortie qui n'existe plus.
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${server.url}/api/guest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{',
        signal: AbortSignal.timeout(5_000),
      });
      expect(res.status).toBe(400);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const body = await fetch(`${server.url}/api/metrics`, { signal: AbortSignal.timeout(5_000) }).then((r) => r.json());
    expect(body).toMatchObject({ exceptions: 0 });
  }, 60_000);

  it('ne laisse passer ni adresse ni jeton', () => {
    const { message } = describeError(new Error('refusé pour alice@exemple.be, jeton eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl'));
    expect(message).toBe('Error: refusé pour <adresse>, jeton <jeton>');
  });
});
