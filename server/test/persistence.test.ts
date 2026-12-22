import type { Server } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardFromId, cardId, type GameState } from '@zapzap/shared';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import type { Room } from '../src/rooms/Room';
import { RoomManager } from '../src/rooms/RoomManager';
import { viewFor } from '../src/sockets/views';
import { jpeg } from './helpers/jpeg';

/**
 * Les parties enregistrées : relues quoi qu'il arrive, écrites quand on peut.
 *
 * Une table abîmée ou un disque qui refuse ne concerne que cette table. Ce qui
 * est vérifié ici, c'est que les autres n'en savent rien.
 */

const io = { to: () => ({ emit: () => {} }) } as unknown as Server;
const OPTIONS = { botDelayMs: 1e8, turnTimeoutMs: 1e8 };
const profile = (id: string) => ({ id, pseudo: id, avatar: '⚡' });

let db: Db;
let manager: RoomManager | null;
let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  db = openDatabase(':memory:');
  manager = null;
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  manager?.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

const open = (onGameOver?: (room: Room) => void) => (manager = new RoomManager(io, db, OPTIONS, onGameOver));
const savedCodes = () => db.prepare('SELECT code FROM live_rooms ORDER BY code').pluck().all();
const saved = (code: string) =>
  JSON.parse(db.prepare('SELECT state FROM live_rooms WHERE code = ?').pluck().get(code) as string);
const put = (code: string, state: unknown) =>
  db
    .prepare('INSERT OR REPLACE INTO live_rooms (code, state, updated_at) VALUES (?, ?, 1)')
    .run(code, typeof state === 'string' ? state : JSON.stringify(state));

/** Une partie lancée à deux, enregistrée, serveur arrêté. */
function savedGame(): { code: string; state: GameState } {
  const before = open();
  const room = before.create(profile('u_a'));
  room.apply({ type: 'ADD_PLAYER', player: profile('u_b') });
  room.apply({ type: 'SET_PACE', playerId: 'u_a', pace: 'async' });
  room.apply({ type: 'START_GAME', playerId: 'u_a' });
  const dealer = room.state.players.find((p) => p.seat === room.state.round!.dealerSeat)!;
  room.apply({ type: 'DEAL', playerId: dealer.id, handSize: 5 });
  before.stop();
  return { code: room.code, state: room.state };
}

/** Le disque refuse d'écrire ces tables-là, et elles seules. */
const refuse = (codes: string) =>
  db.exec(`CREATE TRIGGER refus BEFORE INSERT ON live_rooms WHEN ${codes}
           BEGIN SELECT RAISE(ABORT, 'disque plein'); END`);

