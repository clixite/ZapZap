import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * Ce qui fait qu'un joueur garde son compte.
 *
 * Le jeton rangé sur l'appareil est la seule clé d'un compte invité. La règle
 * tient en une phrase — **seul un refus explicite de notre API l'efface** — et
 * chaque test ci-dessous est une façon réelle de la violer.
 */

const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({
  io: (options: { auth: { token: string } }) => {
    const socket = new FakeSocket(options);
    sockets.push(socket);
    return socket;
  },
}));

const TOKEN = 'entete.charge.signature-de-alice-0001';
const user = (over: Partial<PublicUser> = {}): PublicUser => ({
  id: 'u_alice',
  pseudo: 'Alice',
  avatar: '⚡',
  photo: null,
  email: null,
  isGuest: true,
  ...over,
});
const stats = { gamesPlayed: 0, gamesWon: 0, zapsCalled: 0, zapsWon: 0, bestRound: 0 };

const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const html = (status: number) => async () => new Response('<html><h1>Erreur</h1></html>', { status });
const cut = async () => {
  throw new TypeError('Failed to fetch');
};
const known = (over: Partial<PublicUser> = {}, extra = {}) => json(200, { user: user(over), stats, ...extra });
const refused = json(401, { error: 'INVALID_TOKEN' });

let browser: ReturnType<typeof fakeBrowser>;
/** Ce que répond le serveur en ce moment. */
let server: () => Promise<Response>;
let asked: string[];

async function openApp() {
  const { useSession } = await import('../src/store/session');
  void useSession.getState().restore();
  await vi.advanceTimersByTimeAsync(0);
  return useSession;
}

/** L'inscription s'affiche exactement quand on a cessé d'attendre et qu'il n'y a personne. */
const showsSignUp = (s: { loading: boolean; user: unknown }) => !s.loading && s.user === null;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  browser = fakeBrowser();
  sockets.length = 0;
  asked = [];
  server = known();
  vi.stubGlobal('fetch', async (_url: string, init?: { headers?: Record<string, string> }) => {
    asked.push(init?.headers?.authorization?.replace('Bearer ', '') ?? '');
    return server();
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('une panne n’efface pas le compte', () => {
  const outages: [string, () => Promise<Response>][] = [
    ['le réseau est coupé', cut],
    ['le proxy répond 502', html(502)],
    ['le débit est limité (429)', json(429, { error: 'RATE_LIMITED' })],
    ['le serveur échoue (500)', html(500)],
    ['un proxy répond 401 à notre place', html(401)],
    ['un 401 porte un autre code que le nôtre', json(401, { error: 'UNAUTHORIZED' })],
    ['un portail captif répond 200 avec sa page', html(200)],
  ];

  it.each(outages)('%s', async (_name, outage) => {
    browser.storage.set('zapzap.token', TOKEN);
    server = outage;
    const session = await openApp();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(browser.storage.get('zapzap.token')).toBe(TOKEN);
    expect(showsSignUp(session.getState())).toBe(false);

    // Le service revient : le compte aussi, sans rechargement.
    server = known();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(session.getState().user?.pseudo).toBe('Alice');
    expect(session.getState().loading).toBe(false);
  });

  it('une requête qui ne revient jamais compte comme une panne', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    vi.stubGlobal('fetch', (_url: string, init?: { signal?: AbortSignal }) => {
      asked.push('');
      return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error())));
    });
    const session = await openApp();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(session.getState().unreachable).toBe(true);
    expect(asked.length).toBeGreaterThan(1);
  });

  it('seul le refus explicite de notre API ramène à l’inscription', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    server = refused;
    const session = await openApp();
    expect(browser.storage.size).toBe(0);
    expect(showsSignUp(session.getState())).toBe(true);
  });
});

describe('la reconnexion', () => {
  beforeEach(() => {
    browser.storage.set('zapzap.token', TOKEN);
    server = cut;
  });

  it('espace ses essais : une minute de panne ne fait pas une rafale', async () => {
    await openApp();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked.length).toBeGreaterThanOrEqual(5);
    expect(asked.length).toBeLessThanOrEqual(9);
  });

  it('repart tout de suite quand le réseau revient', async () => {
    const session = await openApp();
    await vi.advanceTimersByTimeAsync(60_000);
    server = known();
    browser.online();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getState().user?.pseudo).toBe('Alice');
  });

  it('se tait à l’arrière-plan, et repart au retour au premier plan', async () => {
    const session = await openApp();
    browser.show(false);
    await vi.advanceTimersByTimeAsync(5_000);
    const before = asked.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked.length).toBe(before);

    server = known();
    browser.show(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getState().user?.pseudo).toBe('Alice');
  });

  it('s’arrête une fois le compte retrouvé', async () => {
    server = known();
    await openApp();
    browser.online();
    browser.show(true);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked).toHaveLength(1);
  });
});

