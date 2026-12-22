import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AVATARS, DEFAULT_AVATAR, botProfile } from '@zapzap/shared';
import { RoomManager } from '../src/rooms/RoomManager';
import { encodeState } from '../src/rooms/savedState';
import { expectOk, join, refusal, seat, startServer, type TestServer } from './support/server';

/**
 * L'avatar se montre sans qu'on l'ait demandé, comme un pseudo : le serveur ne
 * prend que ceux que le jeu propose, et n'en montre pas d'autres.
 */
const OTHER = '🫖';

let server: TestServer;
beforeEach(async () => {
  server = await startServer();
});
afterEach(() => server.stop());

const send = (method: string, path: string, body?: unknown, token = '') =>
  fetch(`${server.url}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** Un compte tel qu'il a pu être écrit du temps où tout passait. */
const setOldAvatar = (id: string) => server.db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(OTHER, id);

describe('un avatar qu’on choisit', () => {
  it.each([...AVATARS])('%s est du jeu', async (avatar) => {
    const created = await send('POST', '/api/guest', { pseudo: 'Nina', avatar });
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ user: { avatar } });
  });

  it('se reconnaît sans sa marque de présentation, et se range avec', async () => {
    const created = await send('POST', '/api/guest', { pseudo: 'Nina', avatar: '🌩' });
    expect(await created.json()).toMatchObject({ user: { avatar: '🌩️' } });
  });

  it.each([['un mot', 'bonjour'], ['un autre émoji', OTHER], ['celui des masqués', '🙈'], ['rien', ''], ['deux', '⚡⚡']])(
    '%s est refusé aux trois portes, et rien n’est écrit',
    async (_name, avatar) => {
      expect((await send('POST', '/api/guest', { pseudo: 'Nina', avatar })).status).toBe(400);
      expect(server.db.prepare('SELECT count(*) FROM users').pluck().get()).toBe(0);

      const nina = await join(server, 'Nina');
      expect((await send('PATCH', '/api/me', { pseudo: 'Autre', avatar }, nina.token)).status).toBe(400);
      expect(refusal(await nina.emit('profile:update', { pseudo: 'Autre', avatar }))).toBe('INVALID_PAYLOAD');
      expect(server.users.get(nina.id)).toMatchObject({ pseudo: 'Nina', avatar: '⚡' });
    },
  );
});

describe('un compte d’avant, avec un avatar qui n’est pas du jeu', () => {
  it('entre, se voit avec l’avatar par défaut, et peut enregistrer son profil', async () => {
    server.users.create('u_Nina', 'Nina', OTHER);
    const nina = await join(server, 'Nina', { known: true });
    const me = (await (await send('GET', '/api/me', undefined, nina.token)).json()) as { user: { avatar: string } };
    expect(me.user.avatar).toBe(DEFAULT_AVATAR);

    // Ce que son écran lui a montré est ce qu'il renvoie en changeant son seul pseudo.
    const patched = await send('PATCH', '/api/me', { pseudo: 'Ninon', avatar: me.user.avatar }, nina.token);
    expect(await patched.json()).toMatchObject({ user: { pseudo: 'Ninon', avatar: DEFAULT_AVATAR } });
    await send('PATCH', '/api/me', { pseudo: 'Ninon', avatar: '🦊' }, nina.token);
    expect(server.users.get(nina.id)?.avatar).toBe('🦊');
  });

  it('se montre aux autres avec l’avatar par défaut : table, liste, classement, masqués', async () => {
    server.users.create('u_Nina', 'Nina', OTHER);
    const nina = await join(server, 'Nina', { known: true });
    const paul = await join(server, 'Paul');
    const { code } = expectOk(await nina.emit<{ code: string }>('room:create'));
    expectOk(await paul.emit('room:join', { code }));
    expect((await paul.nextView((view) => view.players.length === 2)).players[0].avatar).toBe(DEFAULT_AVATAR);

    const entry = { code: 'ABCD', playedAt: 1, playersCount: 2, myScore: 0, myRank: 1, won: true, standings: [] };
    server.users.addHistoryEntry(nina.id, entry, 'partie', 0);
    server.users.addHistoryEntry(paul.id, entry, 'partie', 1);
    expect(server.users.getLeaderboard(paul.id).map((row) => row.avatar)).toEqual(['⚡', '⚡']);

    server.users.moderation.hide(paul.id, nina.id);
    expect(server.users.moderation.hiddenPlayers(paul.id)).toEqual([{ id: nina.id, pseudo: 'Nina', avatar: DEFAULT_AVATAR }]);
  });

  it('ne laisse pas l’ancien dans les parties finies, où robots et absents gardent le leur', () => {
    server.users.create('u_Nina', 'Nina', '⚡');
    const robot = botProfile(1);
    server.users.addHistoryEntry('u_Nina', {
      code: 'ABCD', playedAt: 1, playersCount: 4, myScore: 0, myRank: 1, won: true,
      standings: [
        { pseudo: 'Nina', avatar: OTHER, score: 0 },
        { pseudo: 'Paul', avatar: '🌩️', score: 5 },
        { pseudo: robot.pseudo, avatar: robot.avatar, score: 10 },
        { pseudo: '—', avatar: '👤', deleted: true, score: 101 },
      ],
    });
    expect(server.users.getHistory('u_Nina')[0].standings.map((line) => line.avatar)).toEqual(['⚡', '🌩️', robot.avatar, '👤']);
  });

  it('ni dans une partie reprise au redémarrage', async () => {
    const { players, room } = await seat(server, 'Nina', 'Paul');
    setOldAvatar(players[0].id);
    expectOk(await players[0].emit('room:addBot'));
    const state = structuredClone(room.state);
    state.players[0].avatar = OTHER;
    server.db.prepare('INSERT OR REPLACE INTO live_rooms (code, state, updated_at) VALUES (?, ?, ?)').run('REPR', encodeState({ ...state, code: 'REPR' }), Date.now());

    const restarted = new RoomManager(server.io, server.db);
    try {
      const avatars = restarted.get('REPR')!.state.players.map((player) => player.avatar);
      expect(avatars).toEqual(['⚡', '⚡', botProfile(0).avatar]);
    } finally {
      restarted.stop();
    }
  });
});
