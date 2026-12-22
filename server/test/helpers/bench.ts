import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { applyAction, type Ack, type GameState, type GameView, type Player, type TransientEvent } from '@zapzap/shared';
import { createApp } from '../../src/app';
import { signToken } from '../../src/auth/tokens';
import { openDatabase, type Db } from '../../src/db/db';
import { UsersRepo } from '../../src/db/users.repo';
import { RoomManager } from '../../src/rooms/RoomManager';
import type { Room, RoomOptions } from '../../src/rooms/Room';
import type { GameServer } from '../../src/sockets/contract';
import { registerHandlers } from '../../src/sockets/handlers';

/**
 * Un vrai serveur et de vraies WebSockets, pour les tests de fiabilité.
 *
 * Les délais sont courts mais **distincts** : ces tests portent tous sur « qui
 * fait avancer la table, et quand », et deux délais égaux y confondraient le
 * robot avec le minuteur de tour. Celui-ci est donc hors de portée par défaut ;
 * un test qui le vise le raccourcit lui-même.
 */
export const FAST: RoomOptions = {
  botDelayMs: 5,
  turnTimeoutMs: 60_000,
  disconnectGraceMs: 60,
  scoringAutoAdvanceMs: 60,
};

export interface BenchPlayer {
  id: string;
  socket: ClientSocket;
  events: TransientEvent[];
  view: () => GameView;
  emit: <T>(event: string, payload?: unknown) => Promise<Ack<T>>;
  nextView: (predicate: (v: GameView) => boolean, timeoutMs?: number) => Promise<GameView>;
  leave: () => void;
}

export interface Bench {
  db: Db;
  readonly rooms: RoomManager;
  /** Les joueurs que la table a demandé de prévenir, dans l'ordre. */
  awaited: string[];
  room: (code: string) => Room;
  player: (pseudo: string) => Promise<BenchPlayer>;
  /** Arrête les tables et les relit depuis la base, comme un déploiement. */
  restart: (options?: RoomOptions) => void;
  stop: () => Promise<void>;
}

export async function startBench(options: RoomOptions = FAST): Promise<Bench> {
  const db = openDatabase(':memory:');
  const users = new UsersRepo(db);
  const awaited: string[] = [];
  const clients: ClientSocket[] = [];
  let rooms: RoomManager;

  const http = createServer(createApp(db, () => rooms));
  const io: GameServer = new Server(http, { cors: { origin: false } });
  const open = (opts: RoomOptions) =>
    new RoomManager(io, db, opts, undefined, (_room, playerId) => awaited.push(playerId));
  rooms = open(options);
  // Les gestionnaires gardent la main sur le gestionnaire *courant* : après
  // `restart`, un joueur qui revient doit trouver les tables relues.
  const current = new Proxy({} as RoomManager, {
    get: (_target, key) => {
      const value = rooms[key as keyof RoomManager] as unknown;
      return typeof value === 'function' ? value.bind(rooms) : value;
    },
  });
  registerHandlers({ io, rooms: current, users });
  await new Promise<void>((resolve) => http.listen(0, resolve));
  const url = `http://localhost:${(http.address() as AddressInfo).port}`;

  async function player(pseudo: string): Promise<BenchPlayer> {
    const id = `u_${pseudo}`;
    if (!users.get(id)) users.create(id, pseudo, '⚡');
    const socket = connect(url, { auth: { token: signToken(id) }, transports: ['websocket'], forceNew: true });
    clients.push(socket);

    let latest: GameView | null = null;
    const events: TransientEvent[] = [];
    const watchers = new Set<(v: GameView) => void>();
    socket.on('game:view', (view: GameView) => {
      latest = view;
      for (const watch of [...watchers]) watch(view);
    });
    socket.on('game:event', (event: TransientEvent) => events.push(event));
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });

    return {
      id,
      socket,
      events,
      view: () => {
        if (!latest) throw new Error(`${pseudo} n'a reçu aucune vue`);
        return latest;
      },
      emit: <T,>(event: string, payload?: unknown) =>
        new Promise<Ack<T>>((resolve) => {
          if (payload === undefined) socket.emit(event, resolve);
          else socket.emit(event, payload, resolve);
        }),
      nextView: (predicate, timeoutMs = 2_000) =>
        new Promise<GameView>((resolve, reject) => {
          if (latest && predicate(latest)) return resolve(latest);
          const timer = setTimeout(() => {
            watchers.delete(watch);
            reject(new Error(`${pseudo} : vue attendue jamais reçue ; dernière : ${latest && describeState(latest)}`));
          }, timeoutMs);
          const watch = (view: GameView) => {
            if (!predicate(view)) return;
            clearTimeout(timer);
            watchers.delete(watch);
            resolve(view);
          };
          watchers.add(watch);
        }),
      leave: () => socket.disconnect(),
    };
  }

  return {
    db,
    get rooms() {
      return rooms;
    },
    awaited,
    room: (code) => {
      const room = rooms.get(code);
      if (!room) throw new Error(`table ${code} introuvable`);
      return room;
    },
    player,
    restart: (opts = options) => {
      rooms.stop();
      rooms = open(opts);
    },
    stop: async () => {
      for (const client of clients.splice(0)) client.disconnect();
      rooms.stop();
      void io.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      db.close();
    },
  };
}