describe('au démarrage', () => {
  it('reprend une partie telle qu’elle était', () => {
    const { code, state } = savedGame();
    const room = open().get(code)!;
    const absent = (s: GameState) => ({ ...s, players: s.players.map((p) => ({ ...p, photo: null, connected: false })) });
    expect(room.state).toEqual(absent(state));
  });

  it('une table illisible n’empêche pas les autres de revenir, et n’est pas perdue', () => {
    const { code, state } = savedGame();
    const { players: _, ...headless } = state;
    const broken: Record<string, unknown> = {
      SANS: { ...headless, code: 'SANS' },
      VIDE: null,
      TEXT: '{ "code": "TEXT", ',
      RONF: { ...state, code: 'RONF', round: { ...state.round, hands: undefined } },
      SEUL: { ...state, code: 'SEUL', round: null },
      FUTR: { ...state, code: 'FUTR', version: 99 },
    };
    for (const [name, value] of Object.entries(broken)) put(name, value);

    const restored = open();
    expect(restored.get(code)!.state.phase).toBe('playing');
    for (const name of Object.keys(broken)) expect(restored.get(name), name).toBeUndefined();

    // Chacune est nommée dans le journal, et gardée telle quelle pour qui voudra la réparer.
    const journal = logged.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
    const aside = db.prepare('SELECT code, state, reason FROM live_rooms_aside ORDER BY code').all() as {
      code: string;
      state: string;
      reason: string;
    }[];
    expect(aside.map((row) => row.code)).toEqual(Object.keys(broken).sort());
    for (const row of aside) {
      expect(journal).toContain(row.code);
      expect(row.reason).not.toBe('');
      const original = broken[row.code];
      expect(row.state).toBe(typeof original === 'string' ? original : JSON.stringify(original));
    }
    expect(savedCodes()).toEqual([code]);
  });

  it('relit une partie d’avant les numéros de version, et la réenregistre numérotée', () => {
    const { code, state } = savedGame();
    expect(saved(code).version).toBe(2);
    // La forme des toutes premières parties : pas de pause, un réglage depuis disparu.
    put(code, {
      ...state,
      players: state.players.map(({ away: _, ...player }) => player),
      variants: { ...state.variants, endMode: 'last-standing' },
    });

    const room = open().get(code)!;
    const seat = room.state.round!.currentSeat;
    const player = room.state.players.find((p) => p.seat === seat)!;
    expect(room.apply({ type: 'SET_AWAY', playerId: player.id, away: true }).ok).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(saved(code)).toMatchObject({ version: 2, code, phase: 'playing' });
    // Le numéro appartient à l'enregistrement, pas à l'état que lisent les vues.
    expect(room.state).not.toHaveProperty('version');
    expect(logged).not.toHaveBeenCalled();
  });

  it('garde le choix de l’hôte sur la pioche au milieu, et relit une partie d’avant ce choix', () => {
    const { code, state } = savedGame();
    const suit = 'S' as const;
    /** La même partie, au moment de piocher derrière une suite de trois. */
    const facingRun = (variants: unknown) => {
      const cards = [4, 5, 6].map((rank) => ({ suit, rank }));
      const round = { ...state.round, turnStep: 'draw', lastDiscard: { playerId: '', combo: { kind: 'run', cards } } };
      put(code, { version: 2, ...state, variants, round });
      const room = open().get(code)!;
      const { id: playerId } = room.state.players.find((p) => p.seat === room.state.round!.currentSeat)!;
      return room.apply({ type: 'DRAW', playerId, from: { source: 'discard', cardId: 'S5' } });
    };

    const { pickMiddle: _, ...before } = state.variants;
    expect(facingRun(before)).toMatchObject({ ok: false, error: 'ILLEGAL_DRAW' });
    expect(facingRun({ ...before, pickMiddle: false })).toMatchObject({ ok: false, error: 'ILLEGAL_DRAW' });
    expect(facingRun({ ...before, pickMiddle: true })).toMatchObject({ ok: true });
    expect(logged).not.toHaveBeenCalled();
  });

  it('remet dans l’ordre une suite enregistrée par enseigne, et la partie continue', () => {
    const { code, state } = savedGame();
    const cards = (ids: string) => ids.split(' ').map(cardFromId);
    const { id: playerId } = state.players.find((p) => p.seat === state.round!.currentSeat)!;
    const [next] = state.players.filter((p) => p.id !== playerId);
    // Ce que la version d'avant écrivait : 2♥ 3♥ A♦ 4♦, et une autre pose qui attend.
    const round = {
      ...state.round,
      turnStep: 'draw',
      lastDiscard: { playerId: next.id, combo: { kind: 'run', cards: cards('H2 H3 D1 D4') } },
      pendingDiscard: { playerId, combo: { kind: 'run', cards: cards('S9 S11 C10') } },
    };
    const draw = (wanted: string) => {
      put(code, { version: 2, ...state, variants: { ...state.variants, sameSuitRuns: false }, round });
      const room = open().get(code)!;
      const seen = viewFor(room.state, playerId).round!;
      expect(seen.lastDiscard!.combo).toEqual({ kind: 'run', cards: cards('D1 H2 H3 D4') });
      expect(seen.pendingDiscard!.combo).toEqual({ kind: 'run', cards: cards('S9 C10 S11') });
      expect(seen.drawOptions!.map((option) => option.cardId)).toEqual(['D1', 'D4']);
      return { room, result: room.apply({ type: 'DRAW', playerId, from: { source: 'discard', cardId: wanted } }) };
    };

    expect(draw('H3').result).toMatchObject({ ok: false, error: 'ILLEGAL_DRAW' });
    expect(draw('D1').result.ok).toBe(true);
    const { room, result } = draw('D4');
    expect(result.ok).toBe(true);
    // La pose en attente devient celle qu'on prend, dans l'ordre elle aussi.
    expect(viewFor(room.state, next.id).round!.lastDiscard!.combo.cards).toEqual(cards('S9 C10 S11'));
    const [single] = room.state.round!.hands[next.id];
    expect(room.apply({ type: 'DISCARD', playerId: next.id, cardIds: [cardId(single)] }).ok).toBe(true);
    expect(logged).not.toHaveBeenCalled();
  });

  it('oublie sans bruit un salon que tout le monde a quitté', () => {
    const before = open();
    const room = before.create(profile('u_a'));
    room.removePlayer('u_a');
    before.stop();
    open();
    expect(savedCodes()).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe('quand le disque refuse', () => {
  it('une table refusée n’empêche pas les autres d’être écrites, et sera réessayée', () => {
    const live = open();
    const [first, second, third] = ['u_a', 'u_b', 'u_c'].map((id) => live.create(profile(id)));
    refuse(`NEW.code = '${second.code}'`);
    vi.advanceTimersByTime(2_000);
    expect(savedCodes()).toEqual([first.code, third.code].sort());
    expect(logged.mock.calls.flat().join(' ')).toContain(second.code);

    // La place est revenue : rien n'est à refaire pour que la table soit sauvée.
    db.exec('DROP TRIGGER refus');
    vi.advanceTimersByTime(2_000);
    expect(savedCodes()).toEqual([first.code, second.code, third.code].sort());
  });

  it('l’arrêt sauve ce qui peut l’être et va jusqu’au bout', () => {
    const live = open();
    const [first, second] = ['u_a', 'u_b'].map((id) => live.create(profile(id)));
    refuse(`NEW.code = '${first.code}'`);
    expect(() => live.stop()).not.toThrow();
    expect(savedCodes()).toEqual([second.code]);
    expect(live.get(first.code)).toBeUndefined();
  });

  it('une fin de partie compte quand même', () => {
    const over = vi.fn();
    const live = open(over);
    const room = live.create(profile('u_a'));
    room.apply({ type: 'ADD_PLAYER', player: profile('u_b') });
    room.apply({ type: 'START_GAME', playerId: 'u_a' });
    refuse('1');
    expect(room.forfeit('u_b').ok).toBe(true);
    expect(room.state.phase).toBe('game-over');
    expect(over).toHaveBeenCalledTimes(1);
  });

  it('une table qu’on ne peut pas effacer n’arrête pas le balayage', () => {
    const live = open();
    const rooms = ['u_a', 'u_b'].map((id) => live.create(profile(id)));
    vi.advanceTimersByTime(2_000);
    db.exec(`CREATE TRIGGER refus BEFORE DELETE ON live_rooms BEGIN SELECT RAISE(ABORT, 'disque plein'); END`);
    expect(() => live.sweep(Date.now() + 31 * 60_000)).not.toThrow();
    for (const room of rooms) expect(live.get(room.code)).toBeUndefined();
  });

  it('un compte d’avant se lit quand même, sans perdre sa photo', () => {
    const users = new UsersRepo(db);
    users.create('u_a', 'Alice', '⚡');
    const stored = `data:image/jpeg;base64,${jpeg(1).toString('base64')}`;
    db.prepare('UPDATE users SET photo = ? WHERE id = ?').run(stored, 'u_a');
    db.exec(`CREATE TRIGGER refus BEFORE INSERT ON photos BEGIN SELECT RAISE(ABORT, 'disque plein'); END`);
    expect(users.get('u_a')).toMatchObject({ pseudo: 'Alice', photo: null });
    db.exec('DROP TRIGGER refus');
    expect(users.get('u_a')!.photo).toMatch(/^\/api\/photo\//);
  });
});
