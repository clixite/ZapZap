import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { killServers, startServer, type ServerProcess } from './serverProcess';

/**
 * Une préproduction sur la machine des joueurs : elle ne s'ouvre qu'avec son mot
 * de passe, et ne touche jamais à une base qui n'est pas la sienne.
 */

const PASSWORD = 'mot-de-passe-d-essai';
const PREPROD = { NODE_ENV: 'production', INSTANCE: 'preprod', ACCESS_PASSWORD: PASSWORD, BACKUP_DAILY: '0' };
const basic = (password: string) => `Basic ${Buffer.from(`zapzap:${password}`).toString('base64')}`;

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zapzap-instance-'));
  dbPath = join(dir, 'zapzap.db');
});
afterEach(() => {
  killServers();
  rmSync(dir, { recursive: true, force: true });
});

/** Une installation qui a déjà vécu : créée, puis arrêtée proprement. */
async function settled(env: Record<string, string>): Promise<Buffer> {
  await (await startServer({ ...env, DB_PATH: dbPath, NEW_DATABASE: '1' })).stop('SIGTERM');
  return readFileSync(dbPath);
}

const connects = (server: ServerProcess, headers: Record<string, string>, token: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = io(server.url, { transports: ['websocket'], extraHeaders: headers, auth: { token }, reconnection: false });
    const done = (ok: boolean) => {
      socket.disconnect();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('connect_error', () => done(false));
  });

describe('la porte de la préproduction', () => {
  let server: ServerProcess;
  const ask = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    fetch(server.url + path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });

  beforeEach(async () => {
    server = await startServer({ ...PREPROD, DB_PATH: dbPath, NEW_DATABASE: '1' });
  }, 40_000);

  it('demande un mot de passe partout, sauf à la surveillance', async () => {
    for (const path of ['/', '/j/ABCD', '/api/push/key', '/robots.txt', '/icons/../index.html']) {
      const res = await ask(path);
      expect([path, res.status]).toEqual([path, 401]);
      expect(res.headers.get('www-authenticate')).toMatch(/^Basic /);
    }
    expect((await ask('/', { authorization: basic('faux') })).status).toBe(401);
    expect((await ask('/', { cookie: 'zapzap_acces=00ff' })).status).toBe(401);
    expect((await ask('/api/health')).status).toBe(200);
    expect((await ask('/api/health/live')).status).toBe(200);
  }, 40_000);

  it('n’est jamais indexée, mot de passe ou non', async () => {
    for (const password of ['faux', PASSWORD]) {
      expect((await ask('/api/push/key', { authorization: basic(password) })).headers.get('x-robots-tag')).toBe('noindex, nofollow');
    }
  }, 40_000);

  it('laisse ensuite passer le jeton du joueur, en HTTP et en temps réel', async () => {
    const opened = await ask('/api/push/key', { authorization: basic(PASSWORD) });
    expect(opened.status).toBe(200);
    const cookie = opened.headers.get('set-cookie')!.split(';')[0];
    expect(opened.headers.get('set-cookie')).toMatch(/HttpOnly/);
    expect(cookie).not.toContain(PASSWORD);

    const { token } = (await ask('/api/guest', { cookie, 'content-type': 'application/json' }, {
      method: 'POST',
      body: JSON.stringify({ pseudo: 'Alice', avatar: '⚡' }),
    }).then((r) => r.json())) as { token: string };
    expect((await ask('/api/me', { cookie, authorization: `Bearer ${token}` })).status).toBe(200);
    expect(await connects(server, { cookie }, token)).toBe(true);

    // Sans le cookie, un jeton valable ne suffit pas. Et pas de 401 : l'appareil oublierait son compte.
    expect((await ask('/api/me', { authorization: `Bearer ${token}` })).status).toBe(403);
    expect(await connects(server, {}, token)).toBe(false);
  }, 40_000);
});

describe('la production', () => {
  it('ne demande rien et ne change aucun en-tête', async () => {
    const server = await startServer({ NODE_ENV: 'production', DB_PATH: dbPath, NEW_DATABASE: '1', BACKUP_DAILY: '0' });
    const res = await fetch(`${server.url}/api/push/key`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  }, 40_000);
});

describe('la base d’une autre instance', () => {
  const PROD = { NODE_ENV: 'production', BACKUP_DAILY: '0' };

  it.each([
    ['la préproduction refuse celle des joueurs', PROD, PREPROD],
    ['la production refuse celle de la préproduction', PREPROD, PROD],
    ['une autre instance d’essai refuse aussi', PREPROD, { ...PREPROD, INSTANCE: 'essai' }],
  ])('%s, sans y écrire', async (_nom, owner, intruder) => {
    const before = await settled(owner);
    // Même avec l'autorisation de créer une base : elle ne vaut pas pour celle d'un autre.
    await expect(startServer({ ...intruder, DB_PATH: dbPath, NEW_DATABASE: '1' })).rejects.toThrow('database.foreign');
    expect(readFileSync(dbPath).equals(before)).toBe(true);
  }, 60_000);

  it('chacune se rouvre sur la sienne', async () => {
    await settled(PREPROD);
    const again = await startServer({ ...PREPROD, DB_PATH: dbPath });
    expect(await fetch(`${again.url}/api/health`).then((r) => r.json())).toMatchObject({ ok: true });
  }, 60_000);

  it('sans mot de passe, la préproduction ne démarre pas', async () => {
    await expect(startServer({ ...PREPROD, ACCESS_PASSWORD: '', DB_PATH: dbPath, NEW_DATABASE: '1' })).rejects.toThrow('instance.open');
  }, 40_000);
});