export function ok<T>(ack: Ack<T>): T {
  if (!ack.ok) throw new Error(`Refusé : ${ack.error.code} — ${ack.error.message}`);
  return ack as T;
}

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Attend qu'une condition côté serveur devienne vraie ; rend `false` si le temps passe. */
export async function until(predicate: () => boolean, timeoutMs = 2_000): Promise<boolean> {
  const limit = Date.now() + timeoutMs;
  while (Date.now() < limit) {
    if (predicate()) return true;
    await wait(5);
  }
  return predicate();
}

type Playable = Pick<GameState, 'phase' | 'players' | 'roundIndex'> & {
  round: { dealerSeat: number; currentSeat: number; turnStep: string; turnsPlayed: number } | null;
};

/** Le joueur attendu — donneur ou joueur courant. */
export function pending(state: Playable): Player | undefined {
  if (!state.round || (state.phase !== 'dealing' && state.phase !== 'playing')) return undefined;
  const seat = state.phase === 'dealing' ? state.round.dealerSeat : state.round.currentSeat;
  return state.players.find((p) => p.seat === seat);
}

/** Où en est la table : deux valeurs égales veulent dire que rien n'a avancé. */
export function describeState(state: Playable): string {
  const r = state.round;
  return `${state.phase} manche=${state.roundIndex} tours=${r?.turnsPlayed ?? '-'} pas=${r?.turnStep ?? '-'} attendu=${pending(state)?.id ?? '-'}`;
}

/**
 * Place le tour (ou la donne) sur le siège voulu, avant que les minuteurs n'aient
 * tourné. Au départ d'une partie avec des robots, voir plutôt `startWith`.
 */
export function giveTurnTo(room: Room, playerId: string): void {
  const seat = room.state.players.find((p) => p.id === playerId)!.seat;
  if (room.state.phase === 'dealing') room.state.round!.dealerSeat = seat;
  room.state.round!.currentSeat = seat;
}

/**
 * Lance la partie, avec le donneur voulu.
 *
 * D'un seul tenant, sans passer par le réseau. Le donneur est tiré au sort : si c'est
 * un robot, il a parfois déjà distribué quand la réponse à `game:start` revient, et
 * il n'y a plus de donne à placer.
 */
export function startWith(room: Room, dealerId: string): void {
  const start = { type: 'START_GAME', playerId: room.state.hostId } as const;
  const { seed } = room.state;
  // Le tirage suit la graine : on en cherche une qui tombe sur lui, plutôt que de
  // déplacer la donne sous des minuteurs déjà armés pour un autre.
  for (let i = 0; i < 1_000; i++) {
    room.state.seed = `${seed}:${i}`;
    const drawn = applyAction(room.state, start);
    if (drawn.ok && pending(drawn.state)?.id === dealerId) return ok2(room.apply(start));
  }
  throw new Error(`${dealerId} ne peut pas donner`);
}

/** Amène la table au décompte : le joueur attendu annonce avec un as en main. */
export function bringToScoring(room: Room, nextDealerId?: string): void {
  if (room.state.phase === 'dealing') {
    ok2(room.apply({ type: 'DEAL', playerId: pending(room.state)!.id, handSize: 3 }));
  }
  const caller = pending(room.state)!;
  room.state.round!.turnStep = 'discard';
  room.state.round!.hands[caller.id] = [{ suit: 'S', rank: 1 }];
  if (nextDealerId) {
    // La donne tourne : le donneur suivant est le voisin du donneur actuel.
    const players = room.state.players;
    const seat = players.find((p) => p.id === nextDealerId)!.seat;
    room.state.round!.dealerSeat = (seat - 1 + players.length) % players.length;
  }
  ok2(room.apply({ type: 'CALL_ZAP', playerId: caller.id }));
}

function ok2(result: { ok: boolean; error?: string }): void {
  if (!result.ok) throw new Error(`Moteur : ${result.error}`);
}
