import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView } from '@zapzap/shared';
import { backupDatabase, backupDirFor, backupDue, backupsToPrune, startDailyBackups } from '../src/db/backup';
import { openDatabase } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { metrics } from '../src/metrics';

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zapzap-backup-'));
  dbPath = join(dir, 'zapzap.db');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('une copie', () => {
  it('est complète et saine pendant que la base est écrite', async () => {
    const db = openDatabase(dbPath);
    const users = new UsersRepo(db);
    for (let i = 0; i < 200; i++) users.create(`u_avant${i}`, 'Alice', '⚡');

    const file = join(dir, 'copie.db');
    const pending = backupDatabase(dbPath, file);
    // Le jeu continue pendant ce temps : ces écritures ne doivent ni échouer ni
    // laisser la copie à cheval sur deux instants.
    let during = 0;
    const writer = setInterval(() => users.create(`u_pendant${during++}`, 'Bob', '⚡'), 1);
    const result = await pending;
    clearInterval(writer);

    const copy = new Database(file, { readonly: true });
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    const count = (table: string) => (copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count('users')).toBeGreaterThanOrEqual(200);
    // Un compte s'écrit en deux tables : une copie incohérente les désaccorderait.
    expect(count('users') - count('stats')).toBeLessThanOrEqual(1);
    expect(result.users).toBe(count('users'));
    copy.close();
    // Un seul fichier, lisible par le seul propriétaire, sans brouillon à côté.
    expect(readdirSync(dir).filter((name) => name.includes('copie'))).toEqual(['copie.db']);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    db.close();
  });

  it('ne bloque pas les tables pendant qu’elle travaille', async () => {
    const db = openDatabase(dbPath);
    db.exec('CREATE TABLE lest (contenu TEXT)');
    const insert = db.prepare('INSERT INTO lest VALUES (?)');
    db.transaction(() => {
      for (let i = 0; i < 6_000; i++) insert.run('x'.repeat(10_000));
    })();

    let worst = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      worst = Math.max(worst, performance.now() - last);
      last = performance.now();
    }, 5);
    const startedAt = performance.now();
    await backupDatabase(dbPath, join(dir, 'copie.db'));
    const total = performance.now() - startedAt;
    clearInterval(beat);
    // Un fil bloqué jusqu'au bout n'aurait pas laissé battre une seule fois.
    worst = Math.max(worst, performance.now() - last);
    // Le plus long silence reste une fraction de la durée totale : le travail
    // s'est fait ailleurs. Un seuil absolu échouerait sur une machine chargée.
    expect(worst).toBeLessThan(total / 2);
    db.close();
  });

  it('échoue bruyamment, sans laisser de faux fichier, si la source est illisible', async () => {
    writeFileSync(dbPath, 'ceci n’est pas une base');
    await expect(backupDatabase(dbPath, join(dir, 'copie.db'))).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['zapzap.db']);
  });
});

describe('la rotation', () => {
  const name = (day: number) => `zapzap-${new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString().slice(0, 10)}.db`;

  it('garde sept jours puis quatre semaines, au fil de deux mois', () => {
    let files: { name: string; bytes: number }[] = [];
    for (let day = 0; day < 60; day++) {
      files.push({ name: name(day), bytes: 1 });
      const gone = backupsToPrune(files);
      files = files.filter((f) => !gone.includes(f.name));
      expect(files.length).toBeLessThanOrEqual(11);
    }
    const kept = files.map((f) => f.name).sort();
    // Le dernier jour est le dimanche 1er mars : restent les quatre dimanches d'avant.
    expect(kept.slice(-7)).toEqual([53, 54, 55, 56, 57, 58, 59].map(name));
    expect(kept.slice(0, -7)).toEqual([
      'zapzap-2026-02-01.db',
      'zapzap-2026-02-08.db',
      'zapzap-2026-02-15.db',
      'zapzap-2026-02-22.db',
    ]);
  });

  it('respecte la place allouée sans jamais jeter la plus récente', () => {
    const files = [0, 1, 2, 3].map((day) => ({ name: name(day), bytes: 100 }));
    expect(backupsToPrune(files, 250)).toEqual([name(1), name(0)]);
    expect(backupsToPrune(files, 10)).toEqual([name(2), name(1), name(0)]);
  });

  it('ne touche pas aux fichiers qu’elle n’a pas écrits', () => {
    const files = ['avant-restauration.db', 'zapzap.db', ...Array.from({ length: 20 }, (_, i) => name(i))];
    const gone = backupsToPrune(files.map((n) => ({ name: n, bytes: 1 })), 1);
    expect(gone).not.toContain('avant-restauration.db');
    expect(gone).not.toContain('zapzap.db');
  });

  it('se fait une fois par jour, à l’heure creuse, ou tout de suite s’il n’y a rien', () => {
    const at = (iso: string) => new Date(iso);
    expect(backupDue([], at('2026-01-05T20:00:00Z'))).toBe(true);
    expect(backupDue(['zapzap-2026-01-04.db'], at('2026-01-05T01:00:00Z'))).toBe(false);
    expect(backupDue(['zapzap-2026-01-04.db'], at('2026-01-05T03:00:00Z'))).toBe(true);
    expect(backupDue(['zapzap-2026-01-05.db'], at('2026-01-05T23:00:00Z'))).toBe(false);
  });
});

