import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { HANDOFF_TTL_MS } from '../src/auth/handoff';
import { signToken, readToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { sweepStale } from '../src/db/housekeeping';
import { UsersRepo } from '../src/db/users.repo';

/**
 * Retrouver son compte quand le stockage est vide.
 *
 * Safari efface le stockage d'un site après sept jours d'usage sans visite, et
 * l'application posée sur l'écran d'accueil commence avec le sien, vide. Un
 * cookie posé par le serveur survit au premier et suit dans la seconde.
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

const DAY = 24 * 60 * 60_000;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const bearer = (userId: string) => ({ authorization: `Bearer ${signToken(userId)}` });
const rows = () => db.prepare('SELECT COUNT(*) FROM handoffs').pluck().get() as number;

/** Les cookies d'un navigateur : ce que le serveur pose, il le représente tant que cela vaut. */
class Jar {
  private until = Infinity;
  constructor(public cookie = '') {}
  /** L'installation : une copie, puis chacun sa vie. */
  copy = () => new Jar(this.cookie);

  async call(path: string, headers: Record<string, string> = {}, method = 'POST'): Promise<Response> {
    if (Date.now() > this.until) this.cookie = '';
    const res = await fetch(url + path, { method, headers: { ...headers, ...(this.cookie ? { cookie: this.cookie } : {}) } });
    const set = res.headers.get('set-cookie');
    if (set) {
      const age = /Max-Age=(\d+)/.exec(set);
      this.cookie = age ? set.split(';')[0]! : '';
      this.until = age ? Date.now() + Number(age[1]) * 1_000 : Infinity;
    }
    return res;
  }
  /** Une visite, compte en main. */
  visit = (userId: string) => this.call('/api/auth/handoff', bearer(userId));
  /** Une ouverture, stockage vide. */
  async claim(device: 'app' | 'browser' = 'browser'): Promise<string> {
    const res = await this.call('/api/auth/handoff/claim', { 'x-zapzap-device': device });
    const body = (await res.json()) as { token?: string; user?: { id: string }; error?: string };
    if (body.token) expect(readToken(body.token)?.sub).toBe(body.user!.id);
    return body.user?.id ?? `${res.status} ${body.error}`;
  }
}
const NOTHING = '404 NO_HANDOFF';

async function visited(userId = 'u_alice'): Promise<Jar> {
  const jar = new Jar();
  expect((await jar.visit(userId)).status).toBe(204);
  expect(jar.cookie).not.toBe('');
  return jar;
}

describe('dans Safari, le stockage effacé', () => {
  it('rend le même compte des mois plus tard, autant de fois qu’il le faut', async () => {
    const safari = await visited();
    for (let i = 0; i < 4; i++) {
      later(100 * DAY);
      expect(await safari.claim()).toBe('u_alice');
    }
    // Rendre le compte prolonge, sans rien accumuler.
    expect(rows()).toBe(1);
  });

  it('se prolonge au fil des visites, sans écrire en base à chacune', async () => {
    const safari = await visited();
    const first = safari.cookie;
    const expiry = () => db.prepare('SELECT expires_at FROM handoffs').pluck().get();
    const before = expiry();
    later(DAY);
    // Reposé quand même : Safari a pu l'écourter la fois d'avant.
    expect((await safari.visit('u_alice')).headers.get('set-cookie')).toContain(`Max-Age=${HANDOFF_TTL_MS / 1_000}`);
    expect(expiry()).toBe(before);
    for (let month = 0; month < 20; month++) {
      later(30 * DAY);
      await safari.visit('u_alice');
    }
    expect(safari.cookie).toBe(first);
    expect(await safari.claim()).toBe('u_alice');
  });

  it('finit par s’éteindre, et le ménage l’emporte', async () => {
    const safari = await visited();
    const kept = safari.copy();
    later(HANDOFF_TTL_MS + 1_000);
    expect(await kept.claim()).toBe(NOTHING);
    sweepStale(db, Date.now());
    expect(rows()).toBe(0);
  });

  it('se redemande si la réponse s’est perdue, avant comme après ses en-têtes', async () => {
    const safari = await visited();
    await safari.copy().claim();
    expect(await safari.claim()).toBe('u_alice');
    const app = safari.copy();
    await app.claim('app');
    expect(await app.claim('app')).toBe('u_alice');
  });
});

describe('une base perdue, puis restaurée', () => {
  /** Les comptes et leurs billets disparaissent, puis reviennent d'une sauvegarde. */
  async function incident(during: () => Promise<void>): Promise<void> {
    const saved = db.prepare('SELECT * FROM handoffs').all() as { ticket_hash: string; user_id: string; expires_at: number }[];
    users.deleteAccount('u_alice');
    expect(rows()).toBe(0);
    await during();
    users.create('u_alice', 'Alice', '⚡');
    for (const row of saved) {
      db.prepare('INSERT INTO handoffs (ticket_hash, user_id, expires_at) VALUES (?, ?, ?)').run(row.ticket_hash, row.user_id, row.expires_at);
    }
  }

  it('le cookie n’ouvrait plus rien, mais il est resté : il rend encore le compte', async () => {
    const safari = await visited();
    await incident(async () => {
      expect(await safari.claim()).toBe(NOTHING);
      expect((await safari.visit('u_alice')).status).toBe(401);
    });
    expect(await safari.claim()).toBe('u_alice');
  });

  it('un compte créé entre-temps prend sa place', async () => {
    const safari = await visited();
    await incident(async () => {
      expect(await safari.claim()).toBe(NOTHING);
      await safari.visit('u_bob');
    });
    expect(await safari.claim()).toBe('u_bob');
  });
});

describe('dans l’application installée', () => {
  it('ouvre le compte de Safari, puis tient le sien à part', async () => {
    const safari = await visited();
    const app = safari.copy();
    expect(await app.claim('app')).toBe('u_alice');
    expect(app.cookie).not.toBe(safari.cookie);

    // L'application passe à un autre compte : Safari n'y perd pas le sien.
    await app.visit('u_bob');
    expect(await safari.claim()).toBe('u_alice');
    expect(await app.claim('app')).toBe('u_bob');
  });

  it('n’attend pas que l’application en cache se soit mise à jour', async () => {
    const safari = await visited();
    const app = safari.copy();
    // La version d'avant présente une preuve tirée au hasard, et ne demande qu'installée.
    const res = await app.call('/api/auth/handoff/claim', { 'x-zapzap-device': randomBytes(32).toString('base64url') });
    expect(res.status).toBe(200);
    expect(app.cookie).not.toBe(safari.cookie);
  });

  it('accepte ce que la version d’avant avait préparé pour un jour, et le garde', async () => {
    const ticket = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(ticket).digest('hex');
    db.prepare('INSERT INTO handoffs (ticket_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hash, 'u_alice', Date.now() + DAY);
    const safari = new Jar(`zapzap-handoff=${ticket}`);
    expect(await safari.copy().claim('app')).toBe('u_alice');
    await safari.visit('u_alice');
    later(300 * DAY);
    expect(await safari.claim()).toBe('u_alice');
  });
});

describe('ce qui le révoque', () => {
  it('la suppression du compte, sur cet appareil et partout', async () => {
    const safari = await visited();
    const app = safari.copy();
    await app.claim('app');
    expect((await safari.call('/api/me', bearer('u_alice'), 'DELETE')).status).toBe(200);
    expect(safari.cookie).toBe('');
    expect(rows()).toBe(0);
    expect(await app.claim('app')).toBe(NOTHING);
    expect(users.get('u_alice')).toBeNull();
  });

  it('un changement de compte : il suit le nouveau, et l’ancien cookie n’ouvre plus rien', async () => {
    const safari = await visited();
    const before = safari.copy();
    await safari.visit('u_bob');
    expect(await before.claim()).toBe(NOTHING);
    expect(await safari.claim()).toBe('u_bob');
  });

  it('un compte n’en garde que dix : le moins récemment vu s’en va', async () => {
    const jars: Jar[] = [];
    for (let i = 0; i < 12; i++) {
      jars.push(await visited());
      later(DAY);
    }
    expect(rows()).toBe(10);
    expect(await jars[0]!.claim()).toBe(NOTHING);
    expect(await jars.at(-1)!.claim()).toBe('u_alice');
  });
});

describe('ce que personne ne peut en faire', () => {
  it('la page ne peut pas le lire, et il ne part qu’en HTTPS vers ce seul nom', async () => {
    const res = await fetch(`${url}/api/auth/handoff`, { method: 'POST', headers: { ...bearer('u_alice'), 'x-forwarded-proto': 'https' } });
    const cookie = res.headers.get('set-cookie')!;
    // `__Host-` : un autre site du même domaine ne peut pas en poser un à sa place.
    expect(cookie).toMatch(/^__Host-zapzap-handoff=[\w-]{43};/);
    // Quatre cents jours : Chrome n'accorde pas davantage.
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', `Max-Age=${400 * 24 * 3_600}`]) {
      expect(cookie).toContain(attribute);
    }
    expect(cookie).not.toContain('Domain');
  });

  it('il n’est une identité pour aucune autre route', async () => {
    const safari = await visited();
    const routes = [
      ['GET', '/api/me'],
      ['GET', '/api/me/games'],
      ['GET', '/api/me/history'],
      ['GET', '/api/me/leaderboard'],
      ['PATCH', '/api/me'],
      ['PUT', '/api/me/photo'],
      ['DELETE', '/api/me'],
      ['POST', '/api/push/subscribe'],
      ['POST', '/api/push/unsubscribe'],
      ['POST', '/api/auth/handoff'],
    ] as const;
    const ticket = safari.cookie.split('=')[1]!;
    for (const [method, path] of routes) {
      expect(`${path} ${(await safari.copy().call(path, {}, method)).status}`).toBe(`${path} 401`);
      const asBearer = { authorization: `Bearer ${ticket}` };
      expect(`${path} ${(await safari.copy().call(path, asBearer, method)).status}`).toBe(`${path} 401`);
    }
    expect(users.get('u_alice')).not.toBeNull();
  });

  it('un autre site ne déclenche rien : ni lien, ni formulaire', async () => {
    const safari = await visited();
    const ticket = safari.cookie.split('=')[1]!;
    expect((await safari.copy().call('/api/auth/handoff/claim', {}, 'GET')).status).not.toBe(200);
    // Un formulaire ne sait pas poser d'en-tête, et un script d'ailleurs doit le
    // demander d'abord : personne ne le lui accorde.
    const forged = await safari.copy().call('/api/auth/handoff/claim', { 'content-type': 'application/x-www-form-urlencoded' });
    expect(forged.status).toBe(400);
    expect(forged.headers.get('set-cookie')).toBeNull();
    const asked = await fetch(`${url}/api/auth/handoff/claim`, {
      method: 'OPTIONS',
      headers: { origin: 'https://ailleurs.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-zapzap-device' },
    });
    expect(asked.headers.get('access-control-allow-origin')).toBeNull();
    // Et le billet dans l'adresse ne vaut rien.
    expect((await new Jar().call(`/api/auth/handoff/claim?zapzap-handoff=${ticket}`, { 'x-zapzap-device': 'browser' })).status).toBe(404);
  });

  it('il faut tenir un compte pour en poser un', async () => {
    const res = await new Jar().call('/api/auth/handoff');
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect((await new Jar().visit('u_inconnu')).status).toBe(401);
  });

  it('la base n’en garde que l’empreinte', async () => {
    const safari = await visited();
    expect(JSON.stringify(db.prepare('SELECT * FROM handoffs').all())).not.toContain(safari.cookie.split('=')[1]);
  });

  it('ne rien avoir à retrouver ne fait attendre personne, même derrière une seule adresse', async () => {
    const claim = (jar: Jar, address: string) =>
      jar.call('/api/auth/handoff/claim', { 'x-zapzap-device': 'browser', 'x-forwarded-for': address });
    const guess = () => new Jar(`zapzap-handoff=${randomBytes(32).toString('base64url')}`);
    // Une école entière : les uns découvrent le jeu, les autres gardent un cookie
    // qui n'ouvre plus rien. L'inscription s'ouvre aussitôt pour tous.
    for (let i = 0; i < 300; i++) expect((await claim(new Jar(), '203.0.113.7')).status).toBe(404);
    for (let i = 0; i < 300; i++) expect((await claim(guess(), '203.0.113.7')).status).toBe(404);
  });

  it('se faire rendre le même compte en boucle finit par attendre, sans gêner les autres', async () => {
    const alice = await visited();
    const bob = await visited('u_bob');
    let refused = 0;
    for (let i = 0; i < 200; i++) {
      const res = await alice.call('/api/auth/handoff/claim', { 'x-zapzap-device': 'browser' });
      if (res.status === 429) refused++;
    }
    expect(refused).toBeGreaterThan(0);
    expect(await bob.claim()).toBe('u_bob');
    later(60_000);
    expect(await alice.claim()).toBe('u_alice');
  });

  it('un cookie illisible n’est pas une panne', async () => {
    for (const cookie of ['zapzap-handoff=', 'zapzap-handoff=%E0%A4%A', '=;;=', 'autre=1; zapzap-handoff=court']) {
      expect(await new Jar(cookie).claim()).toBe(NOTHING);
    }
  });
});
