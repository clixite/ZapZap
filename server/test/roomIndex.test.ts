import type { Server, Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isBotId, mulberry32, type ActiveGame, type OpenTable } from '@zapzap/shared';
import { openDatabase, type Db } from '../src/db/db';
import { Room } from '../src/rooms/Room';
import type { RoomIndex } from '../src/rooms/RoomIndex';
import { OPEN_TABLES_SHOWN, RoomManager } from '../src/rooms/RoomManager';

/**
 * L'index des salons ne ment jamais.
 *
 * Il répond à trois questions — à quelles tables ce joueur est assis, laquelle
 * est la sienne, lesquelles sont ouvertes — que le parcours complet de tous les
 * salons donnait sans pouvoir se tromper. La seule preuve qui vaille est donc
 * la comparaison des deux, après chaque opération d'une longue suite tirée au
 * hasard : une seule place oubliée, et un joueur perd sa table.
 */

/*
 * Le hasard des parties vient du système et celui des codes de `Math.random` :
 * les deux passent ici par la graine du test, sans quoi un échec ne se
 * rejouerait pas.
 */
let rand = mulberry32(0);
vi.mock('node:crypto', async (original) => ({
  ...(await original<typeof import('node:crypto')>()),
  randomBytes: (size: number) => Buffer.from(Array.from({ length: size }, () => Math.floor(rand() * 256))),
}));

const io = { to: () => ({ emit: () => {} }) } as unknown as Server;
const OPTIONS = { botDelayMs: 5, turnTimeoutMs: 40, disconnectGraceMs: 30, scoringAutoAdvanceMs: 10 };

let db: Db;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  db = openDatabase(':memory:');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

/* ------------------------------------------------------------------ */
/* La référence : le parcours complet, tel qu'il était écrit avant      */
/* ------------------------------------------------------------------ */

const inside = (manager: RoomManager) => manager as unknown as { rooms: Map<string, Room>; index: RoomIndex };
const allRooms = (manager: RoomManager) => inside(manager).rooms;

function scanRoomOf(manager: RoomManager, userId: string): Room | undefined {
  const mine = [...allRooms(manager).values()].filter((room) => room.isMember(userId));
  return mine.find((room) => room.state.phase !== 'game-over') ?? mine[0];
}

function scanGames(manager: RoomManager, userId: string): string[] {
  const games: Pick<ActiveGame, 'code' | 'myTurn' | 'updatedAt'>[] = [];
  for (const room of allRooms(manager).values()) {
    const { state } = room;
    const me = state.players.find((p) => p.id === userId);
    if (state.phase === 'game-over' || !me || me.forfeited) continue;
    const seat =
      state.phase === 'dealing'
        ? state.round?.dealerSeat
        : state.phase === 'playing'
          ? state.round?.currentSeat
          : undefined;
    const myTurn = seat !== undefined && state.players.find((p) => p.seat === seat)?.id === userId;
    games.push({ code: state.code, myTurn, updatedAt: room.updatedAt });
  }
  return games
    .sort((a, b) => Number(b.myTurn) - Number(a.myTurn) || b.updatedAt - a.updatedAt)
    .map((g) => g.code);
}

function scanOpen(manager: RoomManager): string[] {
  const tables: Pick<OpenTable, 'code' | 'playersCount' | 'createdAt'>[] = [];
  for (const room of allRooms(manager).values()) {
    const { state } = room;
    if (state.visibility !== 'public' || state.phase !== 'lobby') continue;
    if (state.players.length >= state.maxPlayers || !state.players.some((p) => p.connected && !isBotId(p.id))) continue;
    tables.push({ code: state.code, playersCount: state.players.length, createdAt: state.createdAt });
  }
  return tables.sort((a, b) => b.playersCount - a.playersCount || a.createdAt - b.createdAt).map((t) => t.code);
}

/* ------------------------------------------------------------------ */
/* Le hasard                                                           */
/* ------------------------------------------------------------------ */

const USERS = Array.from({ length: 14 }, (_, i) => `u_${i}`);
const profile = (id: string) => ({ id, pseudo: id, avatar: '⚡' });

