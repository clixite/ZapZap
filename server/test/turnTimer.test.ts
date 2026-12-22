import { afterEach, describe, expect, it } from 'vitest';
import { awaitedId, expectOk, seat, startServer, type TestServer } from './support/server';

/**
 * Le tour de celui qui ne joue pas.
 *
 * En direct, un joueur absent ne doit jamais immobiliser les autres ; en
 * « chacun son heure », personne ne doit jamais jouer à sa place. Les deux
 * promesses tiennent au même minuteur, donc se vérifient ensemble.
 */

const TIMEOUT_MS = 40;
let server: TestServer;

afterEach(async () => {
  await server.stop();
});

describe('en direct', () => {
  it('la table avance alors que personne ne touche son écran', async () => {
    server = await startServer({ turnTimeoutMs: TIMEOUT_MS });
    const { players, room } = await seat(server, 'alice', 'bob');
    expectOk(await players[0].emit('game:start'));

    // Personne ne donne, personne ne pose, personne ne pioche : la table fait
    // tout de même un tour complet, et les deux joueurs le voient.
    for (const p of players) {
      const view = await p.nextView((v) => (v.round?.turnsPlayed ?? 0) >= 2);
      expect(view.phase).toBe('playing');
    }
    const authors = room.state.round!.log.flatMap((e) => (e.type === 'discard' ? [e.playerId] : []));
    expect(new Set(authors)).toEqual(new Set(players.map((p) => p.id)));
  });

  it('l’échéance est annoncée avant de tomber', async () => {
    server = await startServer({ turnTimeoutMs: 30_000 });
    const { players } = await seat(server, 'alice', 'bob');
    const before = Date.now();
    expectOk(await players[0].emit('game:start'));
    for (const p of players) {
      const { turnDeadline } = await p.nextView((v) => v.phase === 'dealing');
      expect(turnDeadline).toBeGreaterThanOrEqual(before + 30_000);
      expect(turnDeadline).toBeLessThanOrEqual(Date.now() + 30_000);
    }
  });

  it('n’annonce jamais à la place du joueur, même avec la main pour', async () => {
    server = await startServer({ turnTimeoutMs: TIMEOUT_MS });
    const { players, room } = await seat(server, 'alice', 'bob');
    expectOk(await players[0].emit('game:start'));
    await players[0].nextView((v) => v.phase === 'playing');
    const current = awaitedId(room.state);
    const { turnsPlayed } = room.state.round!;
    room.state.round!.hands[current] = [{ suit: 'S', rank: 1 }, { suit: 'H', rank: 1 }];

    await players[0].nextView((v) => (v.round?.turnsPlayed ?? 0) > turnsPlayed);
    // Une annonce est un pari à trente points : elle appartient au joueur.
    expect(room.state.round!.log.some((e) => e.type === 'zap')).toBe(false);
    expect(room.state.round!.log.some((e) => e.type === 'discard' && e.playerId === current)).toBe(true);
  });
});

describe('chacun son heure', () => {
  it('attend celui dont c’est le tour, sans jamais jouer pour lui', async () => {
    server = await startServer({ turnTimeoutMs: TIMEOUT_MS });
    const { players, room } = await seat(server, 'alice', 'bob');
    expectOk(await players[0].emit('room:setPace', { pace: 'async' }));
    expectOk(await players[0].emit('game:start'));
    expect((await players[0].nextView((v) => v.phase === 'dealing')).turnDeadline).toBeNull();

    await new Promise((r) => setTimeout(r, TIMEOUT_MS * 5));
    expect(room.state.phase).toBe('dealing');

    const dealer = players.find((p) => p.id === awaitedId(room.state))!;
    expectOk(await dealer.emit('game:deal', { handSize: 5 }));
    await new Promise((r) => setTimeout(r, TIMEOUT_MS * 5));
    expect(room.state.round!.turnsPlayed).toBe(0);
    expect(room.state.round!.turnStep).toBe('discard');
  });
});
