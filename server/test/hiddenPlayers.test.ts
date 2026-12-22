import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActiveGame, ExpulsionNotice, GameHistoryEntry, HiddenPlayer, LeaderboardRow, OpenTable } from '@zapzap/shared';
import { HIDDEN_MAX } from '../src/db/moderation.repo';
import { recordGameOver } from '../src/rooms/recordGameOver';
import { jpeg } from './helpers/jpeg';
import { expectOk, join, refusal, seat, startServer, type TestPlayer, type TestServer } from './support/server';

/**
 * Masquer quelqu'un, c'est ne plus lire son nom — nulle part, et pour soi seul.
 *
 * Aux tables, l'application le renomme : la vue est commune et ne change pas.
 * Partout ailleurs, c'est le serveur qui retire le nom avant de l'envoyer.
 */

let server: TestServer;

beforeEach(async () => {
  server = await startServer({}, (room) => recordGameOver(server.users, room));
});
afterEach(() => server.stop());

const api = async <T,>(player: TestPlayer, path: string): Promise<T> =>
  (await fetch(`${server.url}${path}`, { headers: { authorization: `Bearer ${player.token}` } })).json() as Promise<T>;
const hiddenBy = async (player: TestPlayer) =>
  (await api<{ hidden: HiddenPlayer[] }>(player, '/api/me/hidden')).hidden.map((p) => p.id);
/** La liste dite à la connexion, et le rang de ce message parmi tous ceux reçus. */
const announced = (player: TestPlayer) => {
  const at = player.received.findIndex((packet) => packet.event === 'players:hidden');
  return { at, ids: (player.received[at]?.payload as { ids: string[] } | undefined)?.ids };
};

describe('masquer un joueur', () => {
  it('la table n’en apprend rien, et la vue ne change pas', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    const [alice, bob, carl] = players;
    const [before, packets] = [JSON.stringify(alice.view()), bob.received.length + carl.received.length];
    expectOk(await alice.emit('player:hide', { code: room.code, playerId: bob.id }));
    expect(bob.received.length + carl.received.length).toBe(packets);
    expect(JSON.stringify(alice.view())).toBe(before);
    expect(await hiddenBy(alice)).toEqual([bob.id]);
    expect(await hiddenBy(bob)).toEqual([]);
  });

  it('le compte s’en souvient sur un autre appareil, avant la première vue', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    expect(announced(players[0]).ids).toEqual([]);
    expectOk(await players[0].emit('player:hide', { code: room.code, playerId: 'u_bob' }));

    const phone = await join(server, 'alice', { known: true });
    expectOk(await phone.emit('room:join', { code: room.code }));
    expect(announced(phone).ids).toEqual(['u_bob']);
    expect(announced(phone).at).toBeLessThan(phone.received.findIndex((packet) => packet.event === 'game:view'));
  });

  it('on revient dessus sans recroiser la personne', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    const [alice, bob] = players;
    expectOk(await alice.emit('player:hide', { code: room.code, playerId: bob.id }));
    expectOk(await bob.emit('room:leave', { code: room.code }));
    expect((await api<{ hidden: HiddenPlayer[] }>(alice, '/api/me/hidden')).hidden).toEqual([
      { id: 'u_bob', pseudo: 'bob', avatar: '⚡' },
    ]);
    expectOk(await alice.emit('player:unhide', { playerId: bob.id }));
    expect(await hiddenBy(alice)).toEqual([]);
    // Deux fois de suite, ou quelqu'un qui n'y est pas : rien à dire.
    expectOk(await alice.emit('player:unhide', { playerId: bob.id }));
  });

  it('seulement quelqu’un de la table, ni soi-même ni un robot', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    const [alice] = players;
    const stranger = await join(server, 'zoe');
    expectOk(await alice.emit('room:addBot'));
    const bot = room.state.players[2]!.id;
    const hide = async (playerId: unknown, code: unknown = room.code) =>
      refusal(await alice.emit('player:hide', { code, playerId }));

    expect(await hide(stranger.id)).toBe('PLAYER_NOT_FOUND');
    expect(await hide(alice.id)).toBe('INVALID_PAYLOAD');
    expect(await hide(bot)).toBe('INVALID_PAYLOAD');
    expect(await hide(42)).toBe('INVALID_PAYLOAD');
    expect(await hide('u_bob', 'ZZZZ')).toBe('NOT_IN_ROOM');
    expect(refusal(await stranger.emit('player:hide', { code: room.code, playerId: 'u_bob' }))).toBe('NOT_IN_ROOM');
    expect(refusal(await alice.emit('player:unhide', null))).toBe('INVALID_PAYLOAD');
    expect(await hiddenBy(alice)).toEqual([]);
  });

  it('quelqu’un dont le compte a disparu n’a déjà plus de nom', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    expectOk(await players[0].emit('game:start'));
    server.users.deleteAccount('u_bob');
    server.rooms.forgetPlayer('u_bob');
    const ghost = room.state.players.find((p) => p.deleted)!.id;
    expect(refusal(await players[0].emit('player:hide', { code: room.code, playerId: ghost }))).toBe('PLAYER_NOT_FOUND');
  });

  it('la liste est plafonnée : le plus ancien en sort', () => {
    const { users } = server;
    for (const id of ['moi', ...Array.from({ length: HIDDEN_MAX + 1 }, (_, i) => `autre${i}`)]) users.create(id, id, '⚡');
    for (let i = 0; i <= HIDDEN_MAX; i++) users.moderation.hide('moi', `autre${i}`, i);
    const kept = users.moderation.hiddenBy('moi');
    expect(kept.size).toBe(HIDDEN_MAX);
    expect(kept.has('autre0')).toBe(false);
    expect(kept.has(`autre${HIDDEN_MAX}`)).toBe(true);
  });

  it('la liste suit les comptes : supprimé d’un côté ou de l’autre, il n’en reste rien', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    const [alice, bob] = players;
    expectOk(await alice.emit('player:hide', { code: room.code, playerId: 'u_bob' }));
    expectOk(await alice.emit('player:hide', { code: room.code, playerId: 'u_carl' }));
    expectOk(await bob.emit('player:hide', { code: room.code, playerId: 'u_carl' }));
    server.users.deleteAccount('u_bob');
    expect(await hiddenBy(alice)).toEqual(['u_carl']);
    server.users.deleteAccount('u_alice');
    expect(server.db.prepare('SELECT * FROM hidden_players').all()).toEqual([]);
  });
});

