import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { signToken } from '../src/auth/tokens';
import { Room } from '../src/rooms/Room';
import {
  bringToScoring,
  describeState,
  FAST,
  giveTurnTo,
  ok,
  startBench,
  until,
  type Bench,
  type BenchPlayer,
} from './helpers/bench';

/**
 * Une panne doit laisser une trace, et une table figée se voir.
 *
 * Trois blocages reproduits pendant l'audit n'avaient rien écrit au journal, et
 * une exception du serveur se présentait au joueur comme une faute de sa part.
 */
let bench: Bench;
let errors: MockInstance;
const logged = () => errors.mock.calls.map((args) => args.join(' ')).join('\n');

beforeEach(async () => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  bench = await startBench({ ...FAST, botDelayMs: 60_000, scoringAutoAdvanceMs: 60_000 });
});
afterEach(async () => {
  await bench.stop();
  errors.mockRestore();
});

describe('exception dans un gestionnaire', () => {
  it('répond INTERNAL et journalise l’événement et la pile', async () => {
    const alice = await bench.player('alice');
    // Compte supprimé, onglet resté ouvert : le cas réel de l'audit.
    bench.db.prepare('DELETE FROM users WHERE id = ?').run(alice.id);
    const ack = await alice.emit('room:create');
    expect(ack).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
    expect(logged()).toMatch(/room:create/);
    expect(logged()).toMatch(/TypeError.*at /);
  });

  it('nomme la table, jamais la main, le jeton ni le pseudo', async () => {
    const alice = await bench.player('alice');
    const { code } = ok(await alice.emit<{ code: string }>('room:create'));
    ok(await alice.emit('room:addBot'));
    ok(await alice.emit('game:start'));
    const room = bench.room(code);
    giveTurnTo(room, 'bot:0');
    room.apply({ type: 'DEAL', playerId: 'bot:0', handSize: 5 });
    const hand = room.state.round!.hands[alice.id].map((c) => `${c.suit}${c.rank}`);

    vi.spyOn(room, 'apply').mockImplementationOnce(() => {
      throw new Error('panne simulée');
    });
    const ack = await alice.emit('game:discard', { cardIds: [hand[0]] });
    expect(ack).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
    expect(logged()).toContain('game:discard');
    expect(logged()).toContain(code);
    expect(logged()).toContain('panne simulée');
    // Le code de table peut contenir « S1 » par hasard : on l'écarte.
    const rest = logged().replaceAll(code, '');
    for (const card of hand) expect(rest).not.toMatch(new RegExp(`\\b${card}\\b`));
    expect(rest).not.toContain(signToken(alice.id));
    expect(rest).not.toMatch(/\balice\b/);
    expect(alice.view().round!.myHand).toHaveLength(5);
  });

  it('ne journalise pas les fautes ordinaires d’un client', async () => {
    const alice = await bench.player('alice');
    expect(await alice.emit('game:discard', { cardIds: 'n’importe quoi' })).toMatchObject({ ok: false });
    ok(await alice.emit('room:create'));
    for (const payload of [null, 42, {}, { cardIds: [] }, { cardIds: ['Z9'] }]) {
      expect(await alice.emit('game:discard', payload)).toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
    }
    expect(errors).not.toHaveBeenCalled();
  });
});

describe('chien de garde', () => {
  const MIN = 60_000;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let room: Room;
  const sweepIn = (ms: number) => bench.rooms.sweep(room.updatedAt + ms);

  beforeEach(async () => {
    alice = await bench.player('alice');
    bob = await bench.player('bob');
    const { code } = ok(await alice.emit<{ code: string }>('room:create'));
    ok(await bob.emit('room:join', { code }));
    ok(await alice.emit('room:addBot'));
    ok(await alice.emit('game:start'));
    room = bench.room(code);
  });

  it('signale, compte et relance une table qui attend un robot depuis trois minutes', async () => {
    // Le robot jouera « dans une minute » : autant dire jamais, à l'échelle du test.
    giveTurnTo(room, 'bot:0');
    const count = Room.stalledTables;
    const before = describeState(room.state);

    sweepIn(2 * MIN);
    expect(errors).not.toHaveBeenCalled();
    expect(describeState(room.state)).toBe(before);

    sweepIn(3 * MIN + 1);
    expect(logged()).toMatch(new RegExp(`table\\.stalled.*${room.code}`));
    expect(Room.stalledTables).toBe(count + 1);
    expect(describeState(room.state)).not.toBe(before);
    await alice.nextView((v) => v.phase === 'playing');
  });

  it('ne se fie pas au programmateur qu’il surveille', () => {
    // Le gel de l'écran des scores : le programmateur croyait n'avoir rien à faire.
    bringToScoring(room);
    room.state.players.find((p) => p.id === alice.id)!.connected = false;
    vi.spyOn(room as unknown as { nextAutoplay: () => null }, 'nextAutoplay').mockReturnValue(null);
    sweepIn(3 * MIN + 1);
    expect(room.state.phase).toBe('dealing');
  });

  it('ne dérange pas une table qui attend un joueur présent', async () => {
    const count = Room.stalledTables;
    // Bob parti, Alice est seule : elle a tout son temps, sur son tour…
    ok(await bob.emit('room:forfeit'));
    giveTurnTo(room, alice.id);
    sweepIn(20 * MIN);
    // … comme devant les scores.
    bringToScoring(room);
    sweepIn(20 * MIN);
    expect(room.state.phase).toBe('round-scoring');
    expect(Room.stalledTables).toBe(count);
    expect(errors).not.toHaveBeenCalled();
  });

  it('laisse dormir une table vide, un salon, une partie finie', async () => {
    const count = Room.stalledTables;
    giveTurnTo(room, 'bot:0');
    alice.leave();
    bob.leave();
    expect(await until(() => room.connectedCount() === 0)).toBe(true);
    sweepIn(10 * MIN);

    const cleo = await bench.player('cleo');
    ok(await cleo.emit('room:create'));
    bench.rooms.sweep(Date.now() + 10 * MIN);
    expect(Room.stalledTables).toBe(count);
    expect(errors).not.toHaveBeenCalled();
  });
});
