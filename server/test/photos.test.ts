import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server, Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView, PublicUser } from '@zapzap/shared';
import { createApp } from '../src/app';
import { signToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { jpegFromDataUrl } from '../src/db/photos';
import { UsersRepo } from '../src/db/users.repo';
import { PHOTOS_PER_SECOND } from '../src/rateLimit';
import { RoomManager } from '../src/rooms/RoomManager';
import { jpeg } from './helpers/jpeg';

/**
 * La photo de profil : une adresse dans les vues, des octets servis à part.
 *
 * Ce qui compte ici n'est pas qu'une image s'affiche — le navigateur s'en
 * charge — mais que ses octets ne voyagent plus avec chaque coup, qu'elle
 * disparaisse quand on la retire, et que les comptes d'avant la retrouvent.
 */

let db: Db;
let users: UsersRepo;
let rooms: RoomManager;
let http: HttpServer;
let url: string;

/** Personne au bout du fil : les diffusions partent dans le vide. */
const io = { to: () => ({ emit: () => {} }), sockets: { sockets: new Map() } } as unknown as Server;

function openRooms(): RoomManager {
  return new RoomManager(io, db, { botDelayMs: 1e8, turnTimeoutMs: 1e8 });
}

beforeEach(async () => {
  db = openDatabase(':memory:');
  users = new UsersRepo(db);
  rooms = openRooms();
  http = createServer(createApp(db, () => rooms));
  await new Promise<void>((resolve) => http.listen(0, resolve));
  url = `http://localhost:${(http.address() as AddressInfo).port}`;
});

afterEach(async () => {
  rooms.stop();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  db.close();
});

const dataUrl = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;

function api(path: string, userId: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  return fetch(url + path, {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${signToken(userId)}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function putPhoto(userId: string, photo: string | null): Promise<string | null> {
  const res = await api('/api/me/photo', userId, { method: 'PUT', body: { photo } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { user: PublicUser }).user.photo;
}

/** Un compte tel que l'écrivait la version précédente : la data URL dans la ligne. */
function legacyPhoto(userId: string, photo: string): void {
  db.prepare('UPDATE users SET photo = ? WHERE id = ?').run(photo, userId);
}

describe('la photo a une adresse', () => {
  beforeEach(() => users.create('u_a', 'Alice', '⚡'));

  it('rend une adresse courte, qui ne dit rien du compte', async () => {
    const photo = await putPhoto('u_a', dataUrl(jpeg(1)));
    expect(photo).toMatch(/^\/api\/photo\/[0-9a-f]{32}\.jpg$/);
    const me = (await (await api('/api/me', 'u_a')).json()) as { user: PublicUser };
    expect(me.user.photo).toBe(photo);
  });

  it('sert les octets reçus, typés, et gardés une semaine', async () => {
    const photo = await putPhoto('u_a', dataUrl(jpeg(1)));
    // Sans jeton : c'est un `<img>` qui la demande, il n'en envoie pas.
    const res = await fetch(url + photo!);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, max-age=604800, immutable');
    expect(Buffer.from(await res.arrayBuffer()).equals(jpeg(1))).toBe(true);
  });

  it('change d’adresse avec le contenu, et l’ancienne ne répond plus', async () => {
    const first = await putPhoto('u_a', dataUrl(jpeg(1)));
    const second = await putPhoto('u_a', dataUrl(jpeg(2)));
    expect(second).not.toBe(first);
    expect((await fetch(url + first!)).status).toBe(404);
    expect((await fetch(url + second!)).status).toBe(200);
  });

  it('refuse ce qui n’est un JPEG que par son étiquette', async () => {
    const impostors = [
      dataUrl(Buffer.from('<script>alert(1)</script>')),
      dataUrl(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      dataUrl(Buffer.alloc(0)),
      dataUrl(jpeg(1), 'image/png'),
      dataUrl(jpeg(1, { size: 60_000 })),
      42,
    ];
    for (const photo of impostors) {
      const res = await api('/api/me/photo', 'u_a', { method: 'PUT', body: { photo } });
      expect(res.status).toBe(400);
    }
    expect(users.get('u_a')!.photo).toBeNull();
  });

  it('refuse une image dont les dimensions annoncées n’ont rien d’une pastille', async () => {
    const tooBig = [
      jpeg(1, { width: 65_000, height: 65_000 }),
      jpeg(1, { width: 65_000, sof: 0xc2 }),
      jpeg(1, { height: 257 }),
      // Zéro veut dire « on verra plus loin » : c'est une autre façon de ne pas le dire.
      jpeg(1, { height: 0 }),
      jpeg(1, { sof: null }),
      // Coupée au milieu de l'annonce, ou dont un segment ment sur sa longueur.
      jpeg(1).subarray(0, 95),
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xc0]),
      // Les vraies dimensions sont celles du procédé, pas celles d'un commentaire.
      Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0, 11, 0xff, 0xc0, 0, 17, 8, 0, 96, 0, 96]),
        jpeg(1, { width: 9_000 }).subarray(2),
      ]),
    ];
    for (const photo of tooBig) expect(jpegFromDataUrl(dataUrl(photo))).toBeNull();
    const res = await api('/api/me/photo', 'u_a', { method: 'PUT', body: { photo: dataUrl(tooBig[0]) } });
    expect(res.status).toBe(400);
    expect(users.get('u_a')!.photo).toBeNull();

    for (const fine of [jpeg(2, { sof: 0xc2 }), jpeg(3, { width: 192, height: 192 }), jpeg(4, { width: 1, height: 1 })]) {
      expect(jpegFromDataUrl(dataUrl(fine))).toEqual(fine);
    }
  });

  it('répond un 404 franc, jamais mis en cache, à une adresse inconnue ou mal formée', async () => {
    for (const name of [`${'0'.repeat(32)}.jpg`, 'u_a', 'u_a.jpg', '..%2F..%2Fzapzap.db', `${'0'.repeat(32)}`]) {
      const res = await fetch(`${url}/api/photo/${name}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'NOT_FOUND' });
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('freine qui en change en boucle : chaque changement est rediffusé à ses tables', async () => {
    users.create('u_boucle', 'Boucle', '⚡');
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) {
      statuses.push((await api('/api/me/photo', 'u_boucle', { method: 'PUT', body: { photo: null } })).status);
    }
    expect(statuses[0]).toBe(200);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('le débit des photos', () => {
  const CAFE = '203.0.113.7';
  const HOME = '198.51.100.9';
  const from = (address: string) => ({ 'x-forwarded-for': address });
  const upload = (userId: string, address: string) =>
    fetch(`${url}/api/me/photo`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${signToken(userId)}`, ...from(address) },
      body: JSON.stringify({ photo: null }),
    }).then((res) => res.status);
  /** Des téléchargements par paquets, comme des navigateurs qui ouvrent la même table. */
  async function download(path: string, address: string, count: number): Promise<number[]> {
    const statuses: number[] = [];
    while (statuses.length < count) {
      const batch = Array.from({ length: Math.min(60, count - statuses.length) }, async () => {
        const res = await fetch(url + path, { headers: from(address) });
        await res.arrayBuffer();
        return res.status;
      });
      statuses.push(...(await Promise.all(batch)));
    }
    return statuses;
  }

  // L'heure ne bouge que si on la bouge : sur une machine chargée, la recharge
  // suivrait la boucle et le test ne dirait plus rien.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    users.create('u_a', 'Alice', '⚡');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('laisse deux cents joueurs de la même adresse découvrir chacun une table de six, puis freine une boucle', async () => {
    const photo = (await putPhoto('u_a', dataUrl(jpeg(1))))!;
    expect(new Set(await download(photo, CAFE, 200 * 6))).toEqual(new Set([200]));
    expect(new Set(await download(photo, CAFE, 120))).toEqual(new Set([429]));

    // Le voisin n'y est pour rien, et le refus ne se met pas en cache : l'image reviendra.
    expect(await download(photo, HOME, 1)).toEqual([200]);
    const refused = await fetch(url + photo, { headers: from(CAFE) });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('cache-control')).toBe('no-store');

    vi.setSystemTime(Date.now() + 1_000);
    const next = await download(photo, CAFE, PHOTOS_PER_SECOND + 10);
    expect(next.filter((status) => status === 200)).toHaveLength(PHOTOS_PER_SECOND);
  }, 20_000);

  it('compte aussi les adresses de photo inventées', async () => {
    const guesses = await download(`/api/photo/${'0'.repeat(32)}.jpg`, CAFE, 1_260);
    expect(guesses[0]).toBe(404);
    expect(guesses.at(-1)).toBe(429);
  }, 20_000);

  it('borne les envois d’une adresse, quel que soit le nombre de comptes', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `u_cafe_${i}`);
    for (const id of ids) users.create(id, id, '⚡');
    const statuses: number[] = [];
    for (const id of ids) for (let i = 0; i < 15; i++) statuses.push(await upload(id, CAFE));
    // Trente personnes qui essaient chacune trois ou quatre photos passent.
    expect(statuses.slice(0, 120).every((status) => status === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    users.create('u_ailleurs', 'Zoé', '⚡');
    expect(await upload('u_ailleurs', HOME)).toBe(200);
  });

  it('un compte qui dépasse sa part ne prend pas celle de ses voisins', async () => {
    users.create('u_emballe', 'Max', '⚡');
    for (let i = 0; i < 200; i++) await upload('u_emballe', CAFE);
    expect(await upload('u_a', CAFE)).toBe(200);
  });
});