describe('le dernier profil connu', () => {
  it('s’affiche sans attendre le serveur', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    await openApp();

    vi.resetModules();
    server = cut;
    const session = await openApp();
    expect(session.getState().user?.pseudo).toBe('Alice');
    expect(session.getState().loading).toBe(false);
  });

  it('est mis à jour quand le serveur en sait plus', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    await openApp();

    vi.resetModules();
    server = known({ pseudo: 'Alix' });
    const session = await openApp();
    expect(session.getState().user?.pseudo).toBe('Alix');
  });

  it('garde la même identité d’objet quand rien n’a changé : l’accueil ne redemande pas tout', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    await openApp();

    vi.resetModules();
    const { useSession } = await import('../src/store/session');
    void useSession.getState().restore();
    const shown = useSession.getState().user;
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).not.toBeNull();
    expect(useSession.getState().user).toBe(shown);
  });

  it('n’est jamais celui d’un autre jeton', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    await openApp();

    vi.resetModules();
    browser.storage.set('zapzap.token', 'entete.charge.signature-de-bruno-0002');
    server = cut;
    const session = await openApp();
    expect(session.getState().user).toBeNull();
    expect(session.getState().loading).toBe(true);
  });
});

describe('le jeton prolongé', () => {
  const FRESH = 'entete.charge.signature-de-alice-0099';

  it('remplace l’ancien, y compris pour les prochaines connexions', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    server = known({}, { token: FRESH });
    await openApp();
    expect(browser.storage.get('zapzap.token')).toBe(FRESH);
    expect(sockets[0].auth.token).toBe(FRESH);
  });

  it('n’écrase pas la clé qu’un autre onglet vient de ranger', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    server = async () => {
      browser.storage.set('zapzap.token', 'autre-onglet');
      return known({}, { token: FRESH })();
    };
    await openApp();
    expect(browser.storage.get('zapzap.token')).toBe('autre-onglet');
  });
});

describe('le refus du socket', () => {
  async function connected() {
    browser.storage.set('zapzap.token', TOKEN);
    const session = await openApp();
    sockets[0].accept();
    expect(session.getState().connected).toBe(true);
    return session;
  }

  it('n’est pas un verdict : on demande confirmation à l’API', async () => {
    const session = await connected();
    server = html(502);
    sockets[0].receive('disconnect', 'transport close');
    sockets[0].connected = false;
    sockets[0].deny();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(browser.storage.get('zapzap.token')).toBe(TOKEN);
    expect(session.getState().user?.pseudo).toBe('Alice');

    // L'API revient et reconnaît le joueur : le socket est relancé, lui que
    // socket.io avait abandonné.
    server = known();
    const before = sockets[0].attempts.length;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(sockets[0].attempts.length).toBeGreaterThan(before);
  });

  it('confirmé par l’API, il ramène à l’inscription', async () => {
    const session = await connected();
    server = refused;
    sockets[0].connected = false;
    sockets[0].deny();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(browser.storage.has('zapzap.token')).toBe(false);
    expect(showsSignUp(session.getState())).toBe(true);
  });

  it('répété, il ne tourne pas en boucle', async () => {
    await connected();
    asked.length = 0;
    const socket = sockets[0];
    const reconnect = socket.connect.bind(socket);
    // Un serveur dont l'API accepte le jeton et dont le socket le refuse.
    socket.connect = () => {
      reconnect();
      queueMicrotask(() => socket.deny());
      return socket;
    };
    socket.connected = false;
    socket.deny();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked.length).toBeLessThanOrEqual(9);
  });
});

describe('changer de compte', () => {
  it('le lien magique l’emporte sur la vérification encore en vol', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    let answer = () => {};
    server = () => new Promise((resolve) => (answer = () => void known()().then(resolve)));
    const session = await openApp();

    session.getState().adopt('jeton-de-bruno-signature-0002', user({ id: 'u_bruno', pseudo: 'Bruno' }));
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getState().user?.pseudo).toBe('Bruno');
    expect(browser.storage.get('zapzap.token')).toBe('jeton-de-bruno-signature-0002');
  });

  it('rouvre la connexion au nom du nouveau compte', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    const session = await openApp();
    sockets[0].accept();
    session.getState().adopt('jeton-de-bruno', user({ id: 'u_bruno', pseudo: 'Bruno' }));
    expect(sockets[0].attempts.at(-1)).toBe('jeton-de-bruno');
  });

  it('s’inscrire ne remplace pas un compte créé entre-temps dans un autre onglet', async () => {
    const session = await openApp();
    expect(showsSignUp(session.getState())).toBe(true);

    browser.storage.set('zapzap.token', TOKEN);
    await session.getState().signIn('Doublon', '🔥');
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.storage.get('zapzap.token')).toBe(TOKEN);
    expect(session.getState().user?.pseudo).toBe('Alice');
  });
});
