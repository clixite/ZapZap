import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LeaderboardRow } from '@zapzap/shared';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { recordGameOver } from '../src/rooms/recordGameOver';
import { decodeState, encodeState } from '../src/rooms/savedState';
import { jpeg } from './helpers/jpeg';
import { expectOk, join, startServer, type TestPlayer, type TestServer } from './support/server';

/**
 * La photo d'un joueur ne va pas chez des inconnus.
 *
 * Ce qui est vérifié n'est pas ce que l'écran montre, mais ce qui arrive : une
 * adresse de photo envoyée puis cachée se lit dans l'onglet réseau.
 */

let server: TestServer;

beforeEach(async () => {
  server = await startServer();
});

afterEach(async () => {
  await server.stop();
});

let shade = 0;

async function withPhoto(pseudo: string): Promise<TestPlayer> {
  const player = await join(server, pseudo);
  server.users.updatePhoto(player.id, jpeg(++shade));
  return player;
}

/** Tout ce qu'un joueur a reçu jusqu'ici, à plat. */
const heard = (player: TestPlayer) => JSON.stringify(player.received);
const photosSeenBy = (player: TestPlayer) => player.view().players.map((p) => Boolean(p.photo));
const PHOTO = '/api/photo/';

async function open(host: TestPlayer): Promise<string> {
  const { code } = expectOk(await host.emit<{ code: string }>('room:create'));
  expectOk(await host.emit('room:setVisibility', { visibility: 'public' }));
  return code;
}

describe('à une table ouverte à tous', () => {
  it('aucune photo ne part, à personne', async () => {
    const [alice, bob] = [await withPhoto('alice'), await withPhoto('bob')];
    const { code } = expectOk(await alice.emit<{ code: string }>('room:quickMatch'));
    expectOk(await bob.emit('room:quickMatch'));
    expect(server.rooms.get(code)!.state.players).toHaveLength(2);
    expectOk(await alice.emit('game:start'));
    await bob.nextView((view) => view.phase === 'dealing');

    expect(heard(bob)).not.toContain(PHOTO);
    // Son propre siège non plus : elle s'y voit comme les autres la voient.
    expect(photosSeenBy(alice)).toEqual([false, false]);
    expect(bob.view().players.map((p) => p.avatar)).toEqual(['⚡', '⚡']);
  });

  it('changer de photo en pleine partie ne la montre pas davantage', async () => {
    const [alice, bob] = [await withPhoto('alice'), await withPhoto('bob')];
    expectOk(await bob.emit('room:join', { code: await open(alice) }));
    server.users.updatePhoto(alice.id, jpeg(200));
    server.rooms.profileChanged(server.users.get(alice.id)!);
    expectOk(await bob.emit('room:openTables'));
    expect(heard(bob)).not.toContain(PHOTO);
  });

  it('la refermer ne montre pas ceux qui s’y sont assis en inconnus', async () => {
    const [alice, bob] = [await withPhoto('alice'), await withPhoto('bob')];
    expectOk(await bob.emit('room:join', { code: await open(alice) }));
    alice.received.length = 0;
    expectOk(await alice.emit('room:setVisibility', { visibility: 'private' }));
    await bob.nextView((view) => view.visibility === 'private');
    expect(heard(alice)).not.toContain(PHOTO);
    expect(heard(bob)).not.toContain(PHOTO);
  });

  it('la revanche réunit les mêmes inconnus, sur une table neuve', async () => {
    const [alice, bob] = [await withPhoto('alice'), await withPhoto('bob')];
    const first = await open(alice);
    expectOk(await bob.emit('room:join', { code: first }));
    server.rooms.get(first)!.state.phase = 'game-over';
    alice.received.length = 0;
    const { code } = expectOk(await alice.emit<{ code: string }>('room:rematch'));
    expectOk(await bob.emit('room:join', { code }));
    const view = await alice.nextView((v) => v.code === code && v.players.length === 2);
    expect(view.players.map((p) => p.photo ?? null)).toEqual([null, null]);
    expect(heard(alice)).not.toContain(PHOTO);
    expect(heard(bob)).not.toContain(PHOTO);
  });

  it('un redémarrage ne l’oublie pas', async () => {
    const [alice, bob] = [await withPhoto('alice'), await withPhoto('bob')];
    const code = await open(alice);
    expectOk(await bob.emit('room:join', { code }));
    expectOk(await alice.emit('room:setVisibility', { visibility: 'private' }));
    expect(decodeState(encodeState(server.rooms.get(code)!.state)).strangers).toBe(true);
  });
});

describe('à une table sur invitation', () => {
  it('chacun voit la photo des autres, comme avant', async () => {
    const [alice, bob] = [await withPhoto('alice'), await withPhoto('bob')];
    const { code } = expectOk(await alice.emit<{ code: string }>('room:create'));
    expectOk(await bob.emit('room:join', { code }));
    expect(photosSeenBy(bob)).toEqual([true, true]);
    await alice.nextView((view) => view.players.length === 2);
    expect(photosSeenBy(alice)).toEqual([true, true]);
  });

  it('l’hôte qui l’a ouverte puis refermée sans que personne ne vienne la retrouve telle quelle', async () => {
    const [alice, bob] = [await withPhoto('alice'), await withPhoto('bob')];
    const code = await open(alice);
    expectOk(await alice.emit('room:addBot'));
    expectOk(await alice.emit('room:setVisibility', { visibility: 'private' }));
    expectOk(await bob.emit('room:join', { code }));
    expect(bob.view().players.filter((p) => p.photo)).toHaveLength(2);
  });
});

describe('au classement', () => {
  let db: Db;
  let users: UsersRepo;

  beforeEach(() => {
    db = openDatabase(':memory:');
    users = new UsersRepo(db);
    for (const id of ['u_a', 'u_b']) {
      users.create(id, id, '⚡');
      users.updatePhoto(id, jpeg(++shade));
    }
  });

  afterEach(() => db.close());

  const play = (seed: string, extra: object): void => {
    const players = ['u_a', 'u_b'].map((id, i) => ({ id, pseudo: id, avatar: '⚡', totalScore: i, finishRank: i + 1 }));
    const state = { code: 'KRTL', createdAt: 1, seed, visibility: 'private', players, ...extra };
    recordGameOver(users, { state, zapStats: {}, bestRounds: {} } as unknown as Parameters<typeof recordGameOver>[1]);
  };
  const shown = () => users.getLeaderboard('u_a').map((row: LeaderboardRow) => [row.userId, Boolean(row.photo)]);

  it('un inconnu croisé à une table ouverte n’y montre pas sa photo', () => {
    play('1', { visibility: 'public' });
    play('2', { strangers: true });
    expect(shown()).toEqual([
      ['u_a', true],
      ['u_b', false],
    ]);
  });

  it('une partie d’avant ne dit pas ce qu’était sa table : elle ne retire de photo à personne', () => {
    play('1', { visibility: 'public' });
    db.exec('UPDATE game_history SET strangers = NULL');
    expect(shown()).toEqual([
      ['u_a', true],
      ['u_b', true],
    ]);
  });

  it('une partie sur invitation suffit pour la montrer', () => {
    play('1', { visibility: 'public' });
    play('2', {});
    expect(shown()).toEqual([
      ['u_a', true],
      ['u_b', true],
    ]);
  });
});
