import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * Le serveur parle un protocole plus récent que cette page.
 *
 * L'application se met alors à jour comme elle le fait déjà, sans attendre
 * d'être rouverte. Jamais elle ne cesse de jouer, et jamais elle ne se recharge
 * deux fois pour la même version : une page qui clignote est pire qu'une
 * vieille page.
 */
const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({
  io: (options: { auth: { token: string } }) => {
    const socket = new FakeSocket(options);
    sockets.push(socket);
    return socket;
  },
}));

interface Registering {
  onNeedRefresh: () => void;
  onRegisteredSW: (url: string, registration?: { update: () => Promise<void> }) => void;
}
let worker: Registering;
const install = vi.fn(async () => {});
vi.mock('virtual:pwa-register', () => ({
  registerSW: (options: Registering) => {
    worker = options;
    return install;
  },
}));

const update = vi.fn(async () => {});
const FIVE_MINUTES = 5 * 60_000;
const AN_HOUR = 60 * 60_000;
let browser: ReturnType<typeof fakeBrowser>;

beforeEach(() => {
  vi.useFakeTimers();
  sockets.length = 0;
  install.mockClear();
  update.mockClear();
  browser = fakeBrowser();
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Une page qui s'ouvre et se connecte ; le stockage de l'onglet, lui, survit. */
async function open() {
  vi.resetModules();
  const { initPwa, usePwa } = await import('../src/pwa');
  const { connectSocket } = await import('../src/socket');
  initPwa();
  connectSocket('jeton');
  const socket = sockets[sockets.length - 1];
  socket.accept();
  return { pwa: usePwa, socket, invite: () => socket.receive('app:outdated', { version: PROTOCOL_VERSION + 1 }) };
}

it('l’application dit sa version en se présentant, et à chaque nouveau jeton', async () => {
  const { socket } = await open();
  expect(PROTOCOL_VERSION).toBeGreaterThan(0);
  expect(socket.auth).toEqual({ token: 'jeton', v: PROTOCOL_VERSION });
  const { connectSocket } = await import('../src/socket');
  connectSocket('autre');
  expect(socket.auth).toEqual({ token: 'autre', v: PROTOCOL_VERSION });
});

describe('installée', () => {
  it('cherche la nouvelle version sans attendre l’heure, et l’applique comme d’habitude', async () => {
    const { pwa, socket, invite } = await open();
    worker.onRegisteredSW('/sw.js', { update });
    update.mockClear();

    invite();
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    expect(update).toHaveBeenCalledTimes(1);
    // Rien n'est prêt : elle ne se recharge pas pour rien, et joue toujours.
    expect(pwa.getState().updateReady).toBe(false);
    expect(browser.reload).not.toHaveBeenCalled();
    expect(socket.connected).toBe(true);

    worker.onNeedRefresh();
    expect(pwa.getState().updateReady).toBe(true);
    pwa.getState().apply();
    expect(install).toHaveBeenCalledTimes(1);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it('étale les recherches : toutes les applications sont invitées à la même seconde', async () => {
    const delays: number[] = [];
    for (const draw of [0, 0.5, 0.999]) {
      vi.spyOn(Math, 'random').mockReturnValue(draw);
      const { invite } = await open();
      worker.onRegisteredSW('/sw.js', { update });
      update.mockClear();
      const since = Date.now();
      invite();
      while (update.mock.calls.length === 0 && Date.now() - since < AN_HOUR) await vi.advanceTimersByTimeAsync(5_000);
      delays.push(Date.now() - since);
    }
    vi.mocked(Math.random).mockRestore();
    expect(delays[1] - delays[0]).toBeGreaterThan(60_000);
    expect(delays[2]).toBeLessThanOrEqual(FIVE_MINUTES);
  });

  it('des invitations répétées ne font qu’une recherche à la fois', async () => {
    const { invite } = await open();
    worker.onRegisteredSW('/sw.js', { update });
    update.mockClear();
    for (let i = 0; i < 5; i++) invite();
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('ouverte dans un navigateur qui n’installe rien', () => {
  it('se recharge, une seule fois par version, même si la page revient ancienne', async () => {
    const first = await open();
    first.invite();
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    // L'écran décide du moment, comme pour toute mise à jour.
    expect(browser.reload).not.toHaveBeenCalled();
    expect(first.pwa.getState().updateReady).toBe(true);
    first.pwa.getState().apply();
    expect(browser.reload).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 3; i++) {
      const again = await open();
      again.invite();
      await vi.advanceTimersByTimeAsync(AN_HOUR);
      expect(again.pwa.getState().updateReady).toBe(false);
      expect(again.socket.connected).toBe(true);
    }
    expect(browser.reload).toHaveBeenCalledTimes(1);
  });

  it('ne se recharge pas sans mémoire pour s’arrêter', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('refusé');
      },
    });
    const { pwa, invite } = await open();
    invite();
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    expect(pwa.getState().updateReady).toBe(false);
  });

  it('ni sans réseau : le navigateur afficherait sa page à lui', async () => {
    const { pwa, invite } = await open();
    invite();
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    vi.stubGlobal('navigator', { onLine: false });
    pwa.getState().apply();
    expect(browser.reload).not.toHaveBeenCalled();
    vi.stubGlobal('navigator', { onLine: true });
    pwa.getState().apply();
    expect(browser.reload).toHaveBeenCalledTimes(1);
  });
});
