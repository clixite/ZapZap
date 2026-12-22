import type { Server, Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activePlayers, isBotId, mulberry32, type GameState, type Player } from '@zapzap/shared';
import { Room } from '../src/rooms/Room';
import { bringToScoring, describeState, FAST, ok, pending, startBench, wait, type Bench } from './helpers/bench';

/**
 * Un minuteur appartient au tour qui l'a armé.
 *
 * Celui des robots n'avait qu'un emplacement, et s'il était pris, la demande
 * suivante était ignorée : un minuteur armé pour un tour révolu avalait le tour
 * d'après, et la table se figeait.
 */
describe('retour de l’hôte pendant l’enchaînement automatique', () => {
  let bench: Bench;
  beforeEach(async () => {
    bench = await startBench({ ...FAST, scoringAutoAdvanceMs: 500 });
  });
  afterEach(() => bench.stop());

  it.each([
    ['un robot', false],
    ['un humain en pause', true],
  ])('la donne suivante a lieu quand le donneur est %s', async (_name, pausedHuman) => {
    const alice = await bench.player('alice');
    const bob = await bench.player('bob');
    const { code } = ok(await alice.emit<{ code: string }>('room:create'));
    ok(await bob.emit('room:join', { code }));
    ok(await alice.emit('room:addBot'));
    ok(await alice.emit('game:start'));
    const room = bench.room(code);
    bringToScoring(room, pausedHuman ? bob.id : 'bot:0');
    if (pausedHuman) ok(await bob.emit('game:away', { away: true }));
    await wait(30); // rien ne traîne de la manche précédente

    ok(await alice.emit('game:away', { away: true }));
    ok(await alice.emit('game:away', { away: false }));
    ok(await alice.emit('game:nextRound'));
    const view = await alice.nextView((v) => v.roundIndex === 1 && v.phase === 'playing', 1_500);
    expect(view.round!.dealerSeat).toBe(room.state.players.find((p) => p.id === (pausedHuman ? bob.id : 'bot:0'))!.seat);
  });
});

/* ------------------------------------------------------------------ */
/* Propriété                                                           */
/* ------------------------------------------------------------------ */

// Plus lent qu’en production : ce qui compte est l’ordre des échéances, pas le
// nombre de coups que les robots enchaînent pendant une absence.
const BOT_MS = 3_000;
const SCORING_MS = 6_000;
const TURN_MS = 45_000;
const GRACE_MS = 60_000;

const fakeIo = { to: () => ({ emit: () => true }) } as unknown as Server;
const fakeSocket = () =>
  ({ emit: () => true, join: async () => {}, leave: async () => {} }) as unknown as Socket;

/**
 * Qui la table attend-elle ? Écrit à partir des règles, pas de `Room` : c'est
 * l'arbitre du test, il ne doit pas partager les raisonnements qu'il juge.
 */
function awaits(state: GameState, gone: (p: Player) => boolean): 'personne' | 'un humain' | 'le serveur' {
  if (state.phase === 'lobby' || state.phase === 'game-over') return 'personne';
  const human = (p: Player) => !isBotId(p.id);
  const holdsSeat = (p: Player) => human(p) && !p.eliminated && !p.away;
  const watched = state.players.some((p) => human(p) && !p.forfeited && p.connected);

  if (state.pace === 'async') {
    if (!watched && !state.players.some(holdsSeat)) return 'personne';
    if (state.phase === 'round-scoring') return state.players.some(holdsSeat) ? 'un humain' : 'le serveur';
    return holdsSeat(pending(state)!) ? 'un humain' : 'le serveur';
  }
  if (!watched) return 'personne';
  if (state.phase === 'round-scoring') {
    const host = state.players.find((p) => p.id === state.hostId)!;
    return holdsSeat(host) && host.connected ? 'un humain' : 'le serveur';
  }
  // En direct, une coupure qui dure confie le siège à un robot.
  return holdsSeat(pending(state)!) && !gone(pending(state)!) ? 'un humain' : 'le serveur';
}

/** Une table pilotée au hasard : chaque geste est de ceux qu'un joueur peut faire. */
class Drive {
  readonly room: Room;
  readonly history: string[] = [];
  private sockets = new Map<string, Socket>();
  private cutAt = new Map<string, number>();
  private rand: () => number;

