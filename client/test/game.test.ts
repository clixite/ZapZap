import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * La table a disparu pendant qu'on n'y était pas.
 *
 * L'écran gardait la dernière vue : « À vous », une main qui se touche, un
 * compte à rebours figé — et plus rien ne répondait.
 */

const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({
  io: (options: { auth: { token: string } }) => {
    const socket = new FakeSocket(options);
    sockets.push(socket);
    return socket;
  },
}));

beforeEach(() => {
  vi.resetModules();
  sockets.length = 0;
  fakeBrowser();
});
afterEach(() => vi.unstubAllGlobals());

const view = (phase: string) => ({ code: 'ABCD', you: 'moi', phase, roundIndex: 0, players: [], round: null }) as unknown as GameView;
const refusal = (code: string) => ({ ok: false, error: { code, message: 'Phrase du serveur.' } });

/** Assis à la table ABCD, la vue reçue. */
async function seated(phase = 'playing') {
  const { connectSocket } = await import('../src/socket');
  const { errorText } = await import('../src/i18n/errors');
  const { useGame } = await import('../src/store/game');
  connectSocket('jeton');
  const [socket] = sockets;
  socket.accept();
  useGame.getState().listen();
  const joining = useGame.getState().join('ABCD');
  socket.receive('game:view', view(phase));
  socket.sent[0].ack(null, { ok: true, code: 'ABCD' });
  await joining;
  socket.sent.length = 0;
  /** Coupure, retour, et la réponse du serveur à « me revoilà ». */
  const comeBack = async (reply: unknown) => {
    socket.connected = false;
    socket.accept();
    expect(socket.sent.map((s) => s.event)).toEqual(['room:join']);
    socket.sent[0].ack(null, reply);
    await vi.waitFor(() => expect(useGame.getState().busy).toBe(false));
  };
  return { game: useGame, socket, comeBack, errorText };
}

describe('au retour, la table n’existe plus', () => {
  it.each(['ROOM_NOT_FOUND', 'GAME_ALREADY_STARTED', 'EXPELLED'] as const)('%s : on la quitte en disant pourquoi', async (code) => {
    const { game, comeBack, errorText } = await seated();
    await comeBack(refusal(code));
    expect(game.getState()).toMatchObject({ serverView: null, wantedCode: null, denied: 'ABCD', error: errorText(code) });
  });

  it('sauf si la partie était finie : ses scores restent à l’écran', async () => {
    const { game, comeBack } = await seated('game-over');
    await comeBack(refusal('ROOM_NOT_FOUND'));
    expect(game.getState()).toMatchObject({ serverView: view('game-over'), denied: null, error: null });
  });

  it('mais un refus passager laisse la table en place', async () => {
    const { game, comeBack, errorText } = await seated();
    await comeBack(refusal('RATE_LIMITED'));
    expect(game.getState()).toMatchObject({ serverView: view('playing'), denied: null, error: errorText('RATE_LIMITED') });
  });
});

it('un coup refusé faute de table redemande la table avant de conclure', async () => {
  const { game, socket } = await seated();
  const move = game.getState().play('game:zap', undefined, { kind: 'zap' });
  socket.sent[0].ack(null, refusal('NOT_IN_ROOM'));
  await vi.waitFor(() => expect(socket.sent.map((s) => s.event)).toEqual(['game:zap', 'room:join']));
  socket.sent[1].ack(null, refusal('ROOM_NOT_FOUND'));
  expect(await move).toBe(false);
  expect(game.getState()).toMatchObject({ serverView: null, denied: 'ABCD' });
});

it('« déjà commencée » en réponse au coup d’envoi ne chasse personne', async () => {
  const { game, socket } = await seated('lobby');
  const start = game.getState().send('game:start');
  socket.sent[0].ack(null, refusal('GAME_ALREADY_STARTED'));
  expect(await start).toBe(false);
  expect(game.getState().serverView?.code).toBe('ABCD');
});

