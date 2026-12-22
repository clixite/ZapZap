import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransientEvent } from '@zapzap/shared';
import { bringToScoring, FAST, ok, pending, startBench, startWith, until, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * Tout coup s'annonce, d'où qu'il vienne.
 *
 * Les annonces et les animations ne vivent que de ces événements. Les coups
 * joués par le minuteur et par le secours n'en émettaient aucun : la table
 * voyait une carte apparaître sans savoir de qui elle venait.
 */
const MOVES = ['dealt', 'discarded', 'drew-stock', 'drew-discard', 'zap-called'];

describe('annonce des coups', () => {
  let bench: Bench;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let code: string;

  const moves = (player: BenchPlayer) => player.events.filter((e) => MOVES.includes(e.type));
  const setup = async (options: Parameters<typeof startBench>[0], bots = 0) => {
    bench = await startBench({ ...FAST, ...options });
    alice = await bench.player('alice');
    bob = await bench.player('bob');
    ({ code } = ok(await alice.emit<{ code: string }>('room:create')));
    ok(await bob.emit('room:join', { code }));
    for (let i = 0; i < bots; i++) ok(await alice.emit('room:addBot'));
  };
  const start = async (dealer: BenchPlayer) => {
    startWith(bench.room(code), dealer.id);
    await bob.nextView((v) => v.phase === 'dealing');
  };
  /** Ce que Bob reçoit, dans l'ordre : les vues et les événements mêlés. */
  const watch = () => {
    const seen: string[] = [];
    bob.socket.on('game:view', () => seen.push('vue'));
    bob.socket.on('game:event', (e: TransientEvent) => seen.push(e.type));
    return seen;
  };
  afterEach(() => bench.stop());

  it('un tour expiré s’annonce comme un tour joué', async () => {
    await setup({ turnTimeoutMs: 80 });
    startWith(bench.room(code), alice.id);
    // Du même élan : sa propre donne ne doit pas avoir le temps d'expirer.
    expect(bench.room(code).apply({ type: 'DEAL', playerId: alice.id, handSize: 5 }).ok).toBe(true);
    // Personne ne touche à rien : la défausse puis la pioche de Bob se jouent d'office.
    expect(await until(() => moves(alice).length >= 3)).toBe(true);
    const [deal, discard, draw] = moves(alice);
    expect(deal).toEqual({ type: 'dealt', dealerId: alice.id, handSize: 5 });
    expect(discard).toMatchObject({ type: 'discarded', playerId: bob.id, combo: { cards: expect.any(Array) } });
    expect(draw).toEqual({ type: 'drew-stock', playerId: bob.id });
  });

  it('une donne expirée s’annonce aussi', async () => {
    await setup({ turnTimeoutMs: 80 });
    await start(alice);
    expect(await until(() => moves(alice).length >= 1)).toBe(true);
    expect(moves(alice)[0].type).toBe('dealt');
  });

  it('le coup de secours d’un robot s’annonce', async () => {
    await setup({ botDelayMs: 5 }, 1);
    const room = bench.room(code);
    // Le robot ne trouve rien : la table joue le coup par défaut à sa place.
    vi.spyOn(room as unknown as { playBotTurn: () => void }, 'playBotTurn').mockImplementation(() => {});
    await start(bob);
    // Sans attendre de réponse : le robot aurait déjà joué quand elle arrive.
    expect(room.apply({ type: 'DEAL', playerId: bob.id, handSize: 5 }).ok).toBe(true);
    expect(pending(room.state)!.id).toBe('bot:0');
    expect(await until(() => moves(alice).length >= 3)).toBe(true);
    expect(moves(alice).slice(1).map((e) => [e.type, 'playerId' in e && e.playerId])).toEqual([
      ['discarded', 'bot:0'],
      ['drew-stock', 'bot:0'],
    ]);
  });

  it('un coup humain s’annonce une seule fois, après la vue qui le montre', async () => {
    await setup({});
    const room = bench.room(code);
    await start(bob);
    const seen = watch();
    const step = async (player: BenchPlayer, event: string, payload?: unknown) => {
      seen.length = 0;
      ok(await player.emit(event, payload));
      await until(() => seen.length >= 2);
      return [...seen];
    };

    expect(await step(bob, 'game:deal', { handSize: 5 })).toEqual(['vue', 'dealt']);
    const card = room.state.round!.hands[alice.id][0];
    const id = `${card.suit}${card.rank}`;
    expect(await step(alice, 'game:discard', { cardIds: [id] })).toEqual(['vue', 'discarded']);
    expect(await step(alice, 'game:draw', { source: 'stock' })).toEqual(['vue', 'drew-stock']);

    // Bob ramasse la carte d'Alice : l'événement dit laquelle.
    const mine = room.state.round!.hands[bob.id][0];
    await step(bob, 'game:discard', { cardIds: [`${mine.suit}${mine.rank}`] });
    expect(await step(bob, 'game:draw', { source: 'discard', cardId: id })).toEqual(['vue', 'drew-discard']);
    expect(moves(alice).at(-1)).toEqual({ type: 'drew-discard', playerId: bob.id, card });
  });

  it('un robot s’annonce une seule fois, après la vue', async () => {
    await setup({ botDelayMs: 5 }, 1);
    await start(bob);
    const seen = watch();
    ok(await bob.emit('game:deal', { handSize: 7 }));
    await bob.nextView((v) => v.round?.turnsPlayed === 1);
    await until(() => seen.length >= 6);
    expect(seen.slice(0, 5)).toEqual(['vue', 'dealt', 'vue', 'discarded', 'vue']);
    expect(seen[5]).toMatch(/^drew-/);
  });

  it('une annonce ZapZap dit si elle est réussie', async () => {
    await setup({});
    await start(alice);
    bringToScoring(bench.room(code));
    await until(() => moves(bob).some((e) => e.type === 'zap-called'));
    expect(moves(bob).filter((e) => e.type === 'zap-called')).toEqual([
      { type: 'zap-called', playerId: expect.any(String), success: true },
    ]);
  });
});
