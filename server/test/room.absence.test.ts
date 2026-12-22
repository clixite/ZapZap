import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  describeState,
  FAST,
  giveTurnTo,
  ok,
  pending,
  startBench,
  until,
  wait,
  type Bench,
  type BenchPlayer,
} from './helpers/bench';

/**
 * En direct, un joueur coupé ne coûte plus deux minuteurs à chaque tour.
 *
 * Passé la grâce, un robot tient son siège, par le même chemin que la pause. Il
 * le rend au premier signe de vie — sans jamais toucher à une pause choisie,
 * qui est une décision et non un accident.
 */
describe('en direct, joueur coupé au-delà de la grâce', () => {
  const GRACE = 200;
  let bench: Bench;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let cleo: BenchPlayer;
  let code: string;

  const state = () => bench.room(code).state;
  const seatOf = (id: string) => state().players.find((p) => p.id === id)!;
  const comeBack = async (pseudo: string) => {
    const player = await bench.player(pseudo);
    ok(await player.emit('room:join', { code }));
    return player;
  };

  /** Alice, Bob, Cléo ; Alice a donné, Bob doit jouer. Minuteur de tour hors de portée. */
  beforeEach(async () => {
    bench = await startBench({ ...FAST, disconnectGraceMs: GRACE, restoreSpreadMs: 0 });
    alice = await bench.player('alice');
    bob = await bench.player('bob');
    cleo = await bench.player('cleo');
    ({ code } = ok(await alice.emit<{ code: string }>('room:create')));
    ok(await bob.emit('room:join', { code }));
    ok(await cleo.emit('room:join', { code }));
    ok(await alice.emit('game:start'));
    giveTurnTo(bench.room(code), alice.id);
    ok(await alice.emit('game:deal', { handSize: 5 }));
    expect(pending(state())!.id).toBe(bob.id);
  });
  afterEach(() => bench.stop());

  const playTurn = async (player: BenchPlayer) => {
    const view = await player.nextView((v) => v.round?.legalCombos != null);
    const card = view.round!.myHand[0];
    ok(await player.emit('game:discard', { cardIds: [`${card.suit}${card.rank}`] }));
    ok(await player.emit('game:draw', { source: 'stock' }));
  };

  it('un robot joue son tour, puis le siège lui revient', async () => {
    bob.leave();
    await wait(GRACE / 2);
    // Pendant la grâce, son tour l'attend.
    expect(pending(state())!.id).toBe(bob.id);

    await cleo.nextView((v) => pending(v as never)!.id === cleo.id, GRACE + 500);
    expect(state().round!.log.filter((e) => 'playerId' in e && e.playerId === bob.id)).toHaveLength(2);

    const back = await comeBack('bob');
    await playTurn(cleo);
    await playTurn(alice);
    await back.nextView((v) => v.round?.legalCombos != null);
    const mine = describeState(state());
    await wait(150);
    expect(describeState(state())).toBe(mine);
  });

  it('le retour du réseau n’annule pas une pause choisie', async () => {
    ok(await bob.emit('game:away', { away: true }));
    await alice.nextView((v) => v.players.some((p) => p.id === bob.id && p.away));
    bob.leave();
    await wait(GRACE + 100);

    await comeBack('bob');
    expect(seatOf(bob.id)).toMatchObject({ connected: true, away: true });
    await playTurn(cleo);
    await playTurn(alice);
    // Toujours en pause : le robot joue encore, il n'attend pas Bob.
    await cleo.nextView((v) => v.round!.turnsPlayed >= 4);
  });

  it('la table voit une coupure, pas une pause', async () => {
    bob.leave();
    const view = await alice.nextView((v) => v.players.some((p) => p.id === bob.id && !p.connected));
    await wait(GRACE + 100);
    expect(alice.view().players.find((p) => p.id === bob.id)).toMatchObject({ connected: false, away: false });
    expect(view.players.find((p) => p.id === bob.id)!.away).toBe(false);
  });

  it('qui quitte l’écran de jeu est remplacé tout de suite', async () => {
    ok(await bob.emit('room:leave'));
    await cleo.nextView((v) => pending(v as never)!.id === cleo.id, GRACE / 2);
  });

  it('un joueur jamais revenu d’un redémarrage est remplacé aussi', async () => {
    bench.restart();
    const back = await comeBack('cleo');
    await back.nextView((v) => pending(v as never)!.id === cleo.id, GRACE + 500);
  });

  it('une partie enregistrée avant que le rythme n’existe se joue en direct', async () => {
    // Le reste du serveur traite une partie sans rythme comme une partie en direct.
    delete (state() as { pace?: unknown }).pace;
    bob.leave();
    await cleo.nextView((v) => pending(v as never)!.id === cleo.id, GRACE + 500);
  });

  it('la table que tout le monde a quittée se tait, et repart au premier retour', async () => {
    for (const player of [alice, bob, cleo]) player.leave();
    expect(await until(() => bench.room(code).connectedCount() === 0)).toBe(true);
    await wait(GRACE + 100);
    const { updatedAt } = bench.room(code);
    const stopped = describeState(state());
    await wait(200);
    expect(describeState(state())).toBe(stopped);
    expect(bench.room(code).updatedAt).toBe(updatedAt);

    const back = await comeBack('cleo');
    await back.nextView((v) => pending(v as never)!.id === cleo.id);
  });
});
