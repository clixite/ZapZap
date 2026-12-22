import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { magicLinkRoutes } from '../src/auth/magicLink';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';

/**
 * Un lien magique ouvre un compte à qui le détient : passé son quart d'heure,
 * il ne doit plus rien ouvrir, même s'il n'a jamais servi.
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
  app.use(
    '/api',
    magicLinkRoutes(db, users, {
      enabled: true,
      provider: 'console',
      sendMagicLink: async (_email, sent) => {
        link = sent;
      },
    }),
  );
  http = createServer(app);
  await new Promise<void>((resolve) => http.listen(0, resolve));
  url = `http://localhost:${(http.address() as AddressInfo).port}`;
  // L'horloge seule : les minuteurs de Node doivent continuer de tourner.
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  db.close();
});

async function verifyAfter(minutes: number): Promise<{ status: number; body: { token?: string; error?: string } }> {
  await fetch(`${url}/api/auth/magic-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'nico@exemple.be' }),
  });
  vi.setSystemTime(Date.now() + minutes * 60_000);
  const token = new URL(link).searchParams.get('t')!;
  const res = await fetch(`${url}/api/auth/verify?t=${token}`);
  return { status: res.status, body: (await res.json()) as { token?: string; error?: string } };
}

describe('l’échéance d’un lien magique', () => {
  it('passée, il n’ouvre ni ne crée aucun compte', async () => {
    const { status, body } = await verifyAfter(16);
    expect(status).toBe(400);
    expect(body.error).toBe('LINK_EXPIRED');
    expect(body.token).toBeUndefined();
    expect(users.getByEmail('nico@exemple.be')).toBeNull();
  });

  it('pas encore atteinte, il fonctionne', async () => {
    const { status, body } = await verifyAfter(14);
    expect(status).toBe(200);
    expect(body.token).toBeTruthy();
  });
});
