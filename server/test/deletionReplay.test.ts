import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'socket.io';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { newUserId } from '../src/auth/tokens';
import { openDatabase } from '../src/db/db';
import { KEEP_DAYS, listDeletion, replayDeletions } from '../src/db/deletions';
import { sweepStale } from '../src/db/housekeeping';
import { UsersRepo } from '../src/db/users.repo';
import { RoomManager } from '../src/rooms/RoomManager';
import { killServers, startServer, type ServerProcess } from './serverProcess';

/** Une sauvegarde remise en service ne ramène pas ceux qui ont demandé à partir depuis. */
const DAY = 86_400_000;
let dir: string;
let file: string;
let list: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zapzap-suppressions-'));
  file = join(dir, 'zapzap.db');
  list = join(dir, 'comptes-supprimes.txt');
});
afterEach(() => {
  vi.restoreAllMocks();
  killServers();
  rmSync(dir, { recursive: true, force: true });
});

const io = { to: () => ({ emit: () => {} }), sockets: { sockets: new Map() } } as unknown as Server;

interface Account {
  id: string;
  token: string;
}
async function enter(server: ServerProcess, pseudo: string): Promise<Account> {
  const res = await fetch(`${server.url}/api/guest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pseudo, avatar: '🦊' }),
  });
  const { token, user } = (await res.json()) as { token: string; user: { id: string } };
  return { id: user.id, token };
}
const me = (server: ServerProcess, { token }: Account, method = 'GET') =>
  fetch(`${server.url}/api/me`, { method, headers: { authorization: `Bearer ${token}` } });

/** Ce que fait deploy/restore.sh : la base est échangée, ses journaux partent, le reste du dossier ne bouge pas. */
function restore(copy: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
  copyFileSync(copy, file);
}

it('un compte supprimé après la sauvegarde l’est encore une fois celle-ci restaurée', async () => {
  let server = await startServer({ DB_PATH: file });
  const zoe = await enter(server, 'Zébulon');
  const bob = await enter(server, 'Bob');
  await server.stop('SIGTERM');

  // Une partie finie ensemble, et une en cours où c'est à Zébulon.
  const db = openDatabase(file);
  const users = new UsersRepo(db);
  const rooms = new RoomManager(io, db, { botDelayMs: 1e8, turnTimeoutMs: 1e8 });
  const room = rooms.create({ id: zoe.id, pseudo: 'Zébulon', avatar: '🦊' });
  room.apply({ type: 'ADD_PLAYER', player: { id: bob.id, pseudo: 'Bob', avatar: '🦊' } });
  room.apply({ type: 'SET_PACE', playerId: zoe.id, pace: 'async' });
  room.apply({ type: 'START_GAME', playerId: zoe.id });
  const line = (pseudo: string, score: number) => ({ pseudo, avatar: '🦊', score });
  for (const [i, { id }] of [zoe, bob].entries()) {
    const mine = { myScore: [12, 101][i]!, myRank: i + 1, won: i === 0 };
    const standings = [line('Zébulon', 12), line('Bob', 101)];
    users.addHistoryEntry(id, { code: 'ZZZZ', playedAt: 1, playersCount: 2, ...mine, standings }, 'partie-1', i);
  }
  rooms.stop();
  db.close();
  const copy = join(dir, 'copie.db');
  copyFileSync(file, copy);

  server = await startServer({ DB_PATH: file });
  expect((await me(server, zoe, 'DELETE')).status).toBe(200);
  await server.stop('SIGTERM');

  restore(copy);
  server = await startServer({ DB_PATH: file });
  expect((await me(server, zoe)).status).toBe(401);
  expect((await me(server, bob)).status).toBe(200);
  expect(server.output()).toContain('"event":"deletions.replayed","count":1');
  await server.stop('SIGTERM');

  // Ni compte, ni nom : pas même dans la partie en cours, qui se termine sans lui.
  const after = openDatabase(file);
  const everything = (after.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).pluck().all() as string[])
    .map((table) => JSON.stringify(after.prepare(`SELECT * FROM ${table}`).all()))
    .join('\n');
  expect(everything).not.toContain('Zébulon');
  expect(everything).not.toContain(zoe.id);
  expect(new UsersRepo(after).getHistory(bob.id).map((game) => [game.code, game.won])).toEqual(
    expect.arrayContaining([
      ['ZZZZ', false],
      [room.code, true],
    ]),
  );
  after.close();
}, 60_000);

it('la liste dit un jour et une empreinte, rien d’autre, et n’est lisible que du serveur', () => {
  const db = openDatabase(file);
  const users = new UsersRepo(db);
  const id = newUserId();
  users.create(id, 'Zébulon', '🦊');
  users.deleteAccount(id);
  expect(readFileSync(list, 'utf8')).toMatch(/^\n\d{4}-\d{2}-\d{2} [0-9a-f]{32}$/);
  expect(readFileSync(list, 'utf8')).not.toContain(id.slice(2, 10));
  expect(statSync(list).mode & 0o777).toBe(0o600);
  db.close();
});

it('chaque ligne part à son échéance, sans toucher aux autres', () => {
  const db = openDatabase(file);
  const now = Date.UTC(2026, 11, 22, 12);
  const [old, recent] = [newUserId(), newUserId()];
  listDeletion(db, old, now - (KEEP_DAYS + 1) * DAY);
  listDeletion(db, recent, now - (KEEP_DAYS - 1) * DAY);

  // Le serveur est resté longtemps arrêté : le rejeu passe avant le ménage.
  const users = new UsersRepo(db);
  for (const id of [old, recent]) users.create(id, 'Zébulon', '🦊');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const replayed: string[] = [];
  replayDeletions(db, (id) => replayed.push(id));
  expect(replayed.sort()).toEqual([old, recent].sort());

  sweepStale(db, now);
  replayed.length = 0;
  replayDeletions(db, (id) => replayed.push(id));
  expect(replayed).toEqual([recent]);
  expect(statSync(list).mode & 0o777).toBe(0o600);

  sweepStale(db, now + 2 * DAY);
  expect(existsSync(list)).toBe(false);
  db.close();
});

it('rejouer une suppression ne la date pas du jour : son échéance ne recule pas', () => {
  const db = openDatabase(file);
  const users = new UsersRepo(db);
  const id = newUserId();
  listDeletion(db, id, Date.UTC(2026, 0, 1));
  users.create(id, 'Zébulon', '🦊');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  replayDeletions(db, (gone) => users.erase(gone));
  expect(users.get(id)).toBeNull();
  expect(readFileSync(list, 'utf8').trim().split('\n')).toHaveLength(1);
  db.close();
});

it('une ligne coupée par une panne ne perd ni la suivante ni les autres', () => {
  const db = openDatabase(file);
  const [first, second] = [newUserId(), newUserId()];
  listDeletion(db, first, Date.now());
  writeFileSync(list, `${readFileSync(list, 'utf8')}\n2026-12-2`);
  listDeletion(db, second, Date.now());
  const users = new UsersRepo(db);
  for (const id of [first, second]) users.create(id, 'Zébulon', '🦊');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const replayed: string[] = [];
  replayDeletions(db, (id) => replayed.push(id));
  expect(replayed.sort()).toEqual([first, second].sort());
  db.close();
});

it('une liste qui ne s’écrit pas n’empêche pas de partir, et se voit au journal', () => {
  const db = openDatabase(file);
  const users = new UsersRepo(db);
  const id = newUserId();
  users.create(id, 'Zébulon', '🦊');
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  rmSync(dir, { recursive: true, force: true });
  users.deleteAccount(id);
  expect(users.get(id)).toBeNull();
  expect(String(errors.mock.calls)).toContain('deletions.not_listed');
  db.close();
});
