import type { Server } from 'socket.io';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '../src/db/db';
import type { Room } from '../src/rooms/Room';
import { RoomManager } from '../src/rooms/RoomManager';

/**
 * L'écriture des tables, étalée.
 *
 * SQLite écrit sur le fil qui sert tout le monde. Mille tables d'un trait le
 * tenaient quarante millisecondes ; réparties, personne ne les voit passer. Ce
 * qu'on perdrait à une coupure brutale ne bouge pas : deux secondes de jeu.
 */
const io = { to: () => ({ emit: () => {} }) } as unknown as Server;
const LOSS_MS = 2_000;

let db: Db;
let manager: RoomManager;
/** Chaque écriture tentée, à l'instant où elle a tenu le fil. */
let writes: { code: string; at: number }[];
let refused: (code: string) => boolean;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  db = openDatabase(':memory:');
  writes = [];
  refused = () => false;
  db.function('passage', (code: unknown) => {
    writes.push({ code: String(code), at: performance.now() });
    return refused(String(code)) ? 1 : 0;
  });
  db.exec(`CREATE TRIGGER passage BEFORE INSERT ON live_rooms WHEN passage(NEW.code)
           BEGIN SELECT RAISE(ABORT, 'disque plein'); END`);
  manager = new RoomManager(io, db, { botDelayMs: 1e8, turnTimeoutMs: 1e8 });
});
afterEach(() => {
  manager.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

const tables = (count: number) =>
  Array.from({ length: count }, (_, i) => manager.create({ id: `u_${i}`, pseudo: `J${i}`, avatar: '⚡' }));
let named = 0;
const change = (room: Room) => {
  const playerId = room.state.hostId;
  expect(room.apply({ type: 'UPDATE_PROFILE', playerId, pseudo: `N${named++}`, avatar: '⚡' }).ok).toBe(true);
};
const onDisk = (room: Room) =>
  JSON.parse(db.prepare('SELECT state FROM live_rooms WHERE code = ?').pluck().get(room.code) as string).players[0].pseudo;
/** Le plus d'écritures faites sans rendre la main. */
const longestHold = () => {
  const at = new Map<number, number>();
  for (const write of writes) at.set(write.at, (at.get(write.at) ?? 0) + 1);
  return Math.max(...at.values());
};

it('mille tables qui changent au même instant ne s’écrivent pas d’un trait', () => {
  const rooms = tables(1_000);
  vi.advanceTimersByTime(LOSS_MS);
  expect(new Set(writes.map((w) => w.code)).size).toBe(rooms.length);
  expect(writes).toHaveLength(rooms.length);
  expect(longestHold()).toBeLessThanOrEqual(50);
});

it('ni celles qu’on relit au démarrage', () => {
  tables(1_000);
  manager.stop();
  writes = [];
  manager = new RoomManager(io, db, { botDelayMs: 1e8, turnTimeoutMs: 1e8 });
  vi.advanceTimersByTime(LOSS_MS);
  expect(writes).toHaveLength(1_000);
  expect(longestHold()).toBeLessThanOrEqual(50);
});

it('en régime de croisière, aucun coup n’attend plus de deux secondes, et l’on regroupe toujours', () => {
  const rooms = tables(300);
  vi.advanceTimersByTime(LOSS_MS);
  writes = [];

  // Un tirage reproductible : chaque table change toutes les demi-secondes à peu près.
  let seed = 7;
  const draw = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const changes: { code: string; at: number }[] = [];
  const RUN_MS = 20_000;
  for (let t = 0; t < RUN_MS; t += 10) {
    for (const room of rooms) {
      if (draw() > 0.02) continue;
      change(room);
      changes.push({ code: room.code, at: performance.now() });
    }
    vi.advanceTimersByTime(10);
  }
  vi.advanceTimersByTime(LOSS_MS);

  const written = new Map<string, number[]>();
  for (const { code, at } of writes) written.set(code, [...(written.get(code) ?? []), at]);
  const waits = changes.map(({ code, at }) => written.get(code)!.find((w) => w >= at)! - at);
  expect(Math.max(...waits)).toBeLessThanOrEqual(LOSS_MS);
  for (const room of rooms) expect(onDisk(room)).toBe(room.state.players[0].pseudo);
  // Dix mille coups et plus, mais au plus une écriture par table et par fenêtre.
  expect(changes.length).toBeGreaterThan(10_000);
  expect(writes.length).toBeLessThan((rooms.length * RUN_MS) / (LOSS_MS * 0.8));
  // Trois cents tables sur deux secondes : sept ou huit par pas, si c'est bien étalé.
  expect(longestHold()).toBeLessThanOrEqual(25);
});

it('une table seule attend son échéance : dix coups d’affilée font une écriture', () => {
  const [room] = tables(1);
  vi.advanceTimersByTime(LOSS_MS);
  writes = [];
  for (let i = 0; i < 10; i++) {
    change(room);
    vi.advanceTimersByTime(100);
  }
  vi.advanceTimersByTime(LOSS_MS);
  expect(writes).toHaveLength(1);
  expect(onDisk(room)).toBe(room.state.players[0].pseudo);
});

it('l’arrêt n’attend pas l’étalement : tout est sur le disque', () => {
  const rooms = tables(500);
  vi.advanceTimersByTime(LOSS_MS);
  for (const room of rooms) change(room);
  vi.advanceTimersByTime(300);
  const expected = new Map(rooms.map((room) => [room, room.state.players[0].pseudo]));
  manager.stop();
  for (const [room, pseudo] of expected) expect(onDisk(room)).toBe(pseudo);
});

it('un disque plein n’est pas sollicité plus souvent qu’avant, et rien n’est oublié', () => {
  const rooms = tables(200);
  refused = () => true;
  vi.advanceTimersByTime(5 * LOSS_MS);
  for (const room of rooms) {
    expect(writes.filter((w) => w.code === room.code).length).toBeLessThanOrEqual(6);
  }
  expect(longestHold()).toBeLessThanOrEqual(20);
  refused = () => false;
  vi.advanceTimersByTime(LOSS_MS);
  for (const room of rooms) expect(onDisk(room)).toBe(room.state.players[0].pseudo);
});

it('une horloge remise à l’heure ne retarde pas l’écriture', () => {
  const [room] = tables(1);
  vi.advanceTimersByTime(LOSS_MS);
  change(room);
  vi.setSystemTime(Date.now() - 60 * 60_000);
  vi.advanceTimersByTime(LOSS_MS);
  expect(onDisk(room)).toBe(room.state.players[0].pseudo);
});