describe('son nom, ailleurs qu’à table', () => {
  /** alice a masqué bob ; carl, lui, voit tout. */
  async function hiddenBob() {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    server.users.updatePhoto('u_bob', jpeg(7));
    expectOk(await players[0].emit('player:hide', { code: room.code, playerId: 'u_bob' }));
    return { alice: players[0], carl: players[2], room };
  }
  const finish = (room: Awaited<ReturnType<typeof hiddenBob>>['room']) => {
    room.state.players.forEach((p, i) => Object.assign(p, { totalScore: 10 * i, finishRank: i + 1 }));
    recordGameOver(server.users, room);
  };

  it('l’historique et le classement', async () => {
    const { alice, carl, room } = await hiddenBob();
    finish(room);
    const history = async (player: TestPlayer) =>
      (await api<{ history: GameHistoryEntry[] }>(player, '/api/me/history')).history[0]!.standings;
    const ranked = async (player: TestPlayer) =>
      (await api<{ leaderboard: LeaderboardRow[] }>(player, '/api/me/leaderboard')).leaderboard.find((r) => r.userId === 'u_bob')!;

    expect(await history(alice)).toEqual([
      { pseudo: 'alice', avatar: '⚡', score: 0 },
      { pseudo: '—', avatar: '🙈', score: 10, hidden: true },
      { pseudo: 'carl', avatar: '⚡', score: 20 },
    ]);
    expect((await history(carl))[1]).toEqual({ pseudo: 'bob', avatar: '⚡', score: 10 });
    expect(await ranked(alice)).toMatchObject({ pseudo: '—', avatar: '🙈', photo: null, hidden: true, games: 1 });
    expect(await ranked(carl)).toMatchObject({ pseudo: 'bob', photo: expect.stringContaining('/api/photo/') as string });
    expect(await ranked(carl)).not.toHaveProperty('hidden');
  });

  it('les parties en cours et les exclusions', async () => {
    const { alice, carl, room } = await hiddenBob();
    expectOk(await alice.emit('game:start'));
    room.state.round!.dealerSeat = 1;
    type Home = { games: ActiveGame[]; expulsions: ExpulsionNotice[] };
    expect((await api<Home>(alice, '/api/me/games')).games[0]).toMatchObject({ waitingFor: '—', waitingForHidden: true });
    expect((await api<Home>(carl, '/api/me/games')).games[0]).toMatchObject({ waitingFor: 'bob' });

    room.state.phase = 'game-over';
    Object.assign(room.state.players[1]!, { expelled: true, forfeited: true, finishRank: 2 });
    expect((await api<Home>(alice, '/api/me/games')).expulsions).toEqual([{ code: room.code, pseudo: '—', hidden: true }]);
    expect((await api<Home>(carl, '/api/me/games')).expulsions).toEqual([{ code: room.code, pseudo: 'bob' }]);
  });

  it('la liste des tables ouvertes, sans attendre une reconnexion', async () => {
    const { alice, carl } = await hiddenBob();
    const bob = await join(server, 'bob', { known: true });
    expectOk(await bob.emit('room:create'));
    expectOk(await bob.emit('room:setVisibility', { visibility: 'public' }));
    const host = async (player: TestPlayer) =>
      expectOk(await player.emit<{ tables: OpenTable[] }>('room:openTables')).tables[0];
    expect(await host(alice)).toMatchObject({ hostPseudo: '—', hostAvatar: '🙈', hostHidden: true });
    expect(await host(carl)).toMatchObject({ hostPseudo: 'bob', hostAvatar: '⚡' });
    expectOk(await alice.emit('player:unhide', { playerId: 'u_bob' }));
    expect(await host(alice)).toMatchObject({ hostPseudo: 'bob' });
  });

  it('la ligne masquée est la bonne, même à noms et scores égaux', async () => {
    const { users } = server;
    for (const id of ['u_1', 'u_2', 'u_3']) users.create(id, 'Jumeau', '⚡');
    const standings = [1, 2, 3].map(() => ({ pseudo: 'Jumeau', avatar: '⚡', score: 5 }));
    ['u_1', 'u_2', 'u_3'].forEach((id, line) =>
      users.addHistoryEntry(
        id,
        { code: 'KRTL', playedAt: 1, playersCount: 3, myScore: 5, myRank: 1, won: true, standings },
        'partie',
        line,
      ),
    );
    users.moderation.hide('u_1', 'u_3');
    expect(users.getHistory('u_1')[0]!.standings.map((line) => line.hidden ?? false)).toEqual([false, false, true]);
  });
});
