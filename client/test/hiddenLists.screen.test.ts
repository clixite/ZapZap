import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Leaderboard } from '../src/components/Leaderboard';
import { History } from '../src/screens/History';
import { Home } from '../src/screens/Home';
import { request } from '../src/socket';
import { useSession } from '../src/store/session';
import { fakeBrowser } from './browser';
import { closeScreens, openScreen, settle } from './screen';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
vi.mock('../src/socket', async (original) => ({
  ...(await original<typeof import('../src/socket')>()),
  request: vi.fn(),
}));

/** Dans les listes, c'est le serveur qui tait le nom : l'écran doit écrire le mot, pas le tiret. */

const hidden = { pseudo: '—', avatar: '🙈', hidden: true };
const stats = { gamesPlayed: 1, gamesWon: 0, zapsCalled: 0, zapsWon: 0, bestRound: 0 };
const ANSWERS: Record<string, object> = {
  '/api/me/leaderboard': {
    leaderboard: [
      { userId: 'u_a', pseudo: 'Alice', avatar: '⚡', photo: null, isMe: true, games: 1, wins: 1, averageScore: 10 },
      { userId: 'u_b', ...hidden, photo: null, isMe: false, games: 1, wins: 0, averageScore: 40 },
    ],
  },
  '/api/me/history': {
    history: [{ code: 'KRTL', playedAt: 0, playersCount: 2, myRank: 2, won: false, standings: [{ ...hidden, score: 12 }] }],
  },
  '/api/me/games': {
    games: [{ code: 'KRTL', phase: 'playing', myTurn: false, waitingFor: '—', waitingForHidden: true, players: [] }],
    expulsions: [{ code: 'ABCD', pseudo: '—', hidden: true }],
  },
  '/api/me': { user: {}, stats },
};

beforeEach(() => {
  fakeBrowser().storage.set('zapzap.token', 'jeton');
  vi.useFakeTimers();
  vi.stubGlobal('__APP_VERSION__', 'test');
  vi.stubGlobal('fetch', async (url: string) => Response.json(ANSWERS[url] ?? {}));
  const table = { code: 'WXYZ', hostPseudo: '—', hostAvatar: '🙈', hostHidden: true, playersCount: 1, maxPlayers: 6 };
  vi.mocked(request).mockResolvedValue({ ok: true, tables: [table] } as object as { ok: true });
  useSession.setState({ user: { id: 'u_a', pseudo: 'Alice', avatar: '⚡', photo: null, email: null, isGuest: true }, loading: false, connected: true });
});
afterEach(() => {
  closeScreens();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['le classement', Leaderboard, 1],
  // Le classement est sur la même page.
  ['l’historique', History, 2],
  // L'attente, l'exclusion, et la table ouverte où l'hôte est nommé deux fois.
  ['l’accueil', Home, 4],
])('%s', async (_name, screen, times) => {
  const opened = openScreen(screen as () => unknown);
  await settle();
  await settle();
  expect(opened.text().match(/Masqué/g)).toHaveLength(times);
});