function playOut(seed: number, steps: number): Record<string, number> {
  rand = mulberry32(seed);
  vi.spyOn(Math, 'random').mockImplementation(() => rand());
  const int = (n: number) => Math.floor(rand() * n);
  const pick = <T,>(list: readonly T[]): T | undefined => list[int(list.length)];

  let manager = new RoomManager(io, db, OPTIONS);
  /** Les onglets ouverts : un joueur regarde une table à la fois. */
  const tabs = new Map<string, { socket: Socket; code: string }>();
  const look = (userId: string, room: Room) => {
    const previous = tabs.get(userId);
    if (previous) manager.get(previous.code)?.detach(userId, previous.socket);
    const socket = { emit: () => {}, join: () => {}, leave: () => {} } as unknown as Socket;
    tabs.set(userId, { socket, code: room.code });
    room.attach(userId, socket);
  };
  const anyRoom = () => pick([...allRooms(manager).values()]);
  const roomIn = (phase: string) => pick([...allRooms(manager).values()].filter((r) => r.state.phase === phase));
  const member = (room: Room) => pick(room.state.players.filter((p) => !isBotId(p.id)))?.id;

  const operations: Record<string, () => unknown> = {
    creer: () => {
      const user = pick(USERS)!;
      look(user, manager.create(profile(user)));
      return true;
    },
    partieRapide: () => {
      const user = pick(USERS)!;
      look(user, manager.quickMatch(profile(user)).room);
      return true;
    },
    rejoindre: () => {
      const room = roomIn('lobby');
      const user = pick(USERS)!;
      if (!room?.apply({ type: 'ADD_PLAYER', player: profile(user) }).ok) return false;
      if (int(2)) look(user, room);
      return true;
    },
    quitter: () => {
      const [user, tab] = pick([...tabs]) ?? [];
      const room = tab && manager.get(tab.code);
      if (!user || !room) return false;
      room.leave(user, tab.socket);
      tabs.delete(user);
      return true;
    },
    exclure: () => {
      const room = roomIn('lobby');
      const target = room && pick(room.state.players)?.id;
      return room && target ? room.removePlayer(target).ok : false;
    },
    abandonner: () => {
      const room = anyRoom();
      const user = room && member(room);
      return room && user ? room.forfeit(user).ok : false;
    },
    decrocher: () => {
      const [user, tab] = pick([...tabs]) ?? [];
      if (!user || !tab) return false;
      manager.get(tab.code)?.detach(user, tab.socket);
      tabs.delete(user);
      return true;
    },
    robot: () => roomIn('lobby')?.addBot().ok,
    reglages: () => {
      const room = roomIn('lobby');
      if (!room) return false;
      const playerId = room.state.hostId;
      if (int(3) === 0) room.apply({ type: 'SET_PACE', playerId, pace: pick(['live', 'async'] as const)! });
      return room.apply({ type: 'SET_VISIBILITY', playerId, visibility: pick(['public', 'private'] as const)! }).ok;
    },
    lancer: () => {
      const room = roomIn('lobby');
      return room?.apply({ type: 'START_GAME', playerId: room.state.hostId }).ok;
    },
    jouer: () => vi.advanceTimersByTime(int(100)),
    revanche: () => {
      const over = roomIn('game-over');
      const players = over?.state.players.filter((p) => !isBotId(p.id)) ?? [];
      if (players.length === 0) return false;
      const next = manager.create(profile(players[0].id));
      for (const p of players.slice(1)) next.apply({ type: 'ADD_PLAYER', player: profile(p.id) });
      return true;
    },
    fermer: () => {
      const room = anyRoom();
      if (room) manager.remove(room.code, 'fermée');
      return room;
    },
    balayer: () => {
      const before = allRooms(manager).size;
      manager.sweep(Date.now() + pick([0, 31 * 60_000, 8 * 24 * 3_600_000])!);
      return allRooms(manager).size < before;
    },
    redemarrer: () => {
      // Un salon sans personne n'a rien à reprendre : lui seul disparaît.
      const expected = [...allRooms(manager).values()]
        .filter(({ state }) => state.phase !== 'lobby' || state.players.some((p) => !isBotId(p.id)))
        .map((r) => r.code);
      manager.stop();
      expect([...allRooms(manager)]).toEqual([]);
      expect(manager.findRoomOf(USERS[0])).toBeUndefined();
      tabs.clear();
      manager = new RoomManager(io, db, OPTIONS);
      expect([...allRooms(manager).keys()].sort()).toEqual(expected.sort());
      return true;
    },
  };
  // Ouvrir et rejoindre reviennent plus souvent que fermer, sinon la salle se vide.
  const often = ['creer', 'partieRapide', 'rejoindre', 'rejoindre', 'rejoindre', 'lancer', 'robot', 'jouer', 'jouer'];
  const rare = ['balayer', 'redemarrer', 'fermer'];
  const deck = [...often, ...often, ...Object.keys(operations).filter((o) => !rare.includes(o))];

  const done: Record<string, number> = {};
  for (let step = 0; step < steps; step++) {
    const name = int(40) === 0 ? pick(rare)! : pick(deck)!;
    if (operations[name]()) done[name] = (done[name] ?? 0) + 1;

    const answered = {
      players: USERS.map((user) => [manager.findRoomOf(user)?.code, ...manager.gamesOf(user).map((g) => g.code)]),
      open: manager.openTables().map((t) => t.code),
      size: inside(manager).index.size(),
    };
    const truth = {
      players: USERS.map((user) => [scanRoomOf(manager, user)?.code, ...scanGames(manager, user)]),
      open: scanOpen(manager).slice(0, OPEN_TABLES_SHOWN),
      // Et rien ne reste derrière : ni place d'un joueur parti, ni salon fermé.
      size: {
        rooms: allRooms(manager).size,
        seats: [...allRooms(manager).values()].reduce(
          // Assis, pas forcément présent : un siège gardé reste le sien.
          (sum, room) => sum + room.state.players.filter((p) => !isBotId(p.id)).length,
          0,
        ),
      },
    };
    expect(answered, `graine ${seed}, pas ${step} (${name})`).toEqual(truth);

    done.salons = Math.max(done.salons ?? 0, allRooms(manager).size);
    done.finies = Math.max(
      done.finies ?? 0,
      [...allRooms(manager).values()].filter((r) => r.state.phase === 'game-over').length,
    );
  }
  manager.stop();
  return done;
}

