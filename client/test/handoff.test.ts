import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * Un stockage vide n'est pas toujours celui d'un nouveau venu.
 *
 * Safari efface celui d'un site après sept jours sans visite, et l'application
 * posée sur l'écran d'accueil commence avec le sien. On demande donc au serveur
 * qui l'on est avant de proposer un nouveau compte — et plus jamais dès qu'il y
 * en a un.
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
let asked: { path: string; bearer: string; device: string }[];
let me: () => Promise<Response>;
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
  me = reply(200, { user: ALICE, stats });
  vi.stubGlobal('fetch', async (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => {
    const path = `${init.method ?? 'GET'} ${url}`;
    asked.push({ path, bearer: init.headers?.authorization?.replace('Bearer ', '') ?? '', device: init.headers?.['x-zapzap-device'] ?? '' });
    if (path === CLAIM) return claim();
    if (path === OFFER) return new Response(null, { status: 204 });
    return me();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([
  ['l’application installée, à sa première ouverture', `${IPHONE} Mobile/15E148`, true, 'app'],
  ['Safari, après avoir vidé le stockage', SAFARI, false, 'browser'],
])('%s', (_, userAgent, installed, name) => {
  beforeEach(() => device(userAgent, installed));

  it('retrouve le compte sans jamais proposer d’en créer un', async () => {
    let answer!: (res: Response) => void;
    claim = () => new Promise((resolve) => (answer = resolve));
    const session = await openApp();
    expect(calls(CLAIM).map((call) => call.device)).toEqual([name]);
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

  it('attend le serveur plutôt que de repartir de zéro', async () => {
    claim = cut;
    const session = await openApp();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(showsSignUp(session.getState())).toBe(false);
    expect(session.getState().unreachable).toBe(true);

    claim = reply(200, { token: TOKEN, user: ALICE });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(session.getState()).toMatchObject({ user: { pseudo: 'Alice' }, unreachable: false, loading: false });
  });

  it('garde le compte qui est là : on ne demande rien', async () => {
    browser.storage.set('zapzap.token', OTHER);
    claim = reply(200, { token: TOKEN, user: ALICE });
    await openApp();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls(CLAIM)).toHaveLength(0);
    expect(browser.storage.get('zapzap.token')).toBe(OTHER);
  });

  it('garde aussi celui qui arrive pendant qu’on demande', async () => {
    let answer!: (res: Response) => void;
    claim = () => new Promise((resolve) => (answer = resolve));
    await openApp();
    browser.storage.set('zapzap.token', OTHER);
    answer(Response.json({ token: TOKEN, user: ALICE }));
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.storage.get('zapzap.token')).toBe(OTHER);
  });

  it('demande aussi quand le jeton gardé ne vaut plus rien', async () => {
    browser.storage.set('zapzap.token', OTHER);
    me = reply(401, { error: 'INVALID_TOKEN' });
    let answer!: (res: Response) => void;
    claim = () => new Promise((resolve) => (answer = resolve));
    const session = await openApp();
    expect(calls(CLAIM)).toHaveLength(1);
    expect(showsSignUp(session.getState())).toBe(false);
    answer(Response.json({ token: TOKEN, user: ALICE }));
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getState().user?.pseudo).toBe('Alice');
  });

  it('se rappelle au serveur à l’ouverture, et à chaque retour', async () => {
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

  it('le refait au nom du nouveau compte quand il change', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    const session = await openApp();
    session.getState().adopt(OTHER, user('u_zoe', 'Zoé'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls(OFFER).at(-1)!.bearer).toBe(OTHER);
  });
});

// Rien n'y efface le stockage tout seul, et l'application installée lit le même.
it.each([
  ['dans Chrome', false],
  ['une fois installée', true],
])('Android garde son stockage : rien à faire %s', async (_, installed) => {
  device(ANDROID, installed, 'Google Inc.');
  const session = await openApp();
  expect(showsSignUp(session.getState())).toBe(true);
  session.getState().adopt(TOKEN, ALICE);
  await vi.advanceTimersByTimeAsync(0);
  expect([...calls(OFFER), ...calls(CLAIM)]).toHaveLength(0);
});