describe('la sauvegarde quotidienne', () => {
  it('écrit dans un sous-dossier du volume, une seule fois par jour, et ramasse les brouillons', async () => {
    const db = openDatabase(dbPath);
    new UsersRepo(db).create('u_alice', 'Alice', '⚡');
    const daily = startDailyBackups(dbPath, 1e9);
    const morning = new Date('2026-01-05T04:00:00Z');
    expect(await daily.tick(morning)).toMatchObject({ users: 1 });
    writeFileSync(join(backupDirFor(dbPath), '.zapzap-2026-01-04.db.en-cours'), 'coupé en plein travail');
    expect(await daily.tick(morning)).toBeNull();
    expect(await daily.tick(new Date('2026-01-06T04:00:00Z'))).toMatchObject({ users: 1 });
    expect(readdirSync(backupDirFor(dbPath)).sort()).toEqual(['zapzap-2026-01-05.db', 'zapzap-2026-01-06.db']);
    expect(daily.late()).toBe(false);
    daily.stop();
    db.close();
  });

  it('compte et journalise son échec sans gêner le serveur', async () => {
    writeFileSync(dbPath, 'ceci n’est pas une base');
    const before = metrics.value('backupFailures');
    const daily = startDailyBackups(dbPath, 1e9);
    expect(await daily.tick()).toBeNull();
    expect(metrics.value('backupFailures')).toBe(before + 1);
    expect(vi.mocked(console.error).mock.calls.flat().join()).toContain('backup.failed');
    daily.stop();
  });
});

/**
 * La restauration, jouée de bout en bout sur le vrai serveur.
 *
 * Une sauvegarde qu'on n'a jamais relue n'est qu'un espoir. On démarre le
 * serveur, on joue, on sauvegarde, on le tue sans ménagement, on détruit la
 * base, on restaure — et le joueur doit retrouver sa main avec le jeton qu'il
 * avait dans son téléphone.
 */
describe('la restauration', () => {
  const secret = 'secret-de-test';

  async function startServer(jwtSecret = secret) {
    const probe = createServer().listen(0);
    const { port } = probe.address() as AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
      env: { ...process.env, PORT: String(port), DB_PATH: dbPath, JWT_SECRET: jwtSecret, MAIL_PROVIDER: 'none' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      if (await fetch(`${url}/api/health`).then((r) => r.ok, () => false)) break;
      if (i > 150) throw new Error(`le serveur ne démarre pas :\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const stop = (signal: NodeJS.Signals) =>
      new Promise<number | null>((resolve) => {
        child.once('exit', resolve);
        child.kill(signal);
      });
    return { url, stop, output: () => output };
  }

  async function sitDown(url: string, token: string): Promise<{ socket: Socket; view: (p: (v: GameView) => boolean) => Promise<GameView> }> {
    const socket = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false });
    let latest: GameView | undefined;
    socket.on('game:view', (view: GameView) => (latest = view));
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    return {
      socket,
      view: async (predicate) => {
        for (let i = 0; i < 100; i++) {
          if (latest && predicate(latest)) return latest;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error('vue attendue jamais reçue');
      },
    };
  }

  it('rend son compte et sa partie en cours à un joueur', async () => {
    const first = await startServer();
    const guest = await fetch(`${first.url}/api/guest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pseudo: 'Alice', avatar: '⚡' }),
    });
    const { token } = (await guest.json()) as { token: string };
    const alice = await sitDown(first.url, token);
    const { code } = await alice.socket.emitWithAck('room:create');
    await alice.socket.emitWithAck('room:addBot');
    // Sans minuteur ni robot pressé, la main ne bouge plus une fois donnée.
    await alice.socket.emitWithAck('room:setPace', { pace: 'async' });
    await alice.socket.emitWithAck('game:start');
    const dealing = await alice.view((v) => v.phase !== 'lobby');
    if (dealing.phase === 'dealing') await alice.socket.emitWithAck('game:deal', { handSize: 5 });
    const before = await alice.view((v) => v.phase === 'playing' && (v.round?.myHand.length ?? 0) > 0);
    // L'état part sur le disque dans les deux secondes.
    await new Promise((resolve) => setTimeout(resolve, 2_300));

    const backup = join(dir, 'secours', 'zapzap-2026-01-05.db');
    expect(await backupDatabase(dbPath, backup)).toMatchObject({ users: 1, rooms: 1 });

    alice.socket.close();
    await first.stop('SIGKILL');
    for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });

    copyFileSync(backup, dbPath);
    const second = await startServer();
    expect(await fetch(`${second.url}/api/health`).then((r) => r.json())).toMatchObject({ ok: true, rooms: 1, concerns: [] });

    const back = await sitDown(second.url, token);
    expect(await back.socket.emitWithAck('room:join', { code })).toMatchObject({ ok: true });
    const after = await back.view((v) => v.code === code);
    expect(after.round?.myHand).toEqual(before.round?.myHand);
    expect(after.players.map((p) => p.pseudo)).toEqual(before.players.map((p) => p.pseudo));
    back.socket.close();
    expect(await second.stop('SIGTERM')).toBe(0);

    // La même base avec un autre secret : tous les comptes sont orphelins, et
    // le serveur doit le dire au lieu de se déclarer en pleine forme.
    const third = await startServer('un-autre-secret');
    expect((await fetch(`${third.url}/api/me`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect(await fetch(`${third.url}/api/health`).then((r) => r.json())).toMatchObject({ concerns: ['secret-changed'] });
    expect(third.output()).toContain('secret.changed');
    await third.stop('SIGTERM');
    expect(existsSync(dbPath)).toBe(true);
  }, 60_000);
});
