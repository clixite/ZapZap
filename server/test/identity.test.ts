import jwt from 'jsonwebtoken';
import { io as connect } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config';
import { signToken } from '../src/auth/tokens';
import { startServer, type TestServer } from './support/server';

/**
 * Qui l'on est ne se déclare pas : cela se prouve, par une signature.
 *
 * Un jeton refusé sur une seule porte ne protège rien, d'où le balayage : chaque
 * faux jeton est présenté à chaque route qui agit au nom d'un joueur, et à la
 * connexion temps réel.
 */

const VICTIM = 'u_victime';
let server: TestServer;

beforeEach(async () => {
  server = await startServer();
  server.users.create(VICTIM, 'Victime', '⚡');
});

afterEach(async () => {
  await server.stop();
});

const FORGED: [string, () => string][] = [
  ['l’identifiant nu', () => VICTIM],
  ['un jeton signé par un autre secret', () => jwt.sign({ sub: VICTIM }, `${config.jwtSecret}-autre`)],
  ['un jeton non signé', () => jwt.sign({ sub: VICTIM }, '', { algorithm: 'none' })],
  ['un jeton périmé', () => jwt.sign({ sub: VICTIM }, config.jwtSecret, { expiresIn: -60 })],
  ['un jeton au contenu retouché', () => {
    const [header, , signature] = signToken('u_autre').split('.');
    const payload = Buffer.from(JSON.stringify({ sub: VICTIM })).toString('base64url');
    return `${header}.${payload}.${signature}`;
  }],
];

const ROUTES: [string, string, unknown?][] = [
  ['GET', '/api/me'],
  ['GET', '/api/me/games'],
  ['GET', '/api/me/history'],
  ['GET', '/api/me/leaderboard'],
  ['PATCH', '/api/me', { pseudo: 'Pirate', avatar: '🔥' }],
  ['PUT', '/api/me/photo', { photo: null }],
  ['DELETE', '/api/me'],
];

/** Sans service de notification, un vrai jeton y obtient 503 : à part, donc. */
const PUSH_ROUTES: typeof ROUTES = [
  ['POST', '/api/push/subscribe', {}],
  ['POST', '/api/push/unsubscribe', {}],
];

function call([method, path, body]: (typeof ROUTES)[number], authorization?: string): Promise<Response> {
  return fetch(`${server.url}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function socketVerdict(token: string): Promise<string> {
  const socket = connect(server.url, { auth: { token }, transports: ['websocket'], reconnection: false });
  return new Promise<string>((resolve) => {
    socket.once('connect', () => resolve('connecté'));
    socket.once('connect_error', (error) => resolve(error.message));
  }).finally(() => socket.disconnect());
}

describe('un faux jeton n’ouvre aucune porte', () => {
  it.each(FORGED)('%s', async (_name, forge) => {
    const token = forge();
    for (const route of [...ROUTES, ...PUSH_ROUTES]) {
      const res = await call(route, `Bearer ${token}`);
      expect(res.status, `${route[0]} ${route[1]}`).toBe(401);
    }
    expect(await socketVerdict(token)).toBe('INVALID_TOKEN');
    // Et le compte visé est resté tel quel, présent compris.
    expect(server.users.get(VICTIM)).toMatchObject({ pseudo: 'Victime', avatar: '⚡' });
  });

  it('un jeton valable pour un compte qui n’existe plus', async () => {
    const token = signToken('u_parti');
    for (const route of ROUTES) {
      expect((await call(route, `Bearer ${token}`)).status, `${route[0]} ${route[1]}`).toBe(401);
    }
    expect(await socketVerdict(token)).toBe('INVALID_TOKEN');
  });

  it('pas de jeton du tout non plus', async () => {
    for (const route of [...ROUTES, ...PUSH_ROUTES]) {
      expect((await call(route)).status, `${route[0]} ${route[1]}`).toBe(401);
    }
  });
});

describe('le vrai jeton, lui, ouvre', () => {
  // Le contrôle du contrôle : si tout répondait 401, le balayage ci-dessus
  // passerait au vert sans rien prouver.
  it('chaque route et la connexion temps réel', async () => {
    const token = signToken(VICTIM);
    expect(await socketVerdict(token)).toBe('connecté');
    for (const route of ROUTES) {
      const res = await call(route, `Bearer ${token}`);
      expect(res.status, `${route[0]} ${route[1]}`).toBe(200);
    }
  });
});

describe('le secret de signature', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const loadConfig = (env: Record<string, string>) => {
    vi.resetModules();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    return import('../src/config');
  };

  it('manque en production : le serveur refuse de démarrer', async () => {
    // Un secret par défaut est un secret public : le dépôt l'est.
    await expect(loadConfig({ NODE_ENV: 'production', JWT_SECRET: '' })).rejects.toThrow(/JWT_SECRET/);
  });

  it('fourni en production : c’est lui qui sert', async () => {
    const secret = 'un-secret-de-test-assez-long-pour-etre-accepte-0123456789';
    const loaded = await loadConfig({ NODE_ENV: 'production', JWT_SECRET: secret });
    expect(loaded.config.jwtSecret).toBe(secret);
  });
});
