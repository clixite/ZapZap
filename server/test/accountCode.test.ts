import type { AddressInfo } from 'node:net';
import { createServer, type Server as HttpServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveGame } from '@zapzap/shared';
import { createApp, type RoomsPort } from '../src/app';
import { ADDRESS_BURST, ALPHABET, CODE_LENGTH, CODE_TTL_MS, MAX_TRIES, PREFIX_LENGTH } from '../src/auth/accountCode';
import { LINK_RETRY_MS } from '../src/auth/magicLink';
import { signToken, readToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { CODE_NOTICE_MS, sweepStale } from '../src/db/housekeeping';
import { UsersRepo } from '../src/db/users.repo';

/**
 * Le code à recopier : huit signes qui ouvrent un compte sur un autre appareil.
 *
 * Assez court pour se taper, donc assez court pour qu'on essaie de le deviner —
 * ou de se le faire donner.
 */

let db: Db;
let users: UsersRepo;
let http: HttpServer;
let url: string;
let games: Record<string, Pick<ActiveGame, 'phase'>[]>;

beforeEach(async () => {
  db = openDatabase(':memory:');
  users = new UsersRepo(db);
  users.create('u_alice', 'Alice', '⚡');
  users.create('u_zoe', 'Zoé', '🍀');
  games = {};
  const rooms = { gamesOf: (id: string) => games[id] ?? [], expulsionsOf: () => [], forgetPlayer: () => {} };
  http = createServer(createApp(db, () => rooms as unknown as RoomsPort));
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
const bearer = (userId: string) => ({ authorization: `Bearer ${signToken(userId)}` });
const PROOF = 'a'.repeat(64);

async function call(path: string, headers: Record<string, string> = {}, body?: unknown, method = 'POST') {
  const res = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, never> & { error?: string } };
}

interface Shown {
  id: string;
  code: string;
}
async function show(userId = 'u_alice'): Promise<Shown> {
  const { status, body } = await call('/api/auth/code', bearer(userId));
  expect(status).toBe(200);
  return body as unknown as Shown;
}
/** Le compte ouvert, ou le refus. */
async function open(code: string, { proof = PROOF, from = '203.0.113.7' } = {}): Promise<string> {
  const { status, body } = await call('/api/auth/code/open', { 'x-zapzap-device': proof, 'x-forwarded-for': from }, { code });
  const { token, user } = body as unknown as { token?: string; user?: { id: string } };
  if (token) expect(readToken(token)?.sub).toBe(user!.id);
  return user?.id ?? `${status} ${body.error}`;
}
const peek = (code: string, userId = 'u_zoe') => call('/api/auth/code/peek', bearer(userId), { code });
const state = async ({ id }: Shown, userId = 'u_alice') => {
  const { status, body } = await call(`/api/auth/code/${id}`, bearer(userId), undefined, 'GET');
  return status === 200 ? (body as unknown as { state: string }).state : `${status} ${body.error}`;
};
const REFUSED = '400 CODE_REFUSED';
/** Un autre code que celui-ci, au même début. */
const wrongEnd = (code: string, i = 0) => {
  const end = [...ALPHABET].map((c) => c + code.slice(PREFIX_LENGTH + 1)).filter((e) => e !== code.slice(PREFIX_LENGTH));
  return code.slice(0, PREFIX_LENGTH) + end[i % end.length];
};

describe('le code', () => {
  it('ouvre le compte ailleurs, une seule fois', async () => {
    const { code } = await show();
    expect(await open(code)).toBe('u_alice');
    expect(await open(code, { proof: 'b'.repeat(64) })).toBe(REFUSED);
  });

  it('fait huit signes, sans aucun qui se confonde avec un autre', async () => {
    const { code } = await show();
    expect(code).toHaveLength(CODE_LENGTH);
    expect([...code].every((c) => ALPHABET.includes(c))).toBe(true);
    for (const pair of ['0O', '1I', '1L', 'IL', '8B', '5S', '2Z', 'UV', '0Q']) {
      expect([...pair].filter((c) => ALPHABET.includes(c)).length, pair).toBeLessThan(2);
    }
  });

  it('se tape comme on veut, y compris le signe d’à côté', async () => {
    const { code } = await show();
    const mistaken = code.replace(/8/g, 'B').replace(/5/g, 'S').replace(/2/g, 'Z').replace(/V/g, 'U').toLowerCase();
    expect(await open(` ${mistaken.slice(0, 4)} - ${mistaken.slice(4)} `)).toBe('u_alice');
  });

  it('dure dix minutes', async () => {
    const first = await show();
    later(CODE_TTL_MS - 1_000);
    expect(await state(first)).toBe('live');
    expect((await peek(first.code)).status).toBe(200);
    later(2_000);
    expect(await open(first.code)).toBe(REFUSED);
    expect(await state(first)).toBe('gone');
  });

  it('est seul : en afficher un autre éteint le premier', async () => {
    const first = await show();
    const second = await show();
    expect(await open(first.code)).toBe(REFUSED);
    expect(await open(second.code)).toBe('u_alice');
  });

  it('se redemande du même appareil si la réponse s’est perdue, quelques minutes', async () => {
    const { code } = await show();
    await open(code);
    expect(await open(code)).toBe('u_alice');
    later(LINK_RETRY_MS + 1_000);
    expect(await open(code)).toBe(REFUSED);
  });

  it('demande un compte pour s’afficher, et part avec lui', async () => {
    expect((await call('/api/auth/code')).status).toBe(401);
    expect((await call('/api/auth/code', bearer('u_inconnu'))).status).toBe(401);
    const { code } = await show();
    users.deleteAccount('u_alice');
    expect(await open(code)).toBe(REFUSED);
    expect(db.prepare('SELECT COUNT(*) FROM account_codes').pluck().get()).toBe(0);
  });

  it('ne se lit pas dans la base', async () => {
    const { code } = await show();
    expect(JSON.stringify(db.prepare('SELECT * FROM account_codes').all())).not.toContain(code.slice(PREFIX_LENGTH));
  });
});

describe('deviner', () => {
  it('faux, périmé, déjà servi, trop court, absent : la même réponse', async () => {
    const used = await show('u_zoe');
    await open(used.code);
    const old = await show();
    const answers: unknown[] = [];
    const tryOpen = async (body: unknown) =>
      answers.push(await call('/api/auth/code/open', { 'x-zapzap-device': 'b'.repeat(64) }, body));
    await tryOpen({ code: wrongEnd(old.code) });
    await tryOpen({ code: used.code });
    await tryOpen({ code: 'AB' });
    await tryOpen({ code: 12 });
    await tryOpen({});
    later(CODE_TTL_MS + 1_000);
    await tryOpen({ code: old.code });
    expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(
      new Set([JSON.stringify({ status: 400, body: { error: 'CODE_REFUSED' } })]),
    );
  });

  it('une adresse n’a que quelques essais', async () => {
    const { code } = await show();
    for (let i = 0; i < ADDRESS_BURST; i++) expect(await open('AAAAAAAA')).toBe(REFUSED);
    expect(await open('AAAAAAAA')).toBe('429 RATE_LIMITED');
    expect(await open(code)).toBe('429 RATE_LIMITED');
    // La maison d'à côté n'y est pour rien.
    expect(await open(code, { from: '198.51.100.9' })).toBe('u_alice');
  });

  it('un code juste ne coûte rien : une classe entière passe derrière la même adresse', async () => {
    for (let i = 0; i < ADDRESS_BURST * 2; i++) {
      users.create(`u_${i}`, `J${i}`, '⚡');
      expect(await open((await show(`u_${i}`)).code, { proof: String(i).padStart(64, 'p') })).toBe(`u_${i}`);
    }
  });

  it('un code meurt au dixième essai faux, d’où qu’ils viennent', async () => {
    const shown = await show();
    for (let i = 0; i < MAX_TRIES; i++) expect(await open(wrongEnd(shown.code, i), { from: `198.51.100.${i}` })).toBe(REFUSED);
    expect(await open(shown.code)).toBe(REFUSED);
    // Le joueur le voit, et en affiche un autre.
    expect(await state(shown)).toBe('gone');
    expect(await open((await show()).code)).toBe('u_alice');
  });

  it('mille adresses qui se trompent ne ferment la porte à personne', async () => {
    const { code } = await show();
    const other = [...ALPHABET].find((c) => c !== code[0])!;
    for (let i = 0; i < 1_000; i++) await open(`${other}AAAAAAA`, { from: `10.0.${i >> 8}.${i & 255}` });
    expect(await open(code)).toBe('u_alice');
  });

  it('même sans limite d’adresses, un code a moins d’une chance sur cinquante mille de tomber', () => {
    // Avec le bon début, `MAX_TRIES` essais sur toutes les fins possibles.
    expect(MAX_TRIES / ALPHABET.length ** (CODE_LENGTH - PREFIX_LENGTH)).toBeLessThan(1 / 50_000);
    // Et une adresse seule, en dix minutes, moins d'une sur un milliard.
    expect((ADDRESS_BURST + CODE_TTL_MS / 30_000) / ALPHABET.length ** CODE_LENGTH).toBeLessThan(1e-9);
  });
});

describe('avant de remplacer un compte', () => {
  it('dit à qui est le code, et ce qu’on quitte, sans rien consommer', async () => {
    db.prepare('UPDATE stats SET games_played = 143 WHERE user_id = ?').run('u_alice');
    const shown = await show();
    const seen = await peek(shown.code);
    expect(seen).toEqual({
      status: 200,
      body: { opens: { id: 'u_alice', pseudo: 'Alice', games: 143 }, here: { games: 0, playing: false } },
    });
    expect(JSON.stringify(seen)).not.toMatch(/token|email/);
    expect(await state(shown)).toBe('live');
    expect(await open(shown.code)).toBe('u_alice');
  });

  it('dit si une partie est en cours sur le compte quitté — un salon n’en est pas une', async () => {
    const { code } = await show();
    games.u_zoe = [{ phase: 'lobby' }];
    expect((await peek(code)).body).toMatchObject({ here: { playing: false } });
    games.u_zoe = [{ phase: 'lobby' }, { phase: 'playing' }];
    expect((await peek(code)).body).toMatchObject({ here: { playing: true } });
  });

  it('regarder compte comme essayer', async () => {
    expect((await call('/api/auth/code/peek', {}, { code: (await show()).code })).status).toBe(401);
    for (let i = 0; i < ADDRESS_BURST; i++) expect((await peek('AAAAAAAA')).body).toEqual({ error: 'CODE_REFUSED' });
    expect((await peek('AAAAAAAA')).status).toBe(429);
  });
});

describe('l’appareil d’origine', () => {
  it('apprend que son code a servi, même des semaines après', async () => {
    const shown = await show();
    expect(await state(shown)).toBe('live');
    await open(shown.code);
    expect(await state(shown)).toBe('used');
    // Qui vient d'entrer ne peut pas l'effacer en demandant un autre code.
    await show();
    later(CODE_NOTICE_MS - CODE_TTL_MS);
    sweepStale(db, Date.now());
    expect(await state(shown)).toBe('used');
    later(CODE_TTL_MS + LINK_RETRY_MS + 1_000);
    sweepStale(db, Date.now());
    expect(await state(shown)).toBe('404 NO_CODE');
  });

  it('est le seul à pouvoir le demander', async () => {
    const shown = await show();
    expect(await state(shown, 'u_zoe')).toBe('404 NO_CODE');
    expect((await call(`/api/auth/code/${shown.id}`, {}, undefined, 'GET')).status).toBe(401);
  });

  it('ne fabrique pas des codes en boucle', async () => {
    const answers = [];
    for (let i = 0; i < 30; i++) answers.push((await call('/api/auth/code', bearer('u_alice'))).status);
    expect(answers).toContain(429);
    expect((await show('u_zoe')).code).toBeTruthy();
  });
});
