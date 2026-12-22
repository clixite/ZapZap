import { afterEach, describe, expect, it } from 'vitest';
import { expectOk, join, startServer, type TestServer } from './support/server';

let server: TestServer;

afterEach(async () => {
  await server.stop();
});

describe('l’hôte en pause', () => {
  it('peut tourner la page du décompte lui-même, et la partie continue', async () => {
    // Un délai bien plus long que le test : s'il compte, la table ne repart pas.
    server = await startServer({ scoringAutoAdvanceMs: 60_000 });
    const alice = await join(server, 'alice');
    expectOk(await alice.emit('room:create'));
    for (let i = 0; i < 3; i++) expectOk(await alice.emit('room:addBot'));
    expectOk(await alice.emit('game:away', { away: true }));
    expectOk(await alice.emit('game:start'));

    const first = await alice.nextView((v) => v.phase === 'round-scoring');
    expectOk(await alice.emit('game:nextRound'));
    const second = await alice.nextView((v) => v.roundIndex > first.roundIndex && v.phase === 'round-scoring');
    expect(second.round!.turnsPlayed).toBeGreaterThan(0);
  });
});
