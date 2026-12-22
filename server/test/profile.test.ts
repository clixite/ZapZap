import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { cleanDisplayText, profileSchema } from '../src/profile';
import { RoomManager } from '../src/rooms/RoomManager';
import type { GameServer } from '../src/sockets/contract';
import { registerHandlers } from '../src/sockets/handlers';

/**
 * Ce qu'un pseudo a le droit de contenir.
 *
 * Les caractères en cause ne se voient pas : ils sont écrits en échappement, et
 * nommés, pour que l'on sache ce que l'on lit.
 */

describe('ce qui est retiré', () => {
  it.each([
    ['retour à la ligne', 'Jean\nPaul', 'Jean Paul'],
    ['tabulations et espaces en série', ' Jean \t  Paul ', 'Jean Paul'],
    ['espace insécable', 'Jean\u00A0Paul', 'Jean Paul'],
    ['contrôle C0', 'Ni\u0007co', 'Nico'],
    ['contrôle C1', 'Ni\u0085\u009Bco', 'Nico'],
    ['inversion droite-à-gauche', 'Nico\u202Egnp.', 'Nicognp.'],
    ['isolats de direction', '\u2067Nico\u2069', 'Nico'],
    ['marques de direction', '\u200FNico\u200E\u061C', 'Nico'],
    ['espace de largeur nulle', 'Ni\u200Bco', 'Nico'],
    ['liant entre deux lettres latines', 'Ni\u200Dco', 'Nico'],
    ['antiliant entre deux lettres latines', 'Ni\u200Cco', 'Nico'],
    ['marque d’ordre des octets', '\uFEFFNico', 'Nico'],
    ['trait d’union conditionnel', 'Ni\u00ADco', 'Nico'],
    ['présentation d’émoji hors émoji', 'Nico\uFE0F', 'Nico'],
    ['étiquettes hors drapeau', 'Nico\u{E0041}\u{E0042}', 'Nico'],
    ['demi-caractère orphelin', 'Ni\uD83Dco', 'Nico'],
    ['liant caché derrière un émoji', '🔥\u200DNico', '🔥Nico'],
    ['liant dissimulé par un autre invisible', '🔥\u200B\u200DNico', '🔥Nico'],
  ])('%s', (_name, raw, clean) => {
    expect(cleanDisplayText(raw)).toBe(clean);
  });

  it('écrit de la même façon ce qui se lit de la même façon', () => {
    // « é » en un caractère, ou « e » suivi d'un accent : deux pseudos
    // identiques à l'œil, et différents pour la machine.
    expect(cleanDisplayText('Rene\u0301')).toBe('Ren\u00E9');
  });
});

describe('ce qui reste intact', () => {
  it.each([
    ['famille', '👨‍👩‍👧‍👦'],
    ['métier avec teinte', '👩🏽‍🚀'],
    ['cœur en feu', '❤️‍🔥'],
    ['drapeau arc-en-ciel', '🏳️‍🌈'],
    ['pavillon pirate', '🏴‍☠️'],
    ['drapeau de l’Écosse', '🏴󠁧󠁢󠁳󠁣󠁴󠁿'],
    ['drapeau belge', '🇧🇪'],
    ['touche', '1️⃣'],
    ['teinte seule', '👍🏿'],
    ['avatar du jeu', '🌩️'],
    ['avatar du jeu, neige', '❄️'],
    ['accents', 'Zoë Müller-Świątek'],
    ['arabe', 'محمد'],
    ['persan avec antiliant', 'می\u200Cخواهم'],
    ['hébreu', 'שָׁלוֹם'],
    ['hindi avec liant', 'क्\u200Dष'],
    ['cinghalais avec liant', 'ශ්\u200Dරී'],
    ['tamoul', 'தமிழ்'],
    ['japonais', '山田さくら'],
    ['variante d’idéogramme', '葛\u{E0100}城'],
    ['coréen', '김민준'],
    ['grec', 'Αλέξανδρος'],
    ['thaï', 'สมชาย'],
  ])('%s', (_name, text) => {
    expect(cleanDisplayText(text)).toBe(text.normalize('NFC'));
  });
});

describe('ce qui est refusé', () => {
  const valid = (pseudo: string) => profileSchema.safeParse({ pseudo, avatar: '⚡' }).success;

  it.each([
    ['vide', ''],
    ['des espaces', '   '],
    ['des espaces de largeur nulle', '\u200B\u200B'],
    ['une seule marque de direction', '\u202E'],
    ['un blanc coréen', '\u3164'],
    ['un braille sans point', '\u2800'],
  ])('un nom que personne ne verrait : %s', (_name, raw) => {
    expect(valid(raw)).toBe(false);
  });

  it('mesure la longueur après nettoyage', () => {
    expect(valid('a'.repeat(20))).toBe(true);
    expect(valid(`\u200B${'a'.repeat(20)}`)).toBe(true);
    expect(valid('a'.repeat(21))).toBe(false);
    expect(valid('\u200B'.repeat(1_000) + 'a')).toBe(false);
  });
});

describe('les trois portes d’entrée', () => {
  let db: Db;
  let http: HttpServer;
  let url: string;

  beforeEach(async () => {
    db = openDatabase(':memory:');
    http = createServer(createApp(db));
    await new Promise<void>((resolve) => http.listen(0, resolve));
    url = `http://localhost:${(http.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => http.close(() => resolve()));
    db.close();
  });

  const send = (method: string, path: string, body: unknown, token = '') =>
    fetch(`${url}${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });

  it('création de compte et modification passent par le même nettoyage', async () => {
    const created = await send('POST', '/api/guest', { pseudo: 'Ni\u200Bco\u202E', avatar: '👩🏽‍🚀' });
    const { token, user } = (await created.json()) as { token: string; user: { pseudo: string; avatar: string } };
    expect(user).toMatchObject({ pseudo: 'Nico', avatar: '👩🏽‍🚀' });

    const patched = await send('PATCH', '/api/me', { pseudo: 'L\u200Dé\u0007a', avatar: '⚡' }, token);
    expect(((await patched.json()) as { user: { pseudo: string } }).user.pseudo).toBe('Léa');

    expect((await send('POST', '/api/guest', { pseudo: '\u200B', avatar: '⚡' })).status).toBe(400);
  });

  it('la modification depuis une table aussi', async () => {
    const io: GameServer = new Server(http);
    const rooms = new RoomManager(io, db);
    registerHandlers({ io, rooms, users: new UsersRepo(db) });
    const created = await send('POST', '/api/guest', { pseudo: 'Nico', avatar: '⚡' });
    const { token, user } = (await created.json()) as { token: string; user: { id: string } };
    const socket = connect(url, { auth: { token }, transports: ['websocket'] });
    try {
      const update = (pseudo: string) => socket.emitWithAck('profile:update', { pseudo, avatar: '⚡' });
      expect(await update('L\u200Bé\u202Ea')).toMatchObject({ ok: true });
      expect(new UsersRepo(db).get(user.id)?.pseudo).toBe('Léa');
      expect(await update('\u200B')).toMatchObject({ ok: false });
    } finally {
      socket.disconnect();
      rooms.stop();
    }
  });
});
