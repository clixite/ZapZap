import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bringToScoring, FAST, ok, startBench, until, wait, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * L'écran des scores ne dépend pas de la connexion de l'hôte.
 *
 * En direct, l'hôte seul lance la manche suivante. Un hôte en pause était déjà
 * relayé ; un hôte coupé — un appel, un tunnel, une batterie vide — ne l'était
 * pas, et la table entière restait devant les scores.
 */
describe('décompte en direct, hôte coupé', () => {
  let bench: Bench;
  let host: BenchPlayer;
  let guest: BenchPlayer;
  let code: string;

  beforeEach(async () => {
    bench = await startBench({ ...FAST, scoringAutoAdvanceMs: 150, disconnectGraceMs: 5_000 });
    host = await bench.player('alice');
    guest = await bench.player('bob');
    ({ code } = ok(await host.emit<{ code: string }>('room:create')));
    ok(await guest.emit('room:join', { code }));
    ok(await host.emit('game:start'));
    bringToScoring(bench.room(code));
    await guest.nextView((v) => v.phase === 'round-scoring');
  });
  afterEach(() => bench.stop());

  it('ouvre la manche suivante à sa place', async () => {
    host.leave();
    const next = await guest.nextView((v) => v.phase === 'dealing', 1_500);
    expect(next.roundIndex).toBe(1);
  });

  it('lui laisse la main s’il revient avant l’échéance', async () => {
    host.leave();
    expect(await until(() => !bench.room(code).state.players[0].connected)).toBe(true);
    const back = await bench.player('alice');
    ok(await back.emit('room:join', { code }));

    await wait(300);
    expect(bench.room(code).state.phase).toBe('round-scoring');
    ok(await back.emit('game:nextRound'));
    expect(bench.room(code).state.phase).toBe('dealing');
  });

  it('n’enchaîne pas quand il n’y a plus personne pour lire les scores', async () => {
    guest.leave();
    host.leave();
    expect(await until(() => bench.room(code).state.players.every((p) => !p.connected))).toBe(true);
    await wait(300);
    expect(bench.room(code).state.phase).toBe('round-scoring');

    // Le premier revenu relance la table, même si ce n'est pas l'hôte.
    const back = await bench.player('bob');
    ok(await back.emit('room:join', { code }));
    const next = await back.nextView((v) => v.phase === 'dealing', 1_500);
    expect(next.roundIndex).toBe(1);
  });
});
