import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActiveGame } from '@zapzap/shared';
import { expectOk, join, startServer, type TestPlayer, type TestServer } from './support/server';

let server: TestServer;

beforeEach(async () => {
  server = await startServer();
});

afterEach(async () => {
  await server.stop();
});

describe('quitter définitivement', () => {
  async function games(player: TestPlayer): Promise<ActiveGame[]> {
    const res = await fetch(`${server.url}/api/me/games`, { headers: { authorization: `Bearer ${player.token}` } });
    return ((await res.json()) as { games: ActiveGame[] }).games;
  }

  it('retire la partie de « mes parties en cours »', async () => {
    const alice = await join(server, 'alice');
    const { code } = expectOk(await alice.emit<{ code: string }>('room:create'));
    expectOk(await alice.emit('room:setPace', { pace: 'async' }));
    for (let i = 0; i < 2; i++) expectOk(await alice.emit('room:addBot'));
    expectOk(await alice.emit('game:start'));
    expect((await games(alice)).map((g) => g.code)).toEqual([code]);

    expectOk(await alice.emit('room:forfeit'));
    expect(await games(alice)).toEqual([]);
  });

  it('libère la place comptée dans le plafond de parties simultanées', async () => {
    const alice = await join(server, 'alice');
    for (let i = 0; i < 6; i++) {
      expectOk(await alice.emit('room:create'));
      expectOk(await alice.emit('room:setPace', { pace: 'async' }));
      for (let bot = 0; bot < 2; bot++) expectOk(await alice.emit('room:addBot'));
      expectOk(await alice.emit('game:start'));
      expectOk(await alice.emit('room:forfeit'));
      // Le plafond de débit, lui, n'est pas le sujet : on laisse passer les gestes.
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  });
});
