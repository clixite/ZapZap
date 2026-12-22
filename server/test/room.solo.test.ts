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
 * Le minuteur de tour protège ceux qui attendent.
 *
 * Seul face à des robots, personne n'attend : jouer à la place du joueur parce
 * qu'il lit les règles ou répond à la porte ne sert à rien ni à personne.
 */
const TURN = 250;
const GRACE = 100;

describe('minuteur de tour en direct', () => {
  let bench: Bench;
  let alice: BenchPlayer;
  let code: string;

  const state = () => bench.room(code).state;
  const deadlineSeenBy = (player: BenchPlayer) => player.view().turnDeadline ?? null;
  const comeBack = async (pseudo: string) => {
    const player = await bench.player(pseudo);
    ok(await player.emit('room:join', { code }));
    return player;
  };

  beforeEach(async () => {
    bench = await startBench({ ...FAST, turnTimeoutMs: TURN, disconnectGraceMs: GRACE });
    alice = await bench.player('alice');
    ({ code } = ok(await alice.emit<{ code: string }>('room:create')));
  });
  afterEach(() => bench.stop());

  describe('un seul humain, des robots', () => {
    beforeEach(async () => {
      ok(await alice.emit('room:addBot'));
      ok(await alice.emit('room:addBot'));
      ok(await alice.emit('game:start'));
      giveTurnTo(bench.room(code), 'bot:1');
      bench.room(code).apply({ type: 'DEAL', playerId: 'bot:1', handSize: 5 });
      expect(pending(state())!.id).toBe(alice.id);
    });

    it('il a tout son temps', async () => {
      await wait(20);
      expect(deadlineSeenBy(alice)).toBeNull();
      const mine = describeState(state());
      await wait(2 * TURN);
      expect(describeState(state())).toBe(mine);
    });

    it('s’il s’en va, la table se tait et finit balayée', async () => {
      const mine = describeState(state());
      alice.leave();
      expect(await until(() => bench.room(code).connectedCount() === 0)).toBe(true);
      const { updatedAt } = bench.room(code);
      await wait(GRACE + 2 * TURN);
      expect(describeState(state())).toBe(mine);
      expect(bench.room(code).updatedAt).toBe(updatedAt);

      bench.rooms.sweep(updatedAt + 31 * 60_000);
      expect(bench.rooms.get(code)).toBeUndefined();
    });

    it('en pause, un robot joue ; de retour, son tour l’attend de nouveau', async () => {
      ok(await alice.emit('game:away', { away: true }));
      await alice.nextView((v) => v.round!.turnsPlayed >= 3 || v.phase !== 'playing');
      ok(await alice.emit('game:away', { away: false }));
      expect(await until(() => pending(state())?.id === alice.id || state().phase === 'round-scoring')).toBe(true);
      const mine = describeState(state());
      await wait(2 * TURN);
      expect(describeState(state())).toBe(mine);
    });
  });

  describe('deux humains', () => {
    let bob: BenchPlayer;

    beforeEach(async () => {
      bob = await comeBack('bob');
      ok(await alice.emit('room:addBot'));
      ok(await alice.emit('game:start'));
      giveTurnTo(bench.room(code), 'bot:0');
      bench.room(code).apply({ type: 'DEAL', playerId: 'bot:0', handSize: 5 });
      expect(pending(state())!.id).toBe(alice.id);
      await alice.nextView((v) => v.phase === 'playing');
    });

    it('un tour qui traîne se joue tout seul', async () => {
      expect(deadlineSeenBy(alice)).not.toBeNull();
      await bob.nextView((v) => v.round?.turnStep === 'draw' || v.round!.turnsPlayed > 0);
    });

    it('l’autre coupé pour de bon, plus rien ne presse ; revenu, le tour repart d’un délai entier', async () => {
      // Assez de temps pour que la grâce passe avant le minuteur.
      bob.leave();
      await alice.nextView((v) => v.turnDeadline == null, GRACE + 100);
      expect(pending(state())!.id).toBe(alice.id);
      const mine = describeState(state());
      await wait(2 * TURN);
      expect(describeState(state())).toBe(mine);

      const before = Date.now();
      const back = await comeBack('bob');
      const view = await back.nextView((v) => v.turnDeadline != null);
      expect(view.turnDeadline!).toBeGreaterThanOrEqual(before + TURN);
    });

    it('l’autre en pause ne presse personne, et recommence à presser en revenant', async () => {
      ok(await bob.emit('game:away', { away: true }));
      expect((await alice.nextView((v) => v.players.some((p) => p.away))).turnDeadline).toBeNull();
      const mine = describeState(state());
      await wait(2 * TURN);
      expect(describeState(state())).toBe(mine);

      ok(await bob.emit('game:away', { away: false }));
      expect((await alice.nextView((v) => v.players.every((p) => !p.away))).turnDeadline).not.toBeNull();
    });

    it('l’autre parti pour de bon, celui qui reste est seul', async () => {
      ok(await bob.emit('room:forfeit'));
      expect((await alice.nextView((v) => v.players.some((p) => p.forfeited))).turnDeadline).toBeNull();
      const mine = describeState(state());
      await wait(2 * TURN);
      expect(describeState(state())).toBe(mine);
    });
  });
});
