import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProtocolError } from '@zapzap/shared';
import { runAdminCommand } from '../src/admin';
import { sweepStale } from '../src/db/housekeeping';
import { awaitedId, expectOk, join, refusal, seat, startServer, type TestPlayer, type TestServer } from './support/server';

/** Écarté des tables ouvertes à tous : plus d'inconnus pour un temps, et toujours ses amis. */

const DAY = 24 * 60 * 60_000;
let server: TestServer;

const run = (...args: string[]) =>
  runAdminCommand(args, {
    users: server.users,
    rooms: server.rooms,
    push: { hasSubscription: () => true },
    publicUrl: 'https://jeu.test',
  });
const until = (id: string) => server.users.moderation.pausedUntil(id);
const refused = async (player: TestPlayer, event: string, payload?: unknown) => {
  const ack = await player.emit(event, payload);
  return ack.ok ? null : (ack.error as ProtocolError);
};
const closedTo = (player: TestPlayer) =>
  player.received.filter(({ event }) => event === 'room:closed').map(({ payload }) => payload);
/** Tout ce que le serveur avait à lui dire est arrivé. */
const settled = (player: TestPlayer) => player.emit('room:openTables');

beforeEach(async () => {
  for (const level of ['warn', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  server = await startServer();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.stop();
});

describe('un joueur écarté', () => {
  it('ne rejoint ni n’ouvre une table ouverte à tous, et chaque refus dit jusqu’à quand', async () => {
    const [alice, bob] = [await join(server, 'alice'), await join(server, 'bob')];
    const { code: open } = expectOk(await alice.emit<{ code: string }>('room:quickMatch'));
    run('ecarter', 'u_bob');
    const no = { code: 'OPEN_TABLES_PAUSED', until: until('u_bob') };
    expect(no.until! - Date.now()).toBeGreaterThan(7 * DAY - 60_000);

    expect(await refused(bob, 'room:quickMatch')).toMatchObject(no);
    expect(await refused(bob, 'room:join', { code: open })).toMatchObject(no);
    expectOk(await bob.emit('room:create'));
    expect(await refused(bob, 'room:setVisibility', { visibility: 'public' })).toMatchObject(no);
    expect(server.rooms.openTables().map(({ code }) => code)).toEqual([open]);
    expect(server.rooms.get(open)!.isMember('u_bob')).toBe(false);
    // Personne d'autre n'est concerné.
    expectOk(await alice.emit('room:setVisibility', { visibility: 'public' }));
  });

  it('joue sur invitation, chez les autres comme chez lui', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    const carl = await join(server, 'carl');
    run('ecarter', 'u_bob');
    run('ecarter', 'u_carl');
    expectOk(await carl.emit('room:join', { code: room.code }));
    expect(room.state.players).toHaveLength(3);
    expectOk(await players[1].emit('room:leave', { code: room.code }));
    const { code } = expectOk(await players[1].emit<{ code: string }>('room:create'));
    expectOk(await carl.emit('room:join', { code }));
    expectOk(await players[1].emit('game:start'));
  });

  it('finit la partie commencée, y revient après une coupure, mais ne la recommence pas', async () => {
    const [alice, bob] = [await join(server, 'alice'), await join(server, 'bob')];
    const { code } = expectOk(await alice.emit<{ code: string }>('room:quickMatch'));
    expectOk(await bob.emit('room:join', { code }));
    expectOk(await alice.emit('game:start'));
    const room = server.rooms.get(code)!;
    run('ecarter', 'u_bob');
    await settled(bob);
    expect(closedTo(bob)).toEqual([]);

    expectOk(await bob.emit('room:join', { code }));
    if (awaitedId(room.state) === 'u_alice') expectOk(await alice.emit('game:deal', { handSize: 3 }));
    else expectOk(await bob.emit('game:deal', { handSize: 3 }));

    expectOk(await alice.emit('room:forfeit', { code }));
    expect(room.state.phase).toBe('game-over');
    expect(refusal(await bob.emit('room:rematch'))).toBe('OPEN_TABLES_PAUSED');
    // Alice, elle, la recommence : il n'y entre pas à sa suite.
    expectOk(await alice.emit('room:join', { code }));
    const { code: next } = expectOk(await alice.emit<{ code: string }>('room:rematch'));
    expect(refusal(await bob.emit('room:join', { code: next }))).toBe('OPEN_TABLES_PAUSED');
    expect(refusal(await bob.emit('room:rematch'))).toBe('OPEN_TABLES_PAUSED');
    expect(server.rooms.get(next)!.state.players.map((p) => p.id)).toEqual(['u_alice']);
  });

  it('quitte le salon ouvert où il attendait, en apprenant pourquoi ; son salon sur code ne bouge pas', async () => {
    const [bob, alice] = [await join(server, 'bob'), await join(server, 'alice')];
    const { code: open } = expectOk(await bob.emit<{ code: string }>('room:quickMatch'));
    expectOk(await alice.emit('room:join', { code: open }));
    const mine = await join(server, 'bob', { known: true });
    const { code: friends } = expectOk(await mine.emit<{ code: string }>('room:create'));

    expect(run('ecarter', 'u_bob', '3')).toMatch(/1 salon ouvert/);
    await settled(bob);
    expect(closedTo(bob)).toMatchObject([{ code: 'PAUSED', until: until('u_bob') }]);
    expect(server.rooms.get(open)!.state).toMatchObject({ hostId: 'u_alice', players: [{ id: 'u_alice' }] });
    expect(server.rooms.get(friends)!.isMember('u_bob')).toBe(true);
    expect(closedTo(mine)).toEqual([]);
  });

  it('seul dans son salon ouvert, le salon disparaît avec lui', async () => {
    const bob = await join(server, 'bob');
    const { code } = expectOk(await bob.emit<{ code: string }>('room:quickMatch'));
    run('ecarter', 'u_bob');
    expect(server.rooms.get(code)).toBeUndefined();
    await settled(bob);
    expect(closedTo(bob)).toMatchObject([{ code: 'PAUSED' }]);
  });

  it('assis chez un ami qui ouvre sa table à tous, il en sort au même moment', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    const [alice, bob, carl] = players;
    run('ecarter', 'u_bob');
    expect(room.isMember('u_bob')).toBe(true);
    // Celui qui n'est pas l'hôte n'ouvre rien : la réponse est la même pour tous.
    expect(refusal(await bob.emit('room:setVisibility', { visibility: 'public' }))).toBe('NOT_HOST');
    expectOk(await alice.emit('room:setVisibility', { visibility: 'public' }));
    expect(room.state.players.map((p) => p.id)).toEqual(['u_alice', 'u_carl']);
    await settled(bob);
    expect(closedTo(bob)).toMatchObject([{ code: 'PAUSED', until: until('u_bob') }]);
    await settled(carl);
    expect(closedTo(carl)).toEqual([]);
  });
});

