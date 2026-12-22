import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { renewedToken, signToken, readToken } from '../src/auth/tokens';
import { config } from '../src/config';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';

/**
 * Le jeton d'un invité est la seule clé de son compte : ce qui le prolonge et
 * ce qui le refuse décide de qui perd ses parties.
 */

const DAY = 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);

/** Un jeton délivré il y a `age` jours, tel que le serveur l'aurait signé alors. */
function tokenAged(age: number, userId = 'u_a'): string {
  return jwt.sign({ sub: userId, iat: now() - age * DAY }, config.jwtSecret, { expiresIn: '365d' });
}

describe('jeton', () => {
  it('se relit', () => {
    expect(readToken(signToken('u_a'))?.sub).toBe('u_a');
  });

  it('n’accepte que l’algorithme avec lequel on signe', () => {
    // Signé avec le bon secret, donc refusé pour son algorithme et rien d'autre.
    const other = jwt.sign({ sub: 'u_a' }, config.jwtSecret, { algorithm: 'HS512', expiresIn: '365d' });
    expect(readToken(other)).toBeNull();
  });

  it('reste le même pendant la première moitié de sa vie', () => {
    expect(renewedToken(signToken('u_a'))).toBeNull();
    expect(renewedToken(tokenAged(182))).toBeNull();
  });

  it('est remplacé dans la seconde, pour une année entière', () => {
    const fresh = renewedToken(tokenAged(183));
    expect(fresh).not.toBeNull();
    const { sub, exp } = jwt.decode(fresh!) as { sub: string; exp: number };
    expect(sub).toBe('u_a');
    expect(exp - now()).toBeGreaterThan(364 * DAY);
  });

  it('ne ressuscite ni un jeton expiré ni un jeton inventé', () => {
    expect(renewedToken(tokenAged(366))).toBeNull();
    expect(renewedToken('nimporte.quoi.dutout')).toBeNull();
  });

  it('laisse tranquille un jeton sans échéance', () => {
    expect(renewedToken(jwt.sign({ sub: 'u_a' }, config.jwtSecret))).toBeNull();
  });
});

describe('/api/me', () => {
  let db: Db;
  let users: UsersRepo;
  let http: HttpServer;
  let url: string;

  beforeEach(async () => {
    db = openDatabase(':memory:');
    users = new UsersRepo(db);
    users.create('u_a', 'Alice', '⚡');
    http = createServer(createApp(db));
    await new Promise<void>((resolve) => http.listen(0, resolve));
    url = `http://localhost:${(http.address() as AddressInfo).port}/api/me`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => http.close(() => resolve()));
    db.close();
  });

  const me = (token: string) => fetch(url, { headers: { authorization: `Bearer ${token}` } });

  it('ne rend pas de jeton quand celui du joueur est récent', async () => {
    const body = (await (await me(signToken('u_a'))).json()) as { user: { id: string }; token?: string };
    expect(body.user.id).toBe('u_a');
    expect(body).not.toHaveProperty('token');
  });

  it('rend un jeton neuf quand le sien a passé la moitié de sa durée', async () => {
    const res = await me(tokenAged(200));
    const body = (await res.json()) as { user: { id: string }; token?: string };
    expect(readToken(body.token!)?.sub).toBe('u_a');
    // Une réponse qui porte une clé ne reste dans aucun cache.
    expect(res.headers.get('cache-control')).toBe('no-store');
    // L'ancien vaut toujours : un autre onglet le tient peut-être encore.
    expect((await me(tokenAged(200))).status).toBe(200);
  });

  /*
   * La décision, écrite noir sur blanc : un compte supprimé se refuse comme un
   * jeton faux. L'appareil qui l'a gardé doit pouvoir repartir de
   * l'inscription ; toute autre réponse le laisserait « en reconnexion » sur un
   * compte qui ne reviendra pas.
   */
  it('refuse le jeton d’un compte supprimé comme un jeton faux', async () => {
    const token = signToken('u_a');
    users.deleteAccount('u_a');
    for (const refused of [token, 'nimporte.quoi.dutout']) {
      const res = await me(refused);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'INVALID_TOKEN' });
    }
  });
});
