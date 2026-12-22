import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TransientEvent } from '@zapzap/shared';
import { FAST, giveTurnTo, ok, startBench, until, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * Changer de table, c'est ne plus rien entendre de l'ancienne.
 *
 * L'onglet cessait d'en recevoir les vues, mais pas les événements : les sons,
 * les émotes, l'appel à la revanche et jusqu'à la fermeture d'une table qu'il
 * ne regardait plus lui parvenaient encore — cette dernière le sortait de la
 * partie où il jouait.
 */
describe('un onglet qui change de table', () => {
  let bench: Bench;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let code: string;

  const open = async (player: BenchPlayer) => ok(await player.emit<{ code: string }>('room:create')).code;
  const closed = (player: BenchPlayer) => {
    const seen: unknown[] = [];
    player.socket.on('room:closed', (payload) => seen.push(payload));
    return seen;
  };
  const emotes = (player: BenchPlayer) => player.events.filter((e) => e.type === 'emote').length;
  /** Un accusé revient après tout ce que le serveur avait déjà envoyé : inutile d'attendre au hasard. */
  const settled = async (...players: BenchPlayer[]) => {
    for (const player of players) ok(await player.emit('room:openTables'));
  };
  /** Comme le client : un appel à la revanche fait rejoindre la table annoncée. */
  const followsRematch = (player: BenchPlayer) =>
    player.socket.on('game:event', (event: TransientEvent) => {
      if (event.type === 'rematch') void player.emit('room:join', { code: event.code });
    });
  const members = (table: string) => bench.room(table).state.players.map((p) => p.id);

  /** Alice dans le salon de Bob. */
  beforeEach(async () => {
    bench = await startBench({ ...FAST, restoreSpreadMs: 0 });
    alice = await bench.player('alice');
    bob = await bench.player('bob');
    code = await open(bob);
    ok(await alice.emit('room:join', { code }));
  });
  afterEach(() => bench.stop());

  it.each([
    ['en rejoint une autre', async () => ok(await alice.emit('room:join', { code: await open(await bench.player('cleo')) }))],
    ['en ouvre une', () => open(alice)],
    [
      'demande une partie rapide',
      async () => {
        ok(await bob.emit('game:start'));
        ok(await alice.emit('room:quickMatch'));
      },
    ],
  ])('n’entend plus l’ancienne quand il %s', async (_how, move) => {
    await move();
    alice.events.length = 0;
    ok(await bob.emit('game:emote', { emote: 'fire' }));
    await settled(bob, alice);
    expect(emotes(bob)).toBe(1);
    expect(alice.events).toEqual([]);
  });

  it('n’est pas sorti de sa partie par la fermeture de l’ancienne', async () => {
    const seen = closed(alice);
    const next = await open(alice);
    bench.room(code).close('Partie fermée.');
    await settled(alice);
    expect(seen).toEqual([]);
    expect(alice.view().code).toBe(next);
  });

  it('ne coupe pas le second onglet, resté devant l’ancienne', async () => {
    const other = await bench.player('alice');
    ok(await other.emit('room:join', { code }));
    await open(alice);
    alice.events.length = 0;

    ok(await bob.emit('game:emote', { emote: 'clap' }));
    ok(await bob.emit('room:addBot'));
    await settled(bob, other, alice);
    expect(emotes(other)).toBe(1);
    expect(other.view().players).toHaveLength(3);
    expect(alice.events).toEqual([]);
    // Et la table la sait toujours là : un de ses onglets la regarde.
    expect(bench.room(code).state.players.find((p) => p.id === alice.id)!.connected).toBe(true);
  });

  it('est appelé quand vient son tour à l’ancienne, « chacun son heure »', async () => {
    ok(await bob.emit('room:setPace', { pace: 'async' }));
    ok(await bob.emit('game:start'));
    giveTurnTo(bench.room(code), bob.id);
    await open(alice);
    expect(bench.awaited).toEqual([]);

    ok(await bob.emit('game:deal', { handSize: 7 }));
    expect(await until(() => bench.awaited.length > 0)).toBe(true);
    expect(bench.awaited).toEqual([alice.id]);
  });

  it('y revient, et l’entend de nouveau', async () => {
    await open(alice);
    ok(await alice.emit('room:join', { code }));
    alice.events.length = 0;
    ok(await bob.emit('game:emote', { emote: 'laugh' }));
    await settled(bob, alice);
    expect(emotes(alice)).toBe(1);
  });

  describe('par la revanche', () => {
    let cleo: BenchPlayer;

    beforeEach(async () => {
      cleo = await bench.player('cleo');
      ok(await cleo.emit('room:join', { code }));
      bench.room(code).state.phase = 'game-over';
      for (const player of [alice, bob]) followsRematch(player);
    });

    it('un retardataire qui la redemande ne déplace que lui', async () => {
      // Cléo a fermé son écran de fin : elle n'entend pas l'appel d'Alice.
      cleo.leave();
      const { code: next } = ok(await alice.emit<{ code: string }>('room:rematch'));
      expect(await until(() => members(next).length === 2)).toBe(true);
      ok(await alice.emit('game:start'));
      alice.events.length = bob.events.length = 0;

      const late = await bench.player('cleo');
      ok(await late.emit('room:join', { code }));
      const { code: another } = ok(await late.emit<{ code: string }>('room:rematch'));
      await settled(alice, bob, late);

      expect(another).not.toBe(next);
      expect(members(another)).toEqual([cleo.id]);
      expect(members(next).sort()).toEqual([alice.id, bob.id]);
      expect([...alice.events, ...bob.events].filter((e) => e.type === 'rematch')).toEqual([]);
      expect(alice.view().code).toBe(next);
      expect(bob.view().code).toBe(next);
    });

    it('un retardataire la trouve ouverte, et son écran l’y suit', async () => {
      cleo.leave();
      const { code: next } = ok(await alice.emit<{ code: string }>('room:rematch'));
      const late = await bench.player('cleo');
      ok(await late.emit('room:join', { code }));
      late.events.length = bob.events.length = 0;

      expect(ok(await late.emit<{ code: string }>('room:rematch')).code).toBe(next);
      // Sans cet appel, le client écarte la vue d'une table qu'il n'a pas
      // demandée : assis à la nouvelle, il restait devant l'écran de fin.
      expect(late.events).toContainEqual({ type: 'rematch', code: next });
      await settled(bob);
      expect(bob.events).not.toContainEqual({ type: 'rematch', code: next });
    });

    it('elle appelle tous les onglets restés devant l’écran de fin', async () => {
      const other = await bench.player('alice');
      ok(await other.emit('room:join', { code }));
      followsRematch(other);
      const { code: next } = ok(await bob.emit<{ code: string }>('room:rematch'));
      await alice.nextView((v) => v.code === next);
      await other.nextView((v) => v.code === next);

      for (const player of [alice, other]) player.events.length = 0;
      ok(await cleo.emit('game:emote', { emote: 'cry' }));
      await settled(cleo, alice, other);
      expect(emotes(cleo)).toBe(1);
      expect([emotes(alice), emotes(other)]).toEqual([0, 0]);
    });
  });
});
