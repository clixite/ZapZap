import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OpenTable } from '@zapzap/shared';
import { FAST, ok, startBench, until, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * Les tables proposées aux inconnus, et celles qu'on ne garde pas.
 *
 * Une table ouverte est une promesse : quelqu'un y est, et la partie peut
 * commencer. Un salon sans personne n'est qu'un code de moins pour les autres.
 */
let bench: Bench;
beforeEach(async () => void (bench = await startBench({ ...FAST, disconnectGraceMs: 60_000 })));
afterEach(() => bench.stop());

const openTo = async (player: BenchPlayer) => ok(await player.emit<{ tables: OpenTable[] }>('room:openTables')).tables;

async function publicTable(player: BenchPlayer): Promise<string> {
  const { code } = ok(await player.emit<{ code: string }>('room:create'));
  ok(await player.emit('room:setVisibility', { visibility: 'public' }));
  return code;
}

describe('une table n’est proposée que si quelqu’un y est', () => {
  it('ni quand son hôte vient de se couper, ni avant qu’il ne revienne', async () => {
    const alice = await bench.player('alice');
    const visitor = await bench.player('visiteur');
    const code = await publicTable(alice);
    expect(await openTo(visitor)).toHaveLength(1);

    alice.leave();
    expect(await until(() => !bench.room(code).state.players[0]!.connected)).toBe(true);
    // Sa place l'attend encore ; un inconnu, lui, n'a rien à y faire.
    expect(await openTo(visitor)).toEqual([]);

    const back = await bench.player('alice');
    ok(await back.emit('room:join', { code }));
    expect((await openTo(visitor)).map((t) => t.code)).toEqual([code]);
  });

  it('ni au redémarrage : « partie rapide » n’assoit personne face à un fantôme', async () => {
    const alice = await bench.player('alice');
    const code = await publicTable(alice);
    alice.leave();
    bench.restart();

    const visitor = await bench.player('visiteur');
    expect(await openTo(visitor)).toEqual([]);
    const { created } = ok(await visitor.emit<{ created: boolean }>('room:quickMatch'));
    expect(created).toBe(true);
    // Le salon n'est pas perdu pour autant : son hôte le retrouve.
    expect(bench.room(code).state.players.map((p) => p.id)).toEqual([alice.id]);
  });
});