describe('la fin', () => {
  it('à la date dite, tout se rouvre seul, et la ligne s’efface', async () => {
    const bob = await join(server, 'bob');
    run('ecarter', 'u_bob', '1');
    const end = until('u_bob')!;
    expect(server.users.moderation.pausedUntil('u_bob', end - 1)).toBe(end);
    expect(server.users.moderation.pausedUntil('u_bob', end)).toBeNull();
    server.db.prepare('UPDATE open_table_pauses SET until = ?').run(Date.now() - 1);
    expectOk(await bob.emit('room:quickMatch'));
    sweepStale(server.db, Date.now());
    expect(server.db.prepare('SELECT COUNT(*) FROM open_table_pauses').pluck().get()).toBe(0);
  });

  it('ou tout de suite, si l’éditeur le réintègre', async () => {
    const bob = await join(server, 'bob');
    run('ecarter', 'u_bob');
    expect(run('reintegrer', 'u_bob')).toContain('« bob »');
    expectOk(await bob.emit('room:quickMatch'));
    expect(() => run('reintegrer', 'u_bob')).toThrow('pas écarté');
  });

  it('un compte supprimé n’en laisse rien', () => {
    server.users.create('u_bob', 'bob', '⚡');
    run('ecarter', 'u_bob');
    server.users.deleteAccount('u_bob');
    expect(server.db.prepare('SELECT COUNT(*) FROM open_table_pauses').pluck().get()).toBe(0);
  });
});

describe('ce que l’éditeur lit et demande', () => {
  beforeEach(() => {
    for (const name of ['alice', 'bob']) server.users.create(`u_${name}`, name, '⚡');
  });
  const report = (code: string, reason: 'name' | 'behaviour' = 'behaviour') =>
    server.users.moderation.report({ reporterId: 'u_alice', reportedId: 'u_bob', pseudo: 'bob', photo: '', code, reason });

  it('la liste dit qui a déjà été signalé, et qui est écarté jusqu’à quand', () => {
    report('AAAA');
    expect(run('signalements')).not.toMatch(/déjà|écarté/);
    run('classer', 'u_bob');
    report('BBBB');
    report('CCCC', 'name');
    expect(run('signalements')).toMatch(/déjà 1 signalement traité/);

    // Comme `photo` et `pseudo`, la commande classe les signalements de son motif, et eux seuls.
    expect(run('ecarter', 'u_bob', '30')).toMatch(/1 signalement marqué traité/);
    const text = run('signalements');
    const day = new Date(until('u_bob')!).toISOString().slice(0, 10);
    expect(text).toMatch(new RegExp(`déjà 2 signalements traités.*écarté.*${day}`));

    run('classer', 'u_bob');
    // Plus rien à traiter, mais il faut encore de quoi le réintégrer.
    expect(run('signalements')).toMatch(new RegExp(`Aucun signalement.*« bob ».*u_bob.*${day}`, 's'));
  });

  it('refuse une durée qui n’en est pas une, sans rien changer', () => {
    for (const days of ['0', '-3', '1.5', 'demain', '366', '']) {
      expect(() => run('ecarter', 'u_bob', days), days).toThrow('de 1 à 365');
    }
    expect(() => run('ecarter', 'u_personne')).toThrow('Aucun joueur');
    expect(() => run('ecarter')).toThrow('ecarter <joueur>');
    expect(until('u_bob')).toBeNull();
  });

  it('une seconde fois remplace la date', () => {
    run('ecarter', 'u_bob', '30');
    run('ecarter', 'u_bob', '2');
    expect(until('u_bob')! - Date.now()).toBeLessThan(2 * DAY + 60_000);
  });
});