  constructor(seed: number) {
    this.rand = mulberry32(seed);
    const host = { id: 'u_0', pseudo: '0', avatar: '⚡' };
    this.room = new Room(fakeIo, 'TEST', host, {}, {
      botDelayMs: BOT_MS,
      scoringAutoAdvanceMs: SCORING_MS,
      turnTimeoutMs: TURN_MS,
      disconnectGraceMs: GRACE_MS,
    });
    const humans = 1 + this.int(3);
    for (let i = 1; i < humans; i++) {
      this.room.apply({ type: 'ADD_PLAYER', player: { id: `u_${i}`, pseudo: `${i}`, avatar: '⚡' } });
    }
    const bots = Math.max(humans === 1 ? 1 : 0, this.int(3));
    for (let i = 0; i < bots; i++) this.room.addBot();
    for (let i = 0; i < humans; i++) this.connect(`u_${i}`);
    const pace = this.rand() < 0.5 ? 'live' : 'async';
    this.room.apply({ type: 'SET_PACE', playerId: 'u_0', pace });
    this.room.state.seed = `graine-${seed}`;
    this.room.apply({ type: 'START_GAME', playerId: 'u_0' });
    this.history.push(`${pace} ${humans} humains ${bots} robots`);
  }

  private int(n: number): number {
    return Math.floor(this.rand() * n);
  }

  awaits(): ReturnType<typeof awaits> {
    return awaits(this.room.state, (p) => Date.now() - (this.cutAt.get(p.id) ?? Infinity) >= GRACE_MS);
  }

  /** Tout le monde ferme l'application. */
  everyoneLeaves(): void {
    for (const id of [...this.sockets.keys()]) this.cut(id);
  }

  private cut(id: string): void {
    const socket = this.sockets.get(id)!;
    this.sockets.delete(id);
    this.cutAt.set(id, Date.now());
    this.room.detach(id, socket);
  }

  private connect(id: string): void {
    this.cutAt.delete(id);
    const socket = fakeSocket();
    this.sockets.set(id, socket);
    this.room.attach(id, socket);
  }

  /** Un geste au hasard parmi ceux qui sont possibles maintenant. */
  step(): void {
    const { room } = this;
    const { state } = room;
    const moves: [string, () => void][] = [];
    const add = (name: string, run: () => void, weight = 1) => {
      for (let i = 0; i < weight; i++) moves.push([name, run]);
    };

    add('un instant', () => vi.advanceTimersByTime(this.int(1_000)), 2);
    add('quelques secondes', () => vi.advanceTimersByTime(this.int(8_000)), 2);
    add('une longue absence', () => vi.advanceTimersByTime(GRACE_MS + this.int(GRACE_MS)));

    for (const p of state.players.filter((q) => !isBotId(q.id))) {
      const socket = this.sockets.get(p.id);
      if (!socket) {
        add(`${p.id} revient`, () => this.connect(p.id), 2);
        continue;
      }
      add(`${p.id} coupé`, () => this.cut(p.id), 2);
      if (p.eliminated) continue;
      add(`${p.id} ${p.away ? 'reprend' : 'en pause'}`, () => {
        room.apply({ type: 'SET_AWAY', playerId: p.id, away: !p.away });
      }, 2);
      if (this.rand() < 0.3) {
        add(`${p.id} abandonne`, () => {
          this.sockets.delete(p.id);
          room.forfeit(p.id, socket);
        });
      }
      if (state.phase === 'round-scoring') {
        add(`${p.id} manche suivante`, () => room.apply({ type: 'NEXT_ROUND', playerId: p.id }), 3);
      }
      if (pending(state)?.id === p.id) {
        // Annoncer tout de suite : les gels se logeaient au décompte, et une
        // manche ordinaire mettrait cent gestes à y mener.
        add(`${p.id} finit la manche`, () => bringToScoring(room), 4);
      }
    }
    const [name, run] = moves[this.int(moves.length)];
    this.history.push(name);
    run();
  }

  explain(problem: string): string {
    return `${problem}\n${describeState(this.room.state)}\n${this.history.join(' → ')}`;
  }
}

