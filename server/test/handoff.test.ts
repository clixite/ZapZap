import { randomBytes } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { HANDOFF_TTL_MS } from '../src/auth/handoff';
import { LINK_RETRY_MS } from '../src/auth/magicLink';
import { signToken, verifyToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { sweepStale } from '../src/db/housekeeping';
import { UsersRepo } from '../src/db/users.repo';

/**
 * Le compte suit quand Safari pose ZapZap sur l'écran d'accueil.
 *
 * L'application installée a son propre stockage, vide. iOS n'y copie qu'une
 * chose, une fois, à l'installation : les cookies.
 */

let db: Db;
let users: UsersRepo;
let http: HttpServer;
let url: string;

beforeEach(async () => {
  db = openDatabase(':memory:');
  users = new UsersRepo(db);
  users.create('u_alice', 'Alice', '⚡');
  users.create('u_bob', 'Bob', '🔥');
  http = createServer(createApp(db));
  await new Promise<void>((resolve) => http.listen(0, resolve));
  url = `http://localhost:${(http.address() as AddressInfo).port}`;
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  db.close();
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const device = () => randomBytes(32).toString('base64url');

/** Les cookies d'un navigateur : ce que le serveur pose, il le représente. */
class Jar {
  constructor(public cookie = '') {}
  /** L'installation : une copie, puis chacun sa vie. */
  copy = () => new Jar(this.cookie);

  async call(path: string, headers: Record<string, string> = {}, method = 'POST'): Promise<Response> {
    const res = await fetch(url + path, { method, headers: { ...headers, ...(this.cookie ? { cookie: this.cookie } : {}) } });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = /Max-Age=0|1970/.test(set) ? '' : set.split(';')[0]!;
    return res;
  }
  /** La page ouverte dans Safari prépare la suite. */
  offer = (userId: string) => this.call('/api/auth/handoff', { authorization: `Bearer ${signToken(userId)}` });
  /** L'application installée demande qui elle est. */
  async claim(proof = device()): Promise<string> {
    const res = await this.call('/api/auth/handoff/claim', { 'x-zapzap-device': proof });
    const body = (await res.json()) as { token?: string; user?: { id: string }; error?: string };
    if (body.token) expect(verifyToken(body.token)).toBe(body.user!.id);
    return body.user?.id ?? `${res.status} ${body.error}`;
  }
}
const NOTHING = '404 NO_HANDOFF';

describe('le passage vers l’application installée', () => {
  it('ouvre le même compte, sans rien demander', async () => {
    const safari = new Jar();
    expect((await safari.offer('u_alice')).status).toBe(204);
    const app = safari.copy();
    expect(await app.claim()).toBe('u_alice');
  });

  it('ne sert qu’une fois', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    await safari.copy().claim();
    expect(await safari.copy().claim()).toBe(NOTHING);
  });

  it('se rejoue sur le même appareil si la réponse s’est perdue, quelques minutes', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    const proof = device();
    const app = safari.copy();
    // Coupée après ses en-têtes : ce qu'ils disaient du cookie est déjà appliqué.
    await app.claim(proof);
    later(30_000);
    expect(await app.claim(proof)).toBe('u_alice');
    later(LINK_RETRY_MS);
    expect(await app.claim(proof)).toBe(NOTHING);
    // Éteint, il ne traîne pas dans l'application.
    expect(app.cookie).toBe('');
  });

  it('se rejoue même si le joueur est repassé par Safari entre-temps', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    const app = safari.copy();
    const proof = device();
    await safari.copy().claim(proof);
    await safari.offer('u_alice');
    expect(await app.claim(proof)).toBe('u_alice');
  });

  it('expire, même jamais servi', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    later(HANDOFF_TTL_MS + 1_000);
    expect(await safari.copy().claim()).toBe(NOTHING);
    sweepStale(db, Date.now());
    expect(db.prepare('SELECT COUNT(*) FROM handoffs').pluck().get()).toBe(0);
  });

  it('ne recrée pas un compte supprimé', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    users.deleteAccount('u_alice');
    expect(await safari.copy().claim()).toBe(NOTHING);
    expect(users.get('u_alice')).toBeNull();
  });
});

