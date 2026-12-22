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
 * « Chacun son heure », application fermée.
 *
 * Le robot ne jouait pas quand plus aucun onglet n'était ouvert, et le retour
 * d'un joueur ne le réveillait pas : la table s'arrêtait pour de bon dès que
 * tout le monde refermait l'application pendant son tour.
 */
describe('asynchrone, application fermée', () => {
  let bench: Bench;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let code: string;

  /** Alice, un robot, Bob — dans cet ordre autour de la table. */
  beforeEach(async () => {
    bench = await startBench({ ...FAST, botDelayMs: 60, restoreSpreadMs: 0 });
    alice = await bench.player('alice');
    bob = await bench.player('bob');
    ({ code } = ok(await alice.emit<{ code: string }>('room:create')));
    ok(await alice.emit('room:addBot'));
    ok(await bob.emit('room:join', { code }));
    ok(await alice.emit('room:setPace', { pace: 'async' }));
    ok(await alice.emit('game:start'));
    const room = bench.room(code);
    giveTurnTo(room, alice.id);
    ok(await alice.emit('game:deal', { handSize: 5 }));
    // Le robot est à la gauche du donneur : c'est à lui de jouer.
    expect(pending(room.state)!.id).toBe('bot:0');
  });
  afterEach(() => bench.stop());

  const everyoneGone = () => until(() => bench.room(code).connectedCount() === 0);

  it('le robot finit son tour sans spectateur, et l’humain suivant est prévenu', async () => {
    alice.leave();
    bob.leave();
    expect(await everyoneGone()).toBe(true);

    expect(await until(() => pending(bench.room(code).state)?.id === bob.id)).toBe(true);
    expect(bench.awaited).toEqual([bob.id]);
    // Et la chaîne s'arrête sur lui : personne n'est joué à sa place.
    const stopped = describeState(bench.room(code).state);
    await wait(300);
    expect(describeState(bench.room(code).state)).toBe(stopped);
  });

  it('ne tourne pas toute seule quand tous les humains sont en pause', async () => {
    ok(await alice.emit('game:away', { away: true }));
    ok(await bob.emit('game:away', { away: true }));
    alice.leave();
    bob.leave();
    expect(await everyoneGone()).toBe(true);

    await wait(100);
    const stopped = describeState(bench.room(code).state);
    const { updatedAt } = bench.room(code);
    await wait(300);
    expect(describeState(bench.room(code).state)).toBe(stopped);
    // Sans quoi le balayage ne la fermerait jamais.
    expect(bench.room(code).updatedAt).toBe(updatedAt);
  });

  it('repart dès le premier retour, même celui d’un joueur en pause', async () => {
    ok(await alice.emit('game:away', { away: true }));
    ok(await bob.emit('game:away', { away: true }));
    alice.leave();
    bob.leave();
    expect(await everyoneGone()).toBe(true);
    await wait(100);
    const stopped = describeState(bench.room(code).state);

    const back = await bench.player('bob');
    ok(await back.emit('room:join', { code }));
    await back.nextView((v) => describeState(v) !== stopped);
    // Rouvrir l'application ne vaut pas reprise : la pause est un choix.
    expect(bench.room(code).state.players.find((p) => p.id === bob.id)!.away).toBe(true);
  });

  it('un redémarrage au tour du robot ne fige pas la table', async () => {
    bench.restart();
    expect(await until(() => pending(bench.room(code).state)?.id === bob.id)).toBe(true);
    expect(bench.awaited).toEqual([bob.id]);
  });

  it('un redémarrage ne réveille pas une table où tout le monde est en pause', async () => {
    ok(await alice.emit('game:away', { away: true }));
    ok(await bob.emit('game:away', { away: true }));
    const before = describeState(bench.room(code).state);
    // Relue telle qu'elle était : l'état enregistré croit encore les joueurs là.
    bench.restart();
    const { updatedAt } = bench.room(code);
    await wait(300);
    expect(describeState(bench.room(code).state)).toBe(before);
    expect(bench.room(code).updatedAt).toBe(updatedAt);
  });
});

describe('trente tables relues d’un coup', () => {
  it('reprennent en ordre dispersé, chacune jusqu’à son premier humain', async () => {
    const bench = await startBench({ ...FAST, botDelayMs: 1 });
    try {
      const codes: string[] = [];
      for (let i = 0; i < 30; i++) {
        const room = bench.rooms.create({ id: 'u_a', pseudo: 'a', avatar: '⚡' });
        room.addBot();
        room.addBot();
        room.apply({ type: 'SET_PACE', playerId: 'u_a', pace: 'async' });
        room.apply({ type: 'START_GAME', playerId: 'u_a' });
        giveTurnTo(room, 'bot:0');
        codes.push(room.code);
      }
      bench.restart({ ...FAST, botDelayMs: 1, restoreSpreadMs: 600 });
      const waiting = () => codes.filter((c) => pending(bench.room(c).state)?.id !== 'u_a').length;
      expect(waiting()).toBe(30);

      // Un départ groupé les aurait toutes fait jouer dans la même milliseconde.
      await wait(150);
      expect(waiting()).toBeGreaterThan(5);

      expect(await until(() => waiting() === 0)).toBe(true);
      const settled = codes.map((c) => bench.room(c).updatedAt);
      await wait(150);
      expect(codes.map((c) => bench.room(c).updatedAt)).toEqual(settled);
    } finally {
      await bench.stop();
    }
  });
});