describe('après n’importe quelle suite de gestes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('une table qui attend le serveur a un minuteur armé, et elle avance', () => {
    let waits = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const drive = new Drive(seed);
      const { room } = drive;
      const steps = 5 + (seed % 40);
      for (let i = 0; i < steps && room.state.phase !== 'game-over'; i++) {
        drive.step();
        if (drive.awaits() !== 'le serveur') continue;
        const armed = (room as unknown as { autoplayTimer: unknown }).autoplayTimer !== null;
        if (!armed) throw new Error(drive.explain(`graine ${seed} : le serveur est attendu, aucun minuteur armé`));
      }
      // Et le minuteur armé est le bon : sans un geste de plus, la table bouge.
      if (drive.awaits() === 'le serveur') {
        waits += 1;
        const before = describeState(room.state);
        const sizeBefore = activePlayers(room.state).length;
        vi.advanceTimersByTime(SCORING_MS + BOT_MS);
        if (describeState(room.state) === before && activePlayers(room.state).length === sizeBefore) {
          throw new Error(drive.explain(`graine ${seed} : figée`));
        }
      }
      room.dispose();
    }
    // Le hasard doit vraiment visiter le cas qu'on prétend vérifier.
    expect(waits).toBeGreaterThan(30);
  });

  it('une table que tout le monde a quittée finit par se taire', () => {
    for (let seed = 1; seed <= 80; seed++) {
      const drive = new Drive(seed);
      const { room } = drive;
      for (let i = 0; i < 3 + (seed % 20) && room.state.phase !== 'game-over'; i++) drive.step();
      drive.everyoneLeaves();
      vi.advanceTimersByTime(5 * 60_000);
      const { updatedAt } = room;
      vi.advanceTimersByTime(60 * 60_000);
      // Le balayage ferme sur cette date : si elle bouge, il ne ferme jamais.
      if (room.updatedAt !== updatedAt) throw new Error(drive.explain(`graine ${seed} : la table tourne à vide`));
      room.dispose();
    }
  });

  it.each(['live', 'async'] as const)('celui qui a abandonné ne compte plus comme spectateur (%s)', (pace) => {
    const room = new Room(fakeIo, 'TEST', { id: 'u_0', pseudo: '0', avatar: '⚡' }, {}, {
      botDelayMs: BOT_MS,
      disconnectGraceMs: GRACE_MS,
    });
    room.apply({ type: 'ADD_PLAYER', player: { id: 'u_1', pseudo: '1', avatar: '⚡' } });
    room.addBot();
    room.addBot();
    const sockets = [fakeSocket(), fakeSocket()];
    room.attach('u_0', sockets[0]);
    room.attach('u_1', sockets[1]);
    room.apply({ type: 'SET_PACE', playerId: 'u_0', pace });
    room.apply({ type: 'START_GAME', playerId: 'u_0' });

    room.forfeit('u_0', sockets[0]);
    room.apply({ type: 'SET_AWAY', playerId: 'u_1', away: true });
    room.detach('u_1', sockets[1]);
    vi.advanceTimersByTime(2 * GRACE_MS);
    const { updatedAt } = room;
    vi.advanceTimersByTime(GRACE_MS);
    expect(room.state.phase).not.toBe('game-over');
    expect(room.updatedAt).toBe(updatedAt);
    room.dispose();
  });

  it('un tour expiré que le serveur n’a pas pu jouer est repris au délai suivant', () => {
    const room = new Room(fakeIo, 'TEST', { id: 'u_0', pseudo: '0', avatar: '⚡' }, {}, { turnTimeoutMs: TURN_MS });
    room.apply({ type: 'ADD_PLAYER', player: { id: 'u_1', pseudo: '1', avatar: '⚡' } });
    room.apply({ type: 'START_GAME', playerId: 'u_0' });
    const before = describeState(room.state);

    const apply = vi.spyOn(room, 'apply').mockReturnValue({ ok: false, error: 'BAD_PHASE' });
    vi.advanceTimersByTime(TURN_MS + 1);
    expect(apply).toHaveBeenCalled();
    apply.mockRestore();
    vi.advanceTimersByTime(TURN_MS + 1);
    expect(describeState(room.state)).not.toBe(before);
    room.dispose();
  });

  it('un coup automatique refusé est retenté, sans s’emballer', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const drive = new Drive(3);
    const { room } = drive;
    // On force l'impossible : c'est à un robot, et aucun coup ne passe.
    room.state.pace = 'live';
    room.state.players[1].away = true;
    room.state.round!.dealerSeat = 1;
    const apply = vi.spyOn(room, 'apply').mockReturnValue({ ok: false, error: 'BAD_PHASE' });
    (room as unknown as { scheduleAutoplay: () => void }).scheduleAutoplay();
    vi.advanceTimersByTime(10 * 60_000);
    const attempts = apply.mock.calls.length;
    expect(attempts).toBeGreaterThan(5);
    expect(attempts).toBeLessThan(60);
    expect(error).toHaveBeenCalled();

    // La cause levée, la table reprend d'elle-même.
    apply.mockRestore();
    const before = describeState(room.state);
    vi.advanceTimersByTime(2 * 60_000);
    expect(describeState(room.state)).not.toBe(before);
    room.dispose();
    error.mockRestore();
  });
});