describe('ce que Safari garde prêt', () => {
  it('ne change pas à chaque visite, mais se renouvelle à mi-vie', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    const first = safari.cookie;
    later(HANDOFF_TTL_MS / 2 - 60_000);
    await safari.offer('u_alice');
    expect(safari.cookie).toBe(first);
    later(120_000);
    await safari.offer('u_alice');
    expect(safari.cookie).not.toBe(first);
    expect(await safari.copy().claim()).toBe('u_alice');
  });

  it('se renouvelle aussitôt servi : retirer l’icône et la reposer marche', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    await safari.copy().claim();
    await safari.offer('u_alice');
    expect(await safari.copy().claim()).toBe('u_alice');
  });

  it('suit le compte quand on en change, et n’ouvre plus l’ancien', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    const before = safari.copy();
    await safari.offer('u_bob');
    expect(await safari.copy().claim()).toBe('u_bob');
    expect(await before.claim()).toBe(NOTHING);
  });

  it('laisse à chaque appareil le sien, sans s’accumuler', async () => {
    const jars = Array.from({ length: 9 }, () => new Jar());
    for (const jar of jars) {
      await jar.offer('u_alice');
      later(1_000);
    }
    expect(db.prepare('SELECT COUNT(*) FROM handoffs').pluck().get()).toBeLessThanOrEqual(5);
    expect(await jars.at(-1)!.claim()).toBe('u_alice');
    expect(await jars.at(-2)!.claim()).toBe('u_alice');
  });
});

describe('ce que personne ne peut en faire', () => {
  it('la page ne peut pas lire le cookie, et il ne part qu’en HTTPS vers ce seul nom', async () => {
    const bearer = { authorization: `Bearer ${signToken('u_alice')}` };
    const res = await fetch(`${url}/api/auth/handoff`, { method: 'POST', headers: { ...bearer, 'x-forwarded-proto': 'https' } });
    const cookie = res.headers.get('set-cookie')!;
    // `__Host-` : un autre site du même domaine ne peut pas en poser un à sa place.
    expect(cookie).toMatch(/^__Host-zapzap-handoff=[\w-]{43};/);
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', `Max-Age=${HANDOFF_TTL_MS / 1_000}`]) {
      expect(cookie).toContain(attribute);
    }
    expect(cookie).not.toContain('Domain');
  });

  it('il faut tenir le compte pour préparer son passage', async () => {
    const res = await new Jar().call('/api/auth/handoff');
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect((await new Jar().offer('u_inconnu')).status).toBe(401);
  });

  it('une adresse n’y suffit pas : ni lien, ni paramètre', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    const ticket = safari.cookie.split('=')[1]!;
    expect((await safari.copy().call('/api/auth/handoff/claim', {}, 'GET')).status).not.toBe(200);
    for (const path of [`/api/auth/handoff/claim?t=${ticket}`, `/api/auth/handoff/claim?zapzap-handoff=${ticket}`]) {
      expect((await new Jar().call(path)).status).toBe(404);
    }
    // Et ces essais n'ont rien consommé.
    expect(await safari.claim()).toBe('u_alice');
  });

  it('la base n’en garde que l’empreinte', async () => {
    const safari = new Jar();
    await safari.offer('u_alice');
    expect(JSON.stringify(db.prepare('SELECT * FROM handoffs').all())).not.toContain(safari.cookie.split('=')[1]);
  });

  it('deviner est freiné par adresse, sans gêner le voisin', async () => {
    const guess = (address: string) =>
      new Jar(`zapzap-handoff=${device()}`).call('/api/auth/handoff/claim', { 'x-forwarded-for': address });
    let refused = 0;
    for (let i = 0; i < 80; i++) if ((await guess('203.0.113.7')).status === 429) refused++;
    expect(refused).toBeGreaterThan(0);
    expect((await guess('198.51.100.9')).status).toBe(404);
  });

  it('un cookie illisible n’est pas une panne', async () => {
    for (const cookie of ['zapzap-handoff=', 'zapzap-handoff=%E0%A4%A', '=;;=', 'autre=1; zapzap-handoff=court']) {
      expect(await new Jar(cookie).claim()).toBe(NOTHING);
    }
  });
});
