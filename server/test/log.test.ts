import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newUserId } from '../src/auth/tokens';
import { config } from '../src/config';
import { openDatabase, type Db } from '../src/db/db';
import { describeError, log } from '../src/log';
import { createMailer } from '../src/mail/mailer';
import { RoomManager } from '../src/rooms/RoomManager';
import { killServers, startServer } from './serverProcess';

/**
 * Le journal se copie-colle dans un ticket : rien n'y désigne un joueur.
 *
 * Une seule porte y mène, `log()`. Une ligne écrite à côté échapperait au
 * nettoyage, et à qui cherche `"level":"error"`.
 */
const SOURCES = join(import.meta.dirname, '../src');

let printed: string[];
let db: Db;
beforeEach(() => {
  printed = [];
  for (const level of ['info', 'warn', 'error', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.map(String).join(' ')));
  }
  db = openDatabase(':memory:');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  db.close();
  killServers();
});

const io = { to: () => ({ emit: () => {} }), sockets: { sockets: new Map() } } as unknown as Server;

it('le serveur n’écrit au journal que par log()', () => {
  const beside = readdirSync(SOURCES, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && file !== 'log.ts')
    .flatMap((file) =>
      readFileSync(join(SOURCES, file), 'utf8')
        .split('\n')
        .flatMap((line, i) => (/\bconsole\s*[.[]/.test(line) ? [`${file}:${i + 1} ${line.trim()}`] : [])),
    );
  expect(beside).toEqual([]);
});

describe('log', () => {
  it('masque un identifiant de joueur, où qu’il se soit glissé', () => {
    const id = newUserId();
    log('error', 'essai', { reason: `round.hands.${id} : attendu\n${id}`, stack: [`at ${id}`], count: 2 });
    expect(printed.join()).not.toContain(id.slice(2));
    expect(JSON.parse(printed[0])).toMatchObject({ event: 'essai', reason: 'round.hands.u_… : attendu\nu_…', count: 2 });
  });

  it('ne recopie pas le texte qu’un JSON illisible contenait', () => {
    for (const text of ['{"pseudo":Camille}', '[{"pseudo":"Camille","avatar":"x"},{"pseudo":Camille,"avatar":"x"}]']) {
      try {
        JSON.parse(text);
      } catch (error) {
        const { message } = describeError(error);
        expect(message).toContain('SyntaxError');
        expect(message).not.toMatch(/amille|pseudo/);
      }
    }
    expect.assertions(4);
  });
});

describe('une table en panne', () => {
  /** Une table en direct où c'est au serveur de jouer, à la place d'un vrai joueur. */
  function stuck() {
    vi.useFakeTimers({ now: 1_000_000 });
    const [alice, bob] = [newUserId(), newUserId()];
    const rooms = new RoomManager(io, db, { botDelayMs: 10, turnTimeoutMs: 1_000 });
    const room = rooms.create({ id: alice, pseudo: 'Camille', avatar: '⚡' });
    room.apply({ type: 'ADD_PLAYER', player: { id: bob, pseudo: 'Dominique', avatar: '⚡' } });
    room.attach(alice, { emit: () => {}, join: () => {}, leave: () => {}, data: {} } as never);
    room.apply({ type: 'START_GAME', playerId: alice });
    for (const player of room.state.players) player.away = true;
    vi.spyOn(room, 'apply').mockReturnValue({ ok: false, error: 'BAD_PHASE' });
    return { rooms, room, ids: [alice, bob] };
  }

  const anonymous = (ids: string[]) => {
    const journal = printed.join('\n');
    for (const secret of [...ids.map((id) => id.slice(2)), 'Camille', 'Dominique']) expect(journal).not.toContain(secret);
    return printed.map((line) => JSON.parse(line) as Record<string, unknown>);
  };

  it('un coup automatique qui ne passe pas : la table et l’étape, personne d’autre', () => {
    const { rooms, room, ids } = stuck();
    (room as unknown as { scheduleAutoplay: () => void }).scheduleAutoplay();
    vi.advanceTimersByTime(60_000);
    expect(anonymous(ids)).toContainEqual(
      expect.objectContaining({ event: 'autoplay.stuck', table: room.code, phase: 'dealing', attempts: 1 }),
    );
    rooms.stop();
  });

  it('une table figée, de même', () => {
    const { rooms, room, ids } = stuck();
    room.checkStalled(room.updatedAt + 10 * 60_000);
    expect(anonymous(ids)).toContainEqual(expect.objectContaining({ event: 'table.stalled', table: room.code, phase: 'dealing' }));
    rooms.stop();
  });

  it('une partie illisible : ce qui cloche, pas à qui est la main', () => {
    const { rooms, room, ids } = stuck();
    const state = { ...room.state, round: { ...room.state.round, hands: { [ids[0]]: 'abîmée' }, stock: [], discardPile: [], log: [] } };
    rooms.stop();
    db.prepare('DELETE FROM live_rooms').run();
    const put = db.prepare('INSERT INTO live_rooms (code, state, updated_at) VALUES (?, ?, 1)');
    put.run('MAIN', JSON.stringify({ ...state, phase: 'playing' }));
    put.run('TEXT', '{"code":"TEXT","players":[{"pseudo":Camille}]}');
    printed = [];
    new RoomManager(io, db).stop();
    const lines = anonymous(ids);
    expect(lines).toContainEqual(expect.objectContaining({ event: 'room.unreadable', table: 'MAIN', message: expect.stringContaining('round.') }));
    expect(lines).toContainEqual(expect.objectContaining({ event: 'room.unreadable', table: 'TEXT' }));
  });
});

it('en production, aucun réglage n’écrit les liens de connexion au journal', () => {
  const mailer = createMailer({ ...config, isProduction: true, mailProvider: 'console' });
  expect(mailer.enabled).toBe(false);
});

it('une requête illisible laisse une ligne, sans rien de ce qu’elle contenait', async () => {
  // Sous NODE_ENV=test, Express n'écrit rien et le test ne prouverait rien.
  const server = await startServer({ DB_PATH: ':memory:', NODE_ENV: 'production' });
  const res = await fetch(`${server.url}/api/guest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"pseudo":Camille}',
  });
  expect(res.status).toBe(400);
  await vi.waitFor(() => expect(server.output()).toContain('http.refused'));
  expect(server.output()).not.toContain('Camille');
  for (const line of server.output().trim().split('\n')) expect(() => JSON.parse(line), line).not.toThrow();
}, 60_000);
