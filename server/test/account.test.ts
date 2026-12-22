import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { io as connect } from 'socket.io-client';
import type { PublicUser } from '@zapzap/shared';
import { signToken } from '../src/auth/tokens';
import { startServer, type TestServer } from './support/server';

/** Le profil, par les routes que l'application appelle vraiment. */

let id: string;
let server: TestServer;
let token: string;
let accounts = 0;

beforeEach(async () => {
  // Un compte neuf à chaque fois : le plafond de modifications se compte par
  // compte, et survit au serveur de test.
  id = `u_alice_${++accounts}`;
  server = await startServer();
  server.users.create(id, 'Alice', '⚡');
  token = signToken(id);
});

afterEach(async () => {
  await server.stop();
});

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; user?: PublicUser }> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as { user?: PublicUser }) };
}

/** Un vrai JPEG, d'un pixel. */
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APf6KKK//9k=';

describe('pseudo et avatar', () => {
  it('se changent, et le changement tient', async () => {
    const res = await api('PATCH', '/api/me', { pseudo: '  Alix ', avatar: '🔥' });
    expect(res.status).toBe(200);
    expect(res.user).toMatchObject({ id, pseudo: 'Alix', avatar: '🔥' });
    expect((await api('GET', '/api/me')).user).toMatchObject({ pseudo: 'Alix', avatar: '🔥' });
  });

  it.each([[{ pseudo: '   ', avatar: '⚡' }], [{ pseudo: 'x'.repeat(21), avatar: '⚡' }], [{ avatar: '⚡' }], [{}]])(
    'refuse %j sans rien changer',
    async (body) => {
      expect((await api('PATCH', '/api/me', body)).status).toBe(400);
      expect(server.users.get(id)).toMatchObject({ pseudo: 'Alice', avatar: '⚡' });
    },
  );
});

/** La photo telle qu'un navigateur la voit : ce que sert l'adresse portée par le profil. */
async function shownPhoto(): Promise<string | null> {
  const { photo } = (await api('GET', '/api/me')).user!;
  if (photo === null) return null;
  const res = await fetch(new URL(photo, server.url));
  return `data:${res.headers.get('content-type')};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
}

describe('photo', () => {
  it('s’enregistre, puis s’efface', async () => {
    expect((await api('PUT', '/api/me/photo', { photo: JPEG })).status).toBe(200);
    expect(await shownPhoto()).toBe(JPEG);
    expect((await api('PUT', '/api/me/photo', { photo: null })).status).toBe(200);
    expect(await shownPhoto()).toBeNull();
  });

  /*
   * La photo repart dans les vues de toute la table et finit dans un `src` :
   * une adresse distante y ferait révéler l'adresse IP de chaque adversaire, un
   * SVG ou une image lourde feraient pire.
   */
  it.each([
    ['une adresse distante', 'https://exemple.be/photo.jpg'],
    ['un SVG', 'data:image/svg+xml;base64,PHN2Zy8+'],
    ['une page', 'data:text/html;base64,PGI+'],
    ['un JPEG étiqueté autrement', JPEG.replace('image/jpeg', 'image/webp')],
    ['une image trop lourde', JPEG.replace('=', '').padEnd(70_000, 'A')],
    ['autre chose qu’un texte', 42],
    ['rien du tout', undefined],
  ])('refuse %s et garde l’ancienne', async (_name, photo) => {
    await api('PUT', '/api/me/photo', { photo: JPEG });
    expect((await api('PUT', '/api/me/photo', { photo })).status).toBe(400);
    expect(await shownPhoto()).toBe(JPEG);
  });
});

describe('suppression du compte', () => {
  it('efface tout, et le jeton ne sert plus à rien', async () => {
    server.users.recordGameResult(id, true, 1, 1, 12);
    expect((await api('DELETE', '/api/me')).status).toBe(200);

    expect(server.users.get(id)).toBeNull();
    expect(server.users.getStats(id).gamesPlayed).toBe(0);
    expect((await api('GET', '/api/me')).status).toBe(401);

    const socket = connect(server.url, { auth: { token }, transports: ['websocket'], reconnection: false });
    const verdict = await new Promise<string>((resolve) => {
      socket.once('connect', () => resolve('connecté'));
      socket.once('connect_error', (error) => resolve(error.message));
    });
    socket.disconnect();
    expect(verdict).toBe('INVALID_TOKEN');
  });
});
