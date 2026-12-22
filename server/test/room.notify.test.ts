import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bringToScoring,
  FAST,
  giveTurnTo,
  ok,
  startBench,
  until,
  wait,
  type Bench,
  type BenchPlayer,
} from './helpers/bench';

/**
 * Être prévenu à chaque fois qu'on est attendu, et une seule fois par attente.
 *
 * C'est tout ce qui tient une partie « chacun son heure ». `bench.awaited` note
 * les demandes de la table ; le silence d'un quart d'heure et l'envoi lui-même
 * appartiennent au service de notification.
 */
describe('notifications en asynchrone', () => {
  let bench: Bench;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let code: string;

  const calls = (id: string) => bench.awaited.filter((x) => x === id).length;
  const comeBack = async (pseudo: string) => {
    const player = await bench.player(pseudo);
    ok(await player.emit('room:join', { code }));
    return player;
  };
  const close = async (player: BenchPlayer) => {
    player.leave();
    expect(await until(() => !bench.room(code).state.players.find((p) => p.id === player.id)!.connected)).toBe(true);
  };
  const playTurn = async (player: BenchPlayer) => {
    const view = await player.nextView((v) => v.round?.legalCombos != null);
    const card = view.round!.myHand[0];
    ok(await player.emit('game:discard', { cardIds: [`${card.suit}${card.rank}`] }));
    ok(await player.emit('game:draw', { source: 'stock' }));
  };

  /** Bob a donné, Alice doit jouer ; les deux sont en ligne. */
  beforeEach(async () => {
    bench = await startBench({ ...FAST, restoreSpreadMs: 0 });
    alice = await bench.player('alice');
    bob = await bench.player('bob');
    ({ code } = ok(await alice.emit<{ code: string }>('room:create')));
    ok(await bob.emit('room:join', { code }));
    ok(await alice.emit('room:setPace', { pace: 'async' }));
    ok(await alice.emit('game:start'));
    giveTurnTo(bench.room(code), bob.id);
    ok(await bob.emit('game:deal', { handSize: 7 }));
  });
  afterEach(() => bench.stop());

  it('cinq tours attendus hors ligne font cinq appels', async () => {
    // Bob reste en ligne : c'est le cas où les tours suivants se perdaient.
    for (let turn = 0; turn < 5; turn++) {
      await playTurn(alice);
      await close(alice);
      const before = calls(alice.id);
      await playTurn(bob);
      expect(calls(alice.id)).toBe(before + 1);
      alice = await comeBack('alice');
    }
    expect(calls(alice.id)).toBe(5);
    expect(calls(bob.id)).toBe(0);
  });

  it('un redémarrage ne redemande rien pour une attente déjà signalée', async () => {
    await close(bob);
    await close(alice);
    expect(calls(alice.id)).toBe(1);
    for (let i = 0; i < 3; i++) {
      bench.restart();
      await wait(20);
    }
    expect(calls(alice.id)).toBe(1);
  });

  it('au décompte, prévient ceux qui peuvent relancer — quand plus personne n’est là', async () => {
    await close(bob);
    bringToScoring(bench.room(code));
    // Alice lit les scores : elle a le bouton sous le doigt.
    await wait(20);
    expect(bench.awaited).toEqual([]);

    await close(alice);
    expect([...bench.awaited].sort()).toEqual([alice.id, bob.id]);

    // Une fois par décompte, redémarrage et allers-retours compris.
    bench.restart();
    await close(await comeBack('bob'));
    expect(bench.awaited).toHaveLength(2);
  });

  it('au décompte, laisse en paix qui est en pause ou parti', async () => {
    ok(await bob.emit('game:away', { away: true }));
    await close(bob);
    bringToScoring(bench.room(code));
    await close(alice);
    expect(bench.awaited).toEqual([alice.id]);
  });

  it('ne montre pas aux joueurs ce que la table retient pour elle', async () => {
    await close(bob);
    await close(alice);
    const back = await comeBack('bob');
    const view = await back.nextView((v) => v.phase === 'playing');
    expect(JSON.stringify(view)).not.toMatch(/notif/i);
  });
});
