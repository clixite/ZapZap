import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * Une exclusion s'apprend une fois, pas à chaque ouverture de l'application.
 */
const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({
  io: (options: { auth: { token: string } }) => {
    const socket = new FakeSocket(options);
    sockets.push(socket);
    return socket;
  },
}));

let browser: ReturnType<typeof fakeBrowser>;
beforeEach(() => {
  vi.resetModules();
  sockets.length = 0;
  browser = fakeBrowser();
});
afterEach(() => vi.unstubAllGlobals());

const mine = { code: 'ABCD', pseudo: null };
const other = { code: 'EFGH', pseudo: 'Bob' };

describe('les exclusions à annoncer', () => {
  it('se taisent une fois lues, et une par une', async () => {
    const { markExpulsionSeen, unseenExpulsions } = await import('../src/expulsions');
    expect(unseenExpulsions([mine, other])).toEqual([mine, other]);
    markExpulsionSeen('ABCD');
    expect(unseenExpulsions([mine, other])).toEqual([other]);
  });

  it('oublient une table fermée : son code resservira', async () => {
    const { markExpulsionSeen, unseenExpulsions } = await import('../src/expulsions');
    markExpulsionSeen('ABCD');
    unseenExpulsions([other]);
    expect(unseenExpulsions([mine])).toEqual([mine]);
  });

  it('se passent d’un stockage illisible', async () => {
    const { unseenExpulsions } = await import('../src/expulsions');
    browser.storage.set('zapzap.expulsions', '{"pas":"une liste"}');
    expect(unseenExpulsions([mine])).toEqual([mine]);
    vi.stubGlobal('localStorage', undefined);
    expect(unseenExpulsions([mine])).toEqual([mine]);
  });
});

/** Assis à la table ABCD. */
async function seated() {
  const { connectSocket } = await import('../src/socket');
  const { useGame } = await import('../src/store/game');
  const { unseenExpulsions } = await import('../src/expulsions');
  connectSocket('jeton');
  const [socket] = sockets;
  socket.accept();
  useGame.getState().listen();
  void useGame.getState().join('ABCD');
  return { game: useGame, socket, unseenExpulsions };
}

describe('ce que la table a déjà dit n’est pas redit à l’accueil', () => {
  it('exclu devant son écran', async () => {
    const { socket, unseenExpulsions } = await seated();
    socket.receive('room:closed', { reason: 'Exclu.', code: 'EXPELLED' });
    expect(unseenExpulsions([mine])).toEqual([]);
  });

  it('refusé en revenant à la table', async () => {
    const { game, socket, unseenExpulsions } = await seated();
    socket.sent[0].ack(null, { ok: false, error: { code: 'EXPELLED', message: 'Exclu.' } });
    await vi.waitFor(() => expect(game.getState().denied).toBe('ABCD'));
    expect(unseenExpulsions([mine])).toEqual([]);
  });

  it('l’écran de fin l’a montré au vainqueur', async () => {
    const { socket, unseenExpulsions } = await seated();
    const players = [{ id: 'moi' }, { id: 'lui', eliminated: true, forfeited: true, expelled: true }];
    socket.receive('game:view', { code: 'ABCD', you: 'moi', phase: 'game-over', players, round: null } as unknown as GameView);
    expect(unseenExpulsions([{ code: 'ABCD', pseudo: 'lui' }])).toEqual([]);
  });

  it('mais un simple retrait du salon n’en est pas une', async () => {
    const { socket, unseenExpulsions } = await seated();
    socket.receive('room:closed', { reason: 'Retiré.', code: 'REMOVED' });
    expect(unseenExpulsions([mine])).toEqual([mine]);
  });
});
