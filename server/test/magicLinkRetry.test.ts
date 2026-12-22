import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINK_RETRY_MS, magicLinkRoutes } from '../src/auth/magicLink';
import { readToken, signToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { sweepStale } from '../src/db/housekeeping';
import { UsersRepo } from '../src/db/users.repo';
import { profileSchema } from '../src/profile';
import { PUSH_LOCALES } from '../src/push/messages';

/**
 * Le lien a servi, mais la réponse s'est perdue.
 *
 * Un lien ne sert qu'une fois : sur un réseau qui lâche au mauvais moment, le
 * joueur le trouvait « expiré » sans avoir retrouvé son compte. L'appareil qui
 * l'a ouvert peut donc recommencer, quelques minutes, et lui seul.
 */

let db: Db;
let users: UsersRepo;
let http: HttpServer;
let url: string;
let link: string;

beforeEach(async () => {
  db = openDatabase(':memory:');
  users = new UsersRepo(db);
  const app = express();
  app.use(express.json());
  // Aucun e-mail ne part : la boîte aux lettres est cette variable.
  const mailer = { enabled: true, provider: 'console' as const, sendMagicLink: async (_: string, sent: string) => void (link = sent) };
  // Zoé joue une partie en ce moment.
  app.use('/api', magicLinkRoutes(db, users, mailer, (id) => (id === 'u_zoe' ? [{ phase: 'playing' }] : [])));
  http = createServer(app);
  await new Promise<void>((resolve) => http.listen(0, resolve));
  url = `http://localhost:${(http.address() as AddressInfo).port}`;
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  db.close();
});

const device = () => randomBytes(32).toString('base64url');
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function receiveLink(email = 'nico@exemple.be', bearer = ''): Promise<string> {
  await fetch(`${url}/api/auth/magic-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ email }),
  });
  return new URL(link).searchParams.get('t')!;
}

/** Le compte ouvert, ou le code du refus. */
async function open(token: string, proof?: string): Promise<string> {
  const res = await fetch(`${url}/api/auth/verify?t=${token}`, { headers: proof ? { 'x-zapzap-device': proof } : {} });
  const body = (await res.json()) as { token?: string; error?: string };
  return body.token ? readToken(body.token)!.sub : `${res.status} ${body.error}`;
}
const EXPIRED = '400 LINK_EXPIRED';

describe('un lien dont la réponse s’est perdue', () => {
  it('rouvre le même compte à l’appareil qui l’a ouvert', async () => {
    const token = await receiveLink();
    const phone = device();
    const account = await open(token, phone);
    later(30_000);
    expect(await open(token, phone)).toBe(account);
    expect(db.prepare('SELECT COUNT(*) FROM users').pluck().get()).toBe(1);
  });

  it('ne s’ouvre à personne d’autre, avec ou sans preuve', async () => {
    const token = await receiveLink();
    const phone = device();
    await open(token, phone);
    for (const other of [device(), undefined, '', phone.slice(0, -1), `${phone}x`]) {
      expect(await open(token, other)).toBe(EXPIRED);
    }
  });

  it('se referme au bout du délai, même pour lui', async () => {
    const token = await receiveLink();
    const phone = device();
    const account = await open(token, phone);
    later(LINK_RETRY_MS - 1_000);
    expect(await open(token, phone)).toBe(account);
    // Recommencer ne prolonge pas.
    later(2_000);
    expect(await open(token, phone)).toBe(EXPIRED);
  });

  it('laisse ce délai entier à un lien ouvert au dernier moment, ménage compris', async () => {
    const token = await receiveLink();
    const phone = device();
    later(15 * 60_000 - 1_000);
    const account = await open(token, phone);
    later(60_000);
    sweepStale(db, Date.now());
    expect(await open(token, phone)).toBe(account);
  });

  it('ne recrée pas un compte supprimé entre-temps', async () => {
    const token = await receiveLink();
    const phone = device();
    users.deleteAccount(await open(token, phone));
    expect(await open(token, phone)).toBe(EXPIRED);
    expect(users.getByEmail('nico@exemple.be')).toBeNull();
  });

  it('reste à usage unique pour une application d’avant, qui ne présente rien', async () => {
    const token = await receiveLink();
    expect(await open(token)).toMatch(/^u_/);
    expect(await open(token)).toBe(EXPIRED);
    // Et personne ne se l'approprie après coup.
    expect(await open(token, device())).toBe(EXPIRED);
  });

  it('ne se contente pas d’une preuve qu’on devine', async () => {
    const token = await receiveLink();
    expect(await open(token, 'telephone')).toMatch(/^u_/);
    expect(await open(token, 'telephone')).toBe(EXPIRED);
  });

  it('ne range la preuve que sous forme d’empreinte', async () => {
    const token = await receiveLink();
    const phone = device();
    await open(token, phone);
    expect(JSON.stringify(db.prepare('SELECT * FROM magic_links').all())).not.toContain(phone);
  });

  it('n’est pas consommé si le compte n’a pas pu s’écrire', async () => {
    const token = await receiveLink();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = vi.spyOn(UsersRepo.prototype, 'createWithEmail').mockImplementationOnce(() => {
      throw new Error('disque plein');
    });
    expect((await fetch(`${url}/api/auth/verify?t=${token}`)).status).toBe(500);
    failing.mockRestore();
    expect(await open(token)).toMatch(/^u_/);
  });
});

/** L'appareil qui ouvre le lien a déjà un compte : il demande d'abord lequel arriverait. */
describe('avant de remplacer un compte', () => {
  const player = (id: string, pseudo: string, email?: string) => {
    if (email) users.createWithEmail(id, pseudo, '⚡', email);
    else users.create(id, pseudo, '⚡');
    return signToken(id);
  };
  async function peek(token: string, bearer: string, proof?: string): Promise<unknown> {
    const res = await fetch(`${url}/api/auth/link/peek`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...(proof && { 'x-zapzap-device': proof }) },
      body: JSON.stringify({ link: token }),
    });
    const body = (await res.json()) as { error?: string };
    return body.error ? `${res.status} ${body.error}` : body;
  }

  it('dit quel compte ce lien ouvre et ce qu’on quitte, sans rien consommer', async () => {
    const zoe = player('u_zoe', 'Zoé');
    player('u_nico', 'Nico', 'nico@exemple.be');
    const token = await receiveLink();
    for (let i = 0; i < 2; i++) {
      expect(await peek(token, zoe)).toEqual({
        opens: { id: 'u_nico', pseudo: 'Nico', games: 0 },
        here: { id: 'u_zoe', games: 0, playing: true },
      });
    }
    expect(await open(token)).toBe('u_nico');
  });

  it('… l’invité que le lien rattache, encore sans adresse après la question', async () => {
    const zoe = player('u_zoe', 'Zoé');
    const token = await receiveLink('invite@exemple.be', player('u_invite', 'Invité'));
    expect(await peek(token, zoe)).toMatchObject({ opens: { id: 'u_invite', pseudo: 'Invité' } });
    expect(users.get('u_invite')!.isGuest).toBe(true);
  });

  it('… ou un compte tout neuf, qui n’existe pas encore', async () => {
    const zoe = player('u_zoe', 'Zoé');
    const token = await receiveLink('personne@exemple.be');
    expect(await peek(token, zoe)).toMatchObject({ opens: { id: null, pseudo: 'Joueur', games: 0 } });
    expect(users.getByEmail('personne@exemple.be')).toBeNull();
  });

  it('refuse un lien inconnu, périmé, ou déjà servi à un autre appareil', async () => {
    const zoe = player('u_zoe', 'Zoé');
    expect(await peek('inconnu', zoe)).toBe(EXPIRED);
    const token = await receiveLink();
    const phone = device();
    const opened = await open(token, phone);
    expect(await peek(token, zoe, phone)).toMatchObject({ opens: { id: opened } });
    expect(await peek(token, zoe, device())).toBe(EXPIRED);
    expect(await peek(token, zoe)).toBe(EXPIRED);
    const late = await receiveLink('tard@exemple.be');
    later(16 * 60_000);
    expect(await peek(late, zoe)).toBe(EXPIRED);
  });

  it('ne répond qu’à qui a un compte', async () => {
    expect(await peek(await receiveLink(), 'pas-un-jeton')).toBe('401 INVALID_TOKEN');
  });
});

describe('un compte né d’un lien', () => {
  const nameFor = async (email: string, language?: string) => {
    const token = await receiveLink(email);
    const res = await fetch(`${url}/api/auth/verify?t=${token}`, {
      headers: language === undefined ? {} : { 'accept-language': language },
    });
    return ((await res.json()) as { user: { pseudo: string } }).user.pseudo;
  };

  it('ne montre rien de l’adresse aux autres joueurs', async () => {
    const pseudo = await nameFor('camille.dupont@exemple.be');
    expect('camille.dupont@exemple.be').not.toContain(pseudo.toLowerCase());
  });

  it('porte un nom neutre, dans la langue du navigateur', async () => {
    expect(await nameFor('a@exemple.be', 'nl-BE,nl;q=0.9,en;q=0.5')).toBe('Speler');
    expect(await nameFor('b@exemple.be', 'ja,pl;q=0.8')).toBe('Gracz');
    for (const [i, language] of ['fr-BE', '*', 'ja'].entries()) {
      expect(await nameFor(`c${i}@exemple.be`, language)).toBe('Joueur');
    }
  });

  it('… que le profil accepte tel quel', async () => {
    for (const [i, language] of PUSH_LOCALES.entries()) {
      const pseudo = await nameFor(`d${i}@exemple.be`, language);
      expect(profileSchema.parse({ pseudo, avatar: '⚡' }).pseudo).toBe(pseudo);
    }
  });
});

describe('une base d’avant', () => {
  it('garde ses liens en attente, qui s’ouvrent et se rouvrent comme les autres', async () => {
    const token = await receiveLink();
    const before = 'token_hash, user_id, email, expires_at, used_at';
    db.exec(`
      ALTER TABLE magic_links RENAME TO apres;
      CREATE TABLE magic_links (token_hash TEXT PRIMARY KEY, user_id TEXT, email TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
      INSERT INTO magic_links (${before}) SELECT ${before} FROM apres;
      DROP TABLE apres;
    `);
    const path = join(mkdtempSync(join(tmpdir(), 'zapzap-liens-')), 'avant.db');
    db.exec(`VACUUM INTO '${path}'`);

    const upgraded = openDatabase(path);
    const app = express();
    app.use('/api', magicLinkRoutes(upgraded, new UsersRepo(upgraded), { enabled: false, provider: 'none', sendMagicLink: async () => {} }));
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
    const phone = device();
    const account = await open(token, phone);
    expect(account).toMatch(/^u_/);
    expect(await open(token, phone)).toBe(account);

    await new Promise<void>((resolve) => server.close(() => resolve()));
    upgraded.close();
    rmSync(dirname(path), { recursive: true });
  });
});
