import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GameView, Player } from '@zapzap/shared';
import { Home } from '../src/screens/Home';
import { Table } from '../src/screens/Table';
import { request } from '../src/socket';
import { useGame } from '../src/store/game';
import { useSession } from '../src/store/session';
import { fakeBrowser } from './browser';
import { closeScreens, openScreen, place, settle } from './screen';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
vi.mock('../src/socket', async (original) => ({
  ...(await original<typeof import('../src/socket')>()),
  getSocket: () => null,
  request: vi.fn(),
}));

/** Les deux écrans qui savent ce qui attend le disent au téléphone : voir `waiting.test.ts`. */

let tray: string[];
let badge: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fakeBrowser().storage.set('zapzap.token', 'jeton');
  vi.useFakeTimers();
  vi.stubGlobal('__APP_VERSION__', 'test');
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const games = [{ code: 'AAAA', phase: 'playing', pace: 'async', myTurn: true, waitingFor: null }];
  vi.stubGlobal('fetch', async (url: string) => Response.json(url === '/api/me/games' ? { games } : {}));
  tray = ['/table/AAAA', '/table/BBBB'];
  badge = vi.fn(async () => {});
  const getNotifications = async () => tray.map((url) => ({ data: { url }, close: () => void (tray = tray.filter((other) => other !== url)) }));
  vi.stubGlobal('navigator', { language: 'fr', serviceWorker: { getRegistration: async () => ({ getNotifications }) }, setAppBadge: badge });
  vi.mocked(request).mockResolvedValue({ ok: true, tables: [] } as object as { ok: true });
  useSession.setState({ user: { id: 'u_a', pseudo: 'Alice', avatar: '⚡', photo: null, email: null, isGuest: true }, loading: false, connected: true });
});
afterEach(() => {
  closeScreens();
  useGame.getState().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('l’accueil retire l’appel d’une table qui n’attend plus, et compte les autres', async () => {
  openScreen(Home);
  for (let i = 0; i < 3; i++) await settle();
  expect(tray).toEqual(['/table/AAAA']);
  expect(badge).toHaveBeenLastCalledWith(1);
});

it('la table retire le sien dès qu’on la regarde, et recompte', async () => {
  place.params = { code: 'AAAA' };
  const seat = (id: string, at: number) =>
    ({ id, seat: at, pseudo: id, avatar: '⚡', photo: null, totalScore: 0, connected: true, away: false, eliminated: false }) as unknown as Player;
  const view = {
    code: 'AAAA', you: 'u_a', phase: 'dealing', pace: 'async', roundIndex: 0, players: [seat('u_a', 0), seat('u_b', 1)],
    round: { roundIndex: 0, dealerSeat: 0, currentSeat: 0, turnStep: 'discard', myHand: [], stockCount: 40, handCounts: {}, discardPile: [], log: [] },
    variants: { zapThreshold: 5, minRun: 3 },
  } as unknown as GameView;
  useGame.setState({ serverView: view });
  openScreen(Table);
  for (let i = 0; i < 3; i++) await settle();
  expect(tray).toEqual([]);
  expect(badge).toHaveBeenLastCalledWith(1);
});
