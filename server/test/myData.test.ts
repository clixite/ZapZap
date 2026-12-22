import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { seat, startServer, type TestServer } from './support/server';

/**
 * « Télécharger mes données » : le joueur emporte son dossier.
 *
 * Ce que le dossier contient, et ce qu'il tait, est vérifié dans dossier.test.ts.
 */

let server: TestServer;
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => {
  vi.useRealTimers();
  await server.stop();
});

const download = (token?: string) =>
  fetch(`${server.url}/api/me/data`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

it('rend son dossier, et le sien seulement, dans un fichier qui se lit', async () => {
  const { players } = await seat(server, 'alice', 'bob');
  server.users.moderation.report({ reporterId: 'u_bob', reportedId: 'u_alice', pseudo: 'alice', photo: '', code: 'DITE', reason: 'name' });
  const reply = await download(players[0].token);
  expect(reply.status).toBe(200);
  expect(reply.headers.get('content-type')).toContain('application/json');
  expect(reply.headers.get('cache-control')).toBe('no-store');
  const text = await reply.text();
  expect(text).toMatch(/^\{\n {2}"account": \{\n {4}"id": "u_alice",\n/);
  expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(server.users.dossier('u_alice'))));
  expect(text).not.toMatch(/bob|DITE/);
});

it('ne se demande pas sans compte', async () => {
  expect((await download()).status).toBe(401);
});

it('se demande trois fois, puis il faut attendre — sans gêner les autres', async () => {
  const { players } = await seat(server, 'carl', 'dora');
  for (let i = 0; i < 3; i++) expect((await download(players[0].token)).status).toBe(200);
  const refused = await download(players[0].token);
  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({ error: 'RATE_LIMITED' });
  expect((await download(players[1].token)).status).toBe(200);
});