describe('une photo retirée cesse d’être servie', () => {
  beforeEach(() => {
    users.create('u_b', 'Bob', '⚡');
    users.create('u_c', 'Chloé', '⚡');
  });

  it('au retrait', async () => {
    const photo = await putPhoto('u_b', dataUrl(jpeg(1)));
    expect(await putPhoto('u_b', null)).toBeNull();
    expect((await fetch(url + photo!)).status).toBe(404);
  });

  it('à la suppression du compte', async () => {
    const photo = await putPhoto('u_b', dataUrl(jpeg(1)));
    expect((await api('/api/me', 'u_b', { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(url + photo!)).status).toBe(404);
  });

  it('sans emporter celle d’un autre qui avait la même', async () => {
    const mine = await putPhoto('u_b', dataUrl(jpeg(1)));
    const theirs = await putPhoto('u_c', dataUrl(jpeg(1)));
    expect(theirs).toBe(mine);
    await putPhoto('u_b', null);
    expect((await fetch(url + theirs!)).status).toBe(200);
  });
});

describe('les comptes d’avant', () => {
  it('sont lus comme les autres, une fois pour toutes', async () => {
    users.create('u_a', 'Alice', '⚡');
    legacyPhoto('u_a', dataUrl(jpeg(7)));
    const seenAt = db.prepare('SELECT seen_at FROM users WHERE id = ?').pluck().get('u_a');

    const photo = users.get('u_a')!.photo;
    expect(photo).toMatch(/^\/api\/photo\/[0-9a-f]{32}\.jpg$/);
    const res = await fetch(url + photo!);
    expect(Buffer.from(await res.arrayBuffer()).equals(jpeg(7))).toBe(true);

    // Relire ne refait pas le travail et ne change pas l'adresse.
    expect(users.get('u_a')!.photo).toBe(photo);
    expect(db.prepare('SELECT photo FROM users WHERE id = ?').pluck().get('u_a')).toBe(photo);
    // Être lu n'est pas s'être connecté.
    expect(db.prepare('SELECT seen_at FROM users WHERE id = ?').pluck().get('u_a')).toBe(seenAt);
  });

  it('se retrouvent aussi au classement et par leur e-mail', () => {
    users.create('u_a', 'Alice', '⚡');
    users.createWithEmail('u_b', 'Bob', '⚡', 'bob@exemple.be');
    legacyPhoto('u_b', dataUrl(jpeg(7)));
    for (const id of ['u_a', 'u_b']) {
      users.addHistoryEntry(id, {
        code: 'ABCD',
        playedAt: 1,
        playersCount: 2,
        myScore: 10,
        myRank: 1,
        won: true,
        standings: [],
      });
    }
    const row = users.getLeaderboard('u_a').find((r) => r.userId === 'u_b')!;
    expect(row.photo).toMatch(/^\/api\/photo\//);
    expect(users.getByEmail('bob@exemple.be')!.photo).toBe(row.photo);
  });

  it('perdent une « photo » qui n’en était pas une', () => {
    users.create('u_a', 'Alice', '⚡');
    legacyPhoto('u_a', dataUrl(Buffer.from('rien d’une image')));
    expect(users.get('u_a')!.photo).toBeNull();
  });
});

describe('en partie', () => {
  /** Un onglet attaché à une table, qui retient ce qu'on lui envoie. */
  function tab(): { socket: Socket; views: GameView[] } {
    const views: GameView[] = [];
    const socket = {
      emit: (event: string, payload: GameView) => {
        if (event === 'game:view') views.push(payload);
      },
      join: () => {},
      leave: () => {},
    };
    return { socket: socket as unknown as Socket, views };
  }

  async function seated(count: number) {
    const ids = Array.from({ length: count }, (_, i) => `u_${i}`);
    for (const [i, id] of ids.entries()) {
      users.create(id, `Joueur ${i}`, '⚡');
      await putPhoto(id, dataUrl(jpeg(i)));
    }
    const room = rooms.create(users.get(ids[0])!);
    for (const id of ids.slice(1)) room.apply({ type: 'ADD_PLAYER', player: users.get(id)! });
    return { ids, room };
  }

  it('la vue d’une table de six ne transporte pas une seule image', async () => {
    const { ids, room } = await seated(6);
    const { socket, views } = tab();
    room.attach(ids[0], socket);
    room.apply({ type: 'START_GAME', playerId: ids[0] });
    const wire = JSON.stringify(views.at(-1));
    expect(wire).not.toContain('data:');
    expect(wire.length).toBeLessThan(4_000);
  });

  it('changer de photo met à jour toutes ses tables, et la tablée le voit', async () => {
    const { ids, room } = await seated(2);
    const other = rooms.create(users.get(ids[1])!);
    room.apply({ type: 'START_GAME', playerId: ids[0] });
    const { socket, views } = tab();
    room.attach(ids[0], socket);

    const photo = await putPhoto(ids[1], dataUrl(jpeg(99)));
    // Sans cela, la table garderait l'ancienne adresse, qui ne répond plus.
    expect(views.at(-1)!.players.find((p) => p.id === ids[1])!.photo).toBe(photo);
    expect(other.state.players[0].photo).toBe(photo);
  });

  it('ne rediffuse rien quand rien n’a changé', async () => {
    const { ids, room } = await seated(2);
    const { socket, views } = tab();
    room.attach(ids[0], socket);
    const before = views.length;
    await putPhoto(ids[1], dataUrl(jpeg(1)));
    expect(views).toHaveLength(before);
  });

  it('un changement de pseudo ou d’avatar suit le même chemin', async () => {
    const { ids, room } = await seated(2);
    await api('/api/me', ids[1], { method: 'PATCH', body: { pseudo: 'Nouveau', avatar: '🦊' } });
    expect(room.state.players[1]).toMatchObject({ pseudo: 'Nouveau', avatar: '🦊' });
    expect(room.state.players[1].photo).toBe(users.get(ids[1])!.photo);
  });

  it('supprimer son compte retire sa photo de la table, pas son siège', async () => {
    const { ids, room } = await seated(3);
    room.apply({ type: 'START_GAME', playerId: ids[0] });
    await api('/api/me', ids[1], { method: 'DELETE' });
    expect(room.state.players).toHaveLength(3);
    expect(room.state.players[1]).toMatchObject({ seat: 1, photo: null, deleted: true });
  });

  it('une partie sauvegardée avec ses images revient avec des adresses', async () => {
    const { ids, room } = await seated(3);
    room.apply({ type: 'START_GAME', playerId: ids[0] });
    rooms.stop();

    // Ce qu'écrivait la version précédente : les images dans l'état. L'un des
    // joueurs a depuis changé de photo, un autre a supprimé son compte.
    const state = JSON.parse(
      db.prepare('SELECT state FROM live_rooms WHERE code = ?').pluck().get(room.code) as string,
    ) as { players: { photo: string }[] };
    state.players.forEach((p, i) => (p.photo = dataUrl(jpeg(i))));
    db.prepare('UPDATE live_rooms SET state = ? WHERE code = ?').run(JSON.stringify(state), room.code);
    users.updatePhoto(ids[1], jpeg(50));
    users.deleteAccount(ids[2]);

    rooms = openRooms();
    const players = rooms.get(room.code)!.state.players;
    expect(players.map((p) => p.photo)).toEqual([users.get(ids[0])!.photo, users.get(ids[1])!.photo, null]);
    expect(JSON.stringify(rooms.get(room.code)!.state)).not.toContain('data:');
  });
});