describe('l’index des salons', () => {
  for (const seed of [1, 2, 3]) {
    // Trente secondes : une seconde suffit seul, pas sur une machine partagée.
    it(`répond comme un parcours complet, après 1 000 opérations au hasard (graine ${seed})`, { timeout: 30_000 }, () => {
      const done = playOut(seed, 1_000);
      // Une suite qui n'aurait pas tout essayé ne prouverait rien.
      for (const name of ['creer', 'partieRapide', 'rejoindre', 'quitter', 'exclure', 'abandonner', 'decrocher']) {
        expect(done[name], name).toBeGreaterThan(5);
      }
      for (const name of ['reglages', 'lancer', 'jouer', 'revanche', 'fermer', 'balayer', 'redemarrer', 'finies']) {
        expect(done[name], name).toBeGreaterThan(0);
      }
      expect(done.salons).toBeGreaterThan(10);
    });
  }

  it('ne regarde que les tables du joueur, pas les autres', () => {
    const manager = new RoomManager(io, null, OPTIONS);
    for (let i = 0; i < 300; i++) manager.create(profile(`autre_${i}`));
    const mine = manager.create(profile('u_moi'));
    const looked = vi.spyOn(Room.prototype, 'isMember');

    expect(manager.findRoomOf('u_moi')).toBe(mine);
    expect(manager.gamesOf('u_moi')).toHaveLength(1);
    expect(looked.mock.calls.length).toBeLessThan(5);
    manager.stop();
  });

  it('rend la plus ancienne des tables, pas la première où l’on s’est assis', () => {
    const manager = new RoomManager(io, null, OPTIONS);
    const older = manager.create(profile('u_a'));
    manager.create(profile('u_b'));
    older.apply({ type: 'ADD_PLAYER', player: profile('u_b') });
    expect(manager.findRoomOf('u_b')).toBe(older);
    manager.stop();
  });

  it('une table balayée ne revient pas d’entre les écritures en attente', () => {
    const manager = new RoomManager(io, db, OPTIONS);
    const room = manager.create(profile('u_a'));
    // Un changement vient d'avoir lieu : l'écriture groupée attend son tour.
    room.apply({ type: 'SET_AWAY', playerId: 'u_a', away: true });
    manager.sweep(Date.now() + 31 * 60_000);
    vi.advanceTimersByTime(5_000);
    expect(db.prepare('SELECT COUNT(*) FROM live_rooms').pluck().get()).toBe(0);
    manager.stop();
  });
});