it('changer de compte efface la partie de l’ancien, même à la même table', async () => {
  const { game } = await seated();
  const { useSession } = await import('../src/store/session');
  const user = { id: 'moi', pseudo: 'Ancien', avatar: '⚡' } as never;
  useSession.setState({ user });
  useSession.setState({ user: { ...(user as object), pseudo: 'Renommé' } as never });
  expect(game.getState().serverView?.code).toBe('ABCD');
  useSession.getState().adopt('autre-jeton', { id: 'autre', pseudo: 'Nouveau', avatar: '🔥' } as never);
  expect(game.getState()).toMatchObject({ serverView: null, wantedCode: null });
  expect(sockets).toHaveLength(1);
  expect(sockets[0].attempts.at(-1)).toBe('autre-jeton');
});

/**
 * Pendant qu'on attend une réponse perdue, la table continue de jouer.
 *
 * Le coup d'un autre ne prouve rien du nôtre : quitter l'écran là-dessus
 * laisserait le joueur assis à une partie qu'il croit avoir abandonnée.
 */
describe('une demande sans réponse, à une table qui avance', () => {
  const at = (turnsPlayed: number, me: object = {}) =>
    ({
      ...view('playing'),
      players: [{ id: 'moi', seat: 0, away: false, eliminated: false, ...me }],
      round: { turnsPlayed, currentSeat: 1, turnStep: 'discard' },
    }) as unknown as GameView;

  const unanswered = async (event: 'room:forfeit' | 'game:away', after: GameView) => {
    const { game, socket } = await seated();
    socket.receive('game:view', at(4));
    const asking = game.getState().send(event, event === 'game:away' ? { away: true } : undefined);
    socket.sent[0].ack(new Error('operation has timed out'));
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
    socket.receive('game:view', after);
    socket.sent[1].ack(null, { ok: true, code: 'ABCD' });
    return asking;
  };

  it('le départ définitif n’est acquis que si le serveur nous a sorti', async () => {
    expect(await unanswered('room:forfeit', at(6))).toBe(false);
  });
  it('… et il l’est quand la vue le montre', async () => {
    expect(await unanswered('room:forfeit', at(4, { eliminated: true }))).toBe(true);
  });
  it('la pause non plus ne se suppose pas', async () => {
    expect(await unanswered('game:away', at(6))).toBe(false);
  });
});

/**
 * Un coup peut arriver bien après avoir été annoncé perdu. Il dit donc à quelle
 * table et à quel moment il s'adressait, et le serveur l'écarte s'il est en retard.
 */
describe('un coup dit à quel moment il s’adresse', () => {
  const at = (phase: string) =>
    ({ ...view(phase), roundIndex: 2, round: { turnsPlayed: 7, currentSeat: 0, turnStep: 'draw' } }) as unknown as GameView;

  it.each([
    ['game:draw', 'playing', { source: 'stock' }, 'draw'],
    ['game:zap', 'playing', undefined, 'draw'],
    ['game:deal', 'dealing', { handSize: 5 }, 'deal'],
  ] as const)('%s', async (event, phase, payload, step) => {
    const { game, socket } = await seated();
    socket.receive('game:view', at(phase));
    void game.getState().play(event, payload, null);
    expect(socket.sent[0].payload).toEqual({ ...payload, code: 'ABCD', turn: { round: 2, turnsPlayed: 7, step } });
  });

  it('les autres demandes ne changent pas', async () => {
    const { game, socket } = await seated();
    socket.receive('game:view', at('playing'));
    void game.getState().send('game:away', { away: true });
    expect(socket.sent[0].payload).toEqual({ away: true });
  });
});

describe('partir', () => {
  it.each(['room:leave', 'room:forfeit'] as const)('%s nomme la table qu’on a sous les yeux', async (event) => {
    const { game, socket } = await seated();
    const leaving = game.getState().send(event);
    expect(socket.sent[0]).toMatchObject({ event, payload: { code: 'ABCD' } });
    socket.sent[0].ack(null, { ok: true });
    expect(await leaving).toBe(true);
  });
});
