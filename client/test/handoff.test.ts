import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * Jouer dans Safari, puis poser ZapZap sur l'écran d'accueil.
 *
 * L'application installée part d'un stockage vide. Elle demande au serveur qui
 * elle est avant de proposer un nouveau compte — et n'y touche plus jamais dès
 * qu'elle en a un.
 */

const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({
  io: (options: { auth: { token: string } }) => {
    const socket = new FakeSocket(options);
    sockets.push(socket);
    return socket;
  },
}));

const user = (id: string, pseudo: string): PublicUser => ({ id, pseudo, avatar: '⚡', photo: null, email: null, isGuest: true });
const ALICE = user('u_alice', 'Alice');
const TOKEN = 'entete.charge.signature-de-alice-0001';
const OTHER = 'entete.charge.signature-de-zoe-000002';
const stats = { gamesPlayed: 0, gamesWon: 0, zapsCalled: 0, zapsWon: 0, bestRound: 0 };

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const SAFARI = `${IPHONE} Version/18.6 Mobile/15E148 Safari/604.1`;
const ANDROID = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';

let browser: ReturnType<typeof fakeBrowser>;
let asked: { path: string; bearer: string; proof: string }[];
let claim: () => Promise<Response>;
const reply = (status: number, body: unknown) => async () => Response.json(body, { status });
const cut = async () => {
  throw new TypeError('Failed to fetch');
};

function device(userAgent: string, installed: boolean, vendor = 'Apple Computer, Inc.') {
  vi.stubGlobal('navigator', { userAgent, vendor, platform: 'iPhone', maxTouchPoints: 5, standalone: installed, onLine: true });
}
async function openApp() {
  const { useSession } = await import('../src/store/session');
  useSession.getState().restore();
  await vi.advanceTimersByTimeAsync(0);
  return useSession;
}
const calls = (path: string) => asked.filter((call) => call.path === path);
const OFFER = 'POST /api/auth/handoff';
const CLAIM = 'POST /api/auth/handoff/claim';
const showsSignUp = (s: { loading: boolean; user: unknown }) => !s.loading && s.user === null;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  browser = fakeBrowser();
  sockets.length = 0;
  asked = [];
  claim = reply(404, { error: 'NO_HANDOFF' });
  vi.stubGlobal('fetch', async (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => {
    const path = `${init.method ?? 'GET'} ${url}`;
    asked.push({ path, bearer: init.headers?.authorization?.replace('Bearer ', '') ?? '', proof: init.headers?.['x-zapzap-device'] ?? '' });
    if (path === CLAIM) return claim();
    if (path === OFFER) return new Response(null, { status: 204 });
    return Response.json({ user: ALICE, stats });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('l’application installée, à sa première ouverture', () => {
  beforeEach(() => device(`${IPHONE} Mobile/15E148`, true));

  it('retrouve le compte de Safari sans jamais proposer d’en créer un', async () => {
    let answer!: (res: Response) => void;
    claim = () => new Promise((resolve) => (answer = resolve));
    const session = await openApp();
    expect(calls(CLAIM)).toHaveLength(1);
    expect(showsSignUp(session.getState())).toBe(false);

    answer(Response.json({ token: TOKEN, user: ALICE }));
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getState().user?.pseudo).toBe('Alice');
    expect(browser.storage.get('zapzap.token')).toBe(TOKEN);
  });

  it('propose le formulaire quand il n’y a rien à retrouver', async () => {
    const session = await openApp();
    expect(showsSignUp(session.getState())).toBe(true);
    expect(calls(CLAIM)).toHaveLength(1);
  });

  it('attend le serveur plutôt que de repartir de zéro, et redemande avec la même preuve', async () => {
    claim = cut;
    const session = await openApp();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(showsSignUp(session.getState())).toBe(false);
    expect(session.getState().unreachable).toBe(true);

    claim = reply(200, { token: TOKEN, user: ALICE });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(session.getState()).toMatchObject({ user: { pseudo: 'Alice' }, unreachable: false, loading: false });
    expect(calls(CLAIM).length).toBeGreaterThan(1);
    expect(new Set(calls(CLAIM).map((call) => call.proof)).size).toBe(1);
    expect(calls(CLAIM)[0]!.proof).toMatch(/^[\w-]{43,}$/);
  });

  it('garde le compte qu’elle a déjà : elle ne demande rien', async () => {
    browser.storage.set('zapzap.token', OTHER);
    claim = reply(200, { token: TOKEN, user: ALICE });
    await openApp();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls(CLAIM)).toHaveLength(0);
    expect(browser.storage.get('zapzap.token')).toBe(OTHER);
  });

  it('garde aussi celui qui arrive pendant qu’elle demande', async () => {
    let answer!: (res: Response) => void;
    claim = () => new Promise((resolve) => (answer = resolve));
    await openApp();
    browser.storage.set('zapzap.token', OTHER);
    answer(Response.json({ token: TOKEN, user: ALICE }));
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.storage.get('zapzap.token')).toBe(OTHER);
  });

  it('ne prépare rien pour elle-même', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    await openApp();
    expect(calls(OFFER)).toHaveLength(0);
  });
});

describe('dans Safari', () => {
  beforeEach(() => device(SAFARI, false));

  it('prépare l’installation dès qu’il y a un compte, et à chaque retour', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    await openApp();
    expect(calls(OFFER).map((call) => call.bearer)).toEqual([TOKEN]);
    browser.show(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls(OFFER)).toHaveLength(1);
    browser.show(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls(OFFER)).toHaveLength(2);
  });

  it('la refait au nom du nouveau compte quand il change', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    const session = await openApp();
    session.getState().adopt(OTHER, user('u_zoe', 'Zoé'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls(OFFER).at(-1)!.bearer).toBe(OTHER);
  });

  it('sans compte, propose le formulaire et ne réclame rien', async () => {
    const session = await openApp();
    expect(showsSignUp(session.getState())).toBe(true);
    expect(asked).toHaveLength(0);
  });
});

it.each([
  ['dans Chrome', false],
  ['une fois installée', true],
])('Android partage son stockage : rien à faire %s', async (_, installed) => {
  device(ANDROID, installed, 'Google Inc.');
  const session = await openApp();
  expect(showsSignUp(session.getState())).toBe(true);
  session.getState().adopt(TOKEN, ALICE);
  await vi.advanceTimersByTimeAsync(0);
  expect([...calls(OFFER), ...calls(CLAIM)]).toHaveLength(0);
});
