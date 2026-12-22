import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAST, giveTurnTo, ok, startBench, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * Quitter la table qu'on a voulu quitter, ou aucune.
 *
 * Un geste fait hors ligne attend dans le tampon du client, et part à la
 * reconnexion **avant** que l'onglet n'ait redemandé sa table. Le serveur
 * prenait alors la première venue : on pouvait abandonner une partie en croyant
 * en quitter une autre, sans message et sans retour possible.
 */
describe('un onglet qui n’a pas encore dit quelle table il regarde', () => {
  let bench: Bench;
  let first: string;
  let second: string;

  /** Alice est à deux tables, chacune en cours de partie. */
  const table = async (alice: BenchPlayer, guest: string): Promise<string> => {
    const { code } = ok(await alice.emit<{ code: string }>('room:create'));
    ok(await (await bench.player(guest)).emit('room:join', { code }));
    ok(await alice.emit('room:addBot'));
    ok(await alice.emit('game:start'));
    return code;
  };
  const seat = (code: string, id = 'u_alice') => bench.room(code).state.players.find((p) => p.id === id);
  const refused = { ok: false, error: { code: 'NOT_IN_ROOM' } };

  beforeEach(async () => {
    bench = await startBench({ ...FAST, botDelayMs: 60_000, restoreSpreadMs: 0 });
    const alice = await bench.player('alice');
    first = await table(alice, 'bob');
    second = await table(alice, 'cleo');
    bench.restart();
  });
  afterEach(() => bench.stop());

  it('n’abandonne aucune partie au hasard', async () => {
    const alice = await bench.player('alice');
    // La forme des clients déjà installés : pas de code, juste l'accusé.
    expect(await alice.emit('room:forfeit')).toMatchObject(refused);
    expect(await alice.emit('room:leave')).toMatchObject(refused);
    expect(seat(first)!.forfeited).toBeFalsy();
    expect(seat(second)!.forfeited).toBeFalsy();

    // Et le geste refait depuis la table marche comme avant.
    ok(await alice.emit('room:join', { code: second }));
    ok(await alice.emit('room:forfeit'));
    expect(seat(second)!.forfeited).toBe(true);
    expect(seat(first)!.forfeited).toBeFalsy();
  });

  it('abandonne la table nommée, même sans l’avoir rouverte', async () => {
    const alice = await bench.player('alice');
    ok(await alice.emit('room:forfeit', { code: second.toLowerCase() }));
    expect(seat(second)!.forfeited).toBe(true);
    expect(seat(first)!.forfeited).toBeFalsy();
  });

  it('nommer une autre table ne fait pas perdre celle qu’on regarde', async () => {
    const alice = await bench.player('alice');
    ok(await alice.emit('room:join', { code: first }));
    ok(await alice.emit('room:leave', { code: second }));
    // Le prochain abandon vise toujours la première.
    ok(await alice.emit('room:forfeit'));
    expect(seat(first)!.forfeited).toBe(true);
    expect(seat(second)!.forfeited).toBeFalsy();
  });

  it('refuse un code qui ne désigne rien, et une table où l’on n’est pas', async () => {
    const dan = await bench.player('dan');
    expect(await dan.emit('room:forfeit', { code: first })).toMatchObject(refused);
    expect(await dan.emit('room:forfeit', { code: 'ZZZZ' })).toMatchObject({ error: { code: 'ROOM_NOT_FOUND' } });
    expect(await dan.emit('room:forfeit', { code: 42 })).toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });

  it('la table regardée a fermé : l’abandon ne se reporte pas sur l’autre', async () => {
    const alice = await bench.player('alice');
    ok(await alice.emit('room:join', { code: second }));
    alice.leave();
    const back = await bench.player('alice');
    ok(await back.emit('room:join', { code: second }));
    // Le balayage a fermé la deuxième pendant que l'onglet la montrait encore.
    (bench.rooms as unknown as { rooms: Map<string, unknown> }).rooms.delete(second);
    expect(await back.emit('room:forfeit')).toMatchObject(refused);
    expect(await back.emit('game:away', { away: true })).toMatchObject(refused);
    expect(seat(first)).toMatchObject({ away: false });
    expect(seat(first)!.forfeited).toBeFalsy();
  });

  it('un coup sans table n’est joué que s’il n’y a pas de doute', async () => {
    const alice = await bench.player('alice');
    expect(await alice.emit('game:away', { away: true })).toMatchObject(refused);
    expect(seat(first)!.away).toBe(false);

    // Une seule table : c'est forcément elle, comme pour les clients d'avant.
    const bob = await bench.player('bob');
    ok(await bob.emit('game:away', { away: true }));
    expect(seat(first, 'u_bob')!.away).toBe(true);

    // L'annonce coûte trente points si elle échoue : jamais de devinette.
    giveTurnTo(bench.room(first), 'u_bob');
    expect(await bob.emit('game:zap')).toMatchObject(refused);
  });
});
