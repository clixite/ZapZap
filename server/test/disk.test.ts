import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { describeState, FAST, giveTurnTo, ok, pending, startBench, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * Disque plein : on perd la sauvegarde, pas la partie.
 *
 * `query_only` fait échouer toutes les écritures et laisse passer les lectures,
 * comme un disque plein, et se défait — ce qui permet de vérifier la suite.
 */
describe('quand la base refuse d’écrire', () => {
  let bench: Bench;
  let errors: MockInstance;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let code: string;

  const diskFull = (full: boolean) => bench.db.pragma(`query_only = ${full ? 'ON' : 'OFF'}`);
  const saved = (c: string) =>
    bench.db.prepare('SELECT state FROM live_rooms WHERE code = ?').get(c) as { state: string } | undefined;
  /** Une réponse, ou la preuve qu'il n'y en a pas. */
  const answer = (player: BenchPlayer, event: string, payload?: unknown) =>
    Promise.race([
      player.emit(event, payload),
      new Promise((resolve) => setTimeout(() => resolve('aucune réponse'), 500)),
    ]);

  beforeEach(async () => {
    errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    bench = await startBench({ ...FAST, botDelayMs: 60_000, restoreSpreadMs: 0 });
    alice = await bench.player('alice');
    bob = await bench.player('bob');
    ({ code } = ok(await alice.emit<{ code: string }>('room:create')));
    ok(await bob.emit('room:join', { code }));
    ok(await alice.emit('game:start'));
    giveTurnTo(bench.room(code), alice.id);
    ok(await alice.emit('game:deal', { handSize: 5 }));
    expect(pending(bench.room(code).state)!.id).toBe(bob.id);
  });
  afterEach(async () => {
    diskFull(false);
    await bench.stop();
    errors.mockRestore();
  });

  const bobDiscards = () => {
    const card = bench.room(code).state.round!.hands[bob.id][0];
    return bob.emit('game:discard', { cardIds: [`${card.suit}${card.rank}`] });
  };

  it('un joueur qui se connecte est servi comme d’habitude', async () => {
    bob.leave();
    diskFull(true);
    const back = await bench.player('bob');
    expect(await answer(back, 'room:join', { code: 'ZZZZ' })).toMatchObject({ error: { code: 'ROOM_NOT_FOUND' } });
    expect(await answer(back, 'room:join', { code })).toMatchObject({ ok: true });
  });

  it('les coups se jouent, une table s’ouvre, et on peut partir', async () => {
    diskFull(true);
    ok(await bobDiscards());
    ok(await bob.emit('game:draw', { source: 'stock' }));
    const cleo = await bench.player('bob');
    expect(await answer(cleo, 'room:create')).toMatchObject({ ok: true });
    expect(await answer(cleo, 'room:leave')).toMatchObject({ ok: true });
    expect(errors).toHaveBeenCalled();
  });

  it('ce qui n’a pas pu s’écrire l’est dès que la place revient', async () => {
    diskFull(true);
    ok(await bobDiscards());
    // Tout le monde part : c'est là que la table s'écrit pour de bon.
    ok(await alice.emit('room:leave'));
    ok(await bob.emit('room:leave'));
    const now = describeState(bench.room(code).state);
    diskFull(false);
    bench.restart();
    expect(describeState(bench.room(code).state)).toBe(now);
  });

  it('une table impossible à écrire n’empêche pas les autres, ni l’arrêt', async () => {
    const cleo = await bench.player('cleo');
    const other = ok(await cleo.emit<{ code: string }>('room:create')).code;
    ok(await bobDiscards());
    ok(await cleo.emit('room:addBot'));
    // La première écrite est celle qui échoue.
    Object.assign(bench.room(code).state, { toJSON: () => { throw new Error('illisible'); } });
    expect(() => bench.rooms.stop()).not.toThrow();
    expect(JSON.parse(saved(other)!.state).players).toHaveLength(2);
  });

  it('l’arrêt rend la main disque plein', async () => {
    ok(await bobDiscards());
    diskFull(true);
    expect(() => bench.rooms.stop()).not.toThrow();
  });

  it('le balayage ne s’arrête pas à la première table qu’il ne peut pas effacer', async () => {
    const cleo = await bench.player('cleo');
    const other = ok(await cleo.emit<{ code: string }>('room:create')).code;
    for (const player of [alice, bob, cleo]) player.leave();
    await vi.waitFor(() => expect(bench.room(code).connectedCount() + bench.room(other).connectedCount()).toBe(0));
    diskFull(true);
    expect(() => bench.rooms.sweep(Date.now() + 31 * 60_000)).not.toThrow();
    expect(bench.rooms.get(code)).toBeUndefined();
    expect(bench.rooms.get(other)).toBeUndefined();
  });

  it('une panne qui dure ne remplit pas le journal', async () => {
    diskFull(true);
    for (let i = 0; i < 10; i++) (bench.rooms as unknown as { flush: () => void }).flush();
    ok(await bobDiscards());
    for (let i = 0; i < 10; i++) (bench.rooms as unknown as { flush: () => void }).flush();
    expect(errors.mock.calls.length).toBeGreaterThan(0);
    expect(errors.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
