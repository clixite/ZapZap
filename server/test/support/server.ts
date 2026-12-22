import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { PROTOCOL_VERSION, type Ack, type GameState, type GameView } from '@zapzap/shared';
import { createApp } from '../../src/app';
import { signToken } from '../../src/auth/tokens';
import { openDatabase, type Db } from '../../src/db/db';
import { UsersRepo } from '../../src/db/users.repo';
import type { Room, RoomOptions } from '../../src/rooms/Room';
import { RoomManager } from '../../src/rooms/RoomManager';
import type { GameServer } from '../../src/sockets/contract';
import { registerHandlers } from '../../src/sockets/handlers';

/**
 * Un vrai serveur, sur un vrai port, et des joueurs qui lui parlent comme le
 * fait l'application : par WebSocket et par HTTP, jamais en appelant le code.
 */

export interface TestServer {
  url: string;
  db: Db;
  users: UsersRepo;
  rooms: RoomManager;
  io: GameServer;
  stop: () => Promise<void>;
}

export async function startServer(options: RoomOptions = {}, onGameOver?: (room: Room) => void): Promise<TestServer> {
  const db = openDatabase(':memory:');
  const users = new UsersRepo(db);
  const http = createServer(createApp(db, () => rooms));
  const io: GameServer = new Server(http, { cors: { origin: false } });
  const rooms: RoomManager = new RoomManager(io, db, { botDelayMs: 1, ...options }, onGameOver);
  registerHandlers({ io, rooms, users });
  await new Promise<void>((resolve) => http.listen(0, resolve));

  return {
    url: `http://localhost:${(http.address() as AddressInfo).port}`,
    db,
    users,
    rooms,
    io,
    stop: async () => {
      rooms.stop();
      await io.close();
      db.close();
    },
  };
}

/** Un message arrivé chez un joueur, quel que soit son nom. */
export interface Packet {
  event: string;
  payload: unknown;
}

export interface TestPlayer {
  id: string;
  token: string;
  socket: ClientSocket;
  /** Tout ce que le serveur lui a dit, accusés de réception compris. */
  received: Packet[];
  /** Appelé à l'arrivée de chaque message, avant tout le reste. */
  onPacket: ((packet: Packet) => void) | null;
  view: () => GameView;
  emit: <T = object>(event: string, payload?: unknown) => Promise<Ack<T>>;
  /** La vue actuelle si elle convient, sinon la prochaine qui convienne. */
  nextView: (predicate: (view: GameView) => boolean) => Promise<GameView>;
}

/** `known` : le même compte, sur un second appareil. */
export async function join(server: TestServer, pseudo: string, { known = false } = {}): Promise<TestPlayer> {
  const id = `u_${pseudo}`;
  if (!known) server.users.create(id, pseudo, '⚡');
  const token = signToken(id);
  const socket = connect(server.url, { auth: { token, v: PROTOCOL_VERSION }, transports: ['websocket'] });

  let latest: GameView | null = null;
  const waiters = new Set<(view: GameView) => void>();

  const player: TestPlayer = {
    id,
    token,
    socket,
    received: [],
    onPacket: null,
    view: () => {
      if (!latest) throw new Error(`${pseudo} n'a reçu aucune vue`);
      return latest;
    },
    emit: <T,>(event: string, payload?: unknown) =>
      new Promise<Ack<T>>((resolve) => {
        const ack = (res: Ack<T>) => {
          receive({ event: `accusé de ${event}`, payload: res });
          resolve(res);
        };
        if (payload === undefined) socket.emit(event, ack);
        else socket.emit(event, payload, ack);
      }),
    nextView: (predicate) =>
      new Promise((resolve, reject) => {
        if (latest && predicate(latest)) return resolve(latest);
        const timer = setTimeout(() => {
          waiters.delete(attempt);
          const seen = latest ? `${latest.phase}, manche ${latest.roundIndex + 1}` : 'aucune';
          reject(new Error(`${pseudo} : vue attendue jamais reçue (dernière vue : ${seen})`));
        }, 4_000);
        const attempt = (view: GameView) => {
          if (!predicate(view)) return;
          clearTimeout(timer);
          waiters.delete(attempt);
          resolve(view);
        };
        waiters.add(attempt);
      }),
  };

  function receive(packet: Packet): void {
    player.received.push(packet);
    player.onPacket?.(packet);
  }

  // `onAny`, pour ne rien laisser passer : un événement ajouté demain est
  // observé comme les autres, sans que personne ait à penser à l'inscrire ici.
  socket.onAny((event: string, ...args: unknown[]) => {
    receive({ event, payload: args.length === 1 ? args[0] : args });
    if (event !== 'game:view') return;
    latest = args[0] as GameView;
    for (const attempt of [...waiters]) attempt(latest);
  });

  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return player;
}

/** L'accusé attendu favorable ; sinon l'échec dit pourquoi le serveur a refusé. */
export function expectOk<T>(ack: Ack<T>): T {
  if (!ack.ok) throw new Error(`Refusé : ${ack.error.code} — ${ack.error.message}`);
  return ack as T;
}

/** Le code du refus, ou `null` si le serveur a accepté. */
export function refusal(ack: Ack<object>): string | null {
  return ack.ok ? null : ack.error.code;
}

/** Des humains assis à la même table, la première en est l'hôte. */
export async function seat(server: TestServer, ...pseudos: string[]): Promise<{ players: TestPlayer[]; room: Room }> {
  const players: TestPlayer[] = [];
  for (const pseudo of pseudos) players.push(await join(server, pseudo));
  const { code } = expectOk(await players[0].emit<{ code: string }>('room:create'));
  for (const guest of players.slice(1)) expectOk(await guest.emit('room:join', { code }));
  return { players, room: server.rooms.get(code)! };
}

/** Qui la table attend : le donneur pendant la donne, sinon celui dont c'est le tour. */
export function awaitedId(state: Pick<GameState, 'phase' | 'players'> & { round: { dealerSeat: number; currentSeat: number } | null }): string {
  const seatNumber = state.phase === 'dealing' ? state.round!.dealerSeat : state.round!.currentSeat;
  return state.players.find((p) => p.seat === seatNumber)!.id;
}
