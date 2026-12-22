import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { codeShown, useCodeWatch } from '../src/accountCode';
import { clearToken, storeProfile, storeToken } from '../src/api';
import { CodeUsed } from '../src/components/CodeUsed';
import { SignIn } from '../src/components/SignIn';
import { Profile } from '../src/screens/Profile';
import { useSession } from '../src/store/session';
import { closeSocket } from '../src/socket';
import { FakeSocket, fakeBrowser } from './browser';
import { closeScreens, openScreen, place, settle } from './screen';

const followed = vi.hoisted(() => ({ with: [] as (string | undefined)[] }));
const wire = vi.hoisted(() => ({ sockets: [] as unknown[] }));
vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
vi.mock('../src/push', () => ({
  usePushSubscription: () => ({ state: 'unsupported' }),
  followAccount: async () => void followed.with.push(localStorage.getItem('zapzap.token') ?? undefined),
}));
vi.mock('socket.io-client', () => ({
  io: (options: { auth: { token: string } }) => {
    const socket = Object.assign(new FakeSocket(options), { id: 'connexion-d-ici' });
    wire.sockets.push(socket);
    return socket;
  },
}));

/**
 * « Déconnecter les autres appareils », des deux côtés.
 *
 * Ici, une réponse perdue ne doit jamais coûter le compte à celui qui appuie. Là,
 * l'autre appareil doit comprendre pourquoi il n'a plus rien.
 */

const player = (email: string | null = null): PublicUser => ({
  id: 'u_alice',
  pseudo: 'Alice',
  avatar: '⚡',
  photo: null,
  email,
  isGuest: email === null,
});
const TOKEN = 'entete.charge.signature-de-alice-0001';
const FRESH = 'entete.charge.signature-de-alice-0002';
const STATS = { gamesPlayed: 0, gamesWon: 0, zapsCalled: 0, zapsWon: 0, bestRound: 0 };

const NEW_TOKEN = 'POST /api/auth/devices/token';
const SIGN_OUT = 'POST /api/auth/devices/sign-out-others';
const ME = 'GET /api/me';
const CLAIM = 'POST /api/auth/handoff/claim';
const BUTTON = 'Déconnecter les autres appareils';
const AWAY = 'Votre compte a été déconnecté de cet appareil';

/** Par « MÉTHODE /adresse ». Absente : pas de réseau. */
let server: Record<string, () => Response>;
let asked: { route: string; body: unknown; bearer: string }[];
let browser: ReturnType<typeof fakeBrowser>;
const calls = (route: string) => asked.filter((call) => call.route === route);
const signedOut = () => Response.json({ error: 'INVALID_TOKEN', signedOut: true }, { status: 401 });

beforeEach(() => {
  vi.useFakeTimers();
  browser = fakeBrowser();
  asked = [];
  followed.with = [];
  server = {
    'GET /api/auth/mail-status': () => Response.json({ enabled: true }),
    [ME]: () => Response.json({ user: player(), stats: STATS }),
    [NEW_TOKEN]: () => Response.json({ token: FRESH }),
    [SIGN_OUT]: () => Response.json({ ok: true }),
  };
  vi.stubGlobal('navigator', { userAgent: 'Android', vendor: 'Google Inc.', platform: 'Linux' });
  vi.stubGlobal('fetch', async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
    const route = `${init.method ?? 'GET'} ${url}`;
    asked.push({
      route,
      body: init.body ? JSON.parse(init.body) : undefined,
      bearer: init.headers?.authorization?.replace('Bearer ', '') ?? '',
    });
    if (!server[route]) throw new TypeError('Failed to fetch');
    return server[route]();
  });
  useSession.setState({ user: null, loading: true, unreachable: false, signedOut: null });
});
afterEach(() => {
  closeScreens();
  place.params = {};
  useCodeWatch.getState().dismiss();
  closeSocket();
  clearToken();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** L'application ouverte, compte en main. */
async function openApp(user = player()) {
  browser.storage.set('zapzap.token', TOKEN);
  server[ME] = () => Response.json({ user, stats: STATS });
  useSession.getState().restore();
  await vi.advanceTimersByTimeAsync(0);
  followed.with = [];
}
const stored = () => browser.storage.get('zapzap.token');
const press = async (screen: ReturnType<typeof openScreen>, name = BUTTON) => {
  await screen.press(name);
  await vi.advanceTimersByTimeAsync(0);
  await settle();
};

describe('sur l’appareil qui appuie', () => {
  it('range la clé neuve, puis seulement ferme les autres', async () => {
    await openApp();
    const screen = openScreen(Profile);
    expect(screen.text()).toContain('se fermera partout ailleurs');
    server[SIGN_OUT] = () => {
      expect(stored()).toBe(FRESH);
      expect(followed.with).toEqual([]);
      return Response.json({ ok: true });
    };
    await press(screen);
    expect(calls(NEW_TOKEN).map((call) => call.bearer)).toEqual([TOKEN]);
    expect(calls(SIGN_OUT)).toMatchObject([{ bearer: FRESH, body: { socket: 'connexion-d-ici' } }]);
    expect(screen.text()).toContain('n’est plus ouvert qu’ici');
    // Les abonnements du compte sont tous partis : celui d'ici se remet après coup.
    expect(followed.with).toEqual([FRESH]);
    expect((wire.sockets.at(-1) as FakeSocket).auth.token).toBe(FRESH);
    expect(useSession.getState().user?.pseudo).toBe('Alice');
  });

  it('hors ligne : le dit, et rien n’a changé', async () => {
    await openApp();
    delete server[NEW_TOKEN];
    const screen = openScreen(Profile);
    await press(screen);
    expect(screen.alerts()).toEqual(['Pas de connexion au serveur.']);
    expect(stored()).toBe(TOKEN);
  });

  it('réponse perdue au second temps : la clé gardée est la neuve, et l’on peut recommencer', async () => {
    await openApp();
    const answer = server[SIGN_OUT];
    delete server[SIGN_OUT];
    const screen = openScreen(Profile);
    await press(screen);
    expect(screen.alerts()).toEqual(['Pas de connexion au serveur.']);
    expect(stored()).toBe(FRESH);
    // Sinon l'abonnement partirait avec les autres, si la demande arrivait en retard.
    expect(followed.with).toEqual([]);
    server[SIGN_OUT] = answer;
    await press(screen);
    expect(screen.text()).toContain('n’est plus ouvert qu’ici');
  });

  it('une vérification de l’ancienne clé, encore en vol, ne ferme rien', async () => {
    await openApp();
    const socket = wire.sockets.at(-1) as FakeSocket;
    socket.accept();
    let late!: (res: Response) => void;
    server[ME] = () => new Promise<Response>((resolve) => (late = resolve)) as unknown as Response;
    useSession.getState().restore();
    await vi.advanceTimersByTimeAsync(0);
    await useSession.getState().signOutOthers();
    late(signedOut());
    server[ME] = () => Response.json({ user: player(), stats: STATS });
    await vi.advanceTimersByTimeAsync(0);
    expect(stored()).toBe(FRESH);
    expect(useSession.getState()).toMatchObject({ user: { pseudo: 'Alice' }, signedOut: null });
    // Ni la partie en cours.
    expect(socket.connected).toBe(true);
  });

  it('un autre onglet a changé de compte entre-temps : le sien reste', async () => {
    await openApp();
    const other = { ...player(), id: 'u_bruno', pseudo: 'Bruno' };
    server[NEW_TOKEN] = () => {
      storeToken('entete.charge.signature-de-bruno-0009');
      storeProfile('entete.charge.signature-de-bruno-0009', other);
      return Response.json({ token: FRESH });
    };
    await useSession.getState().signOutOthers();
    expect(stored()).toBe('entete.charge.signature-de-bruno-0009');
    expect(calls(SIGN_OUT)).toHaveLength(0);
  });

  it('se fait aussi depuis l’avis « un code a servi », qui laisse la place au résultat', async () => {
    await openApp();
    codeShown('u_alice', 'c1');
    server['GET /api/auth/code/c1'] = () => Response.json({ state: 'used' });
    await vi.advanceTimersByTimeAsync(6_000);
    const screen = openScreen(CodeUsed);
    await press(screen);
    expect(calls(SIGN_OUT)).toHaveLength(1);
    expect(screen.alerts()).toEqual([expect.stringContaining('n’est plus ouvert qu’ici')]);
    expect(screen.buttons()).toEqual(['Fermer']);
    await screen.press('Fermer');
    expect(screen.alerts()).toEqual([]);
    expect(useCodeWatch.getState()).toMatchObject({ used: false, live: null });
  });
});

describe('sur un appareil entré par un code, pendant trois jours', () => {
  const UNTIL = Date.UTC(2026, 11, 25, 14, 31, 30);
  const DELETE = 'Supprimer mon compte';
  /** Le jeton tel que le serveur le signe : la date se lit dedans. */
  const heldToken = (until: number) =>
    `entete.${Buffer.from(JSON.stringify({ sub: 'u_alice', heldUntil: until })).toString('base64url')}.signature-0003`;
  const WHY = 'Ce compte a été ouvert ici avec un code.';
  const WHEN = 'Possible ici à partir du 25 décembre';

  async function openHeld(until = UNTIL) {
    await openApp();
    storeToken(heldToken(until));
  }
  beforeEach(() => void vi.setSystemTime(UNTIL - 60_000));

  it('les gestes qui attendent sont éteints : la raison une fois, en tête, et la date sous chacun', async () => {
    await openHeld();
    const screen = openScreen(Profile);
    await settle();
    expect([screen.button(BUTTON).disabled, screen.button(DELETE).disabled]).toEqual([true, true]);
    expect(screen.buttons()).not.toContain('Envoyer');
    const text = screen.text();
    expect(text.split(WHY)).toHaveLength(2);
    expect(text.indexOf(WHY)).toBeLessThan(text.indexOf(WHEN));
    // Déconnecter les autres, rattacher une adresse, emporter ses données, supprimer.
    expect(text.split(WHEN)).toHaveLength(5);
    expect(screen.button('Télécharger mes données').disabled).toBe(true);
    // Arrondie à la minute d'après : à l'heure dite, c'est bien possible.
    const time = new Intl.DateTimeFormat('fr', { hour: 'numeric', minute: '2-digit' }).format(UNTIL + 30_000);
    expect(text).toMatch(new RegExp(`à partir du 25 décembre\\D+${time}\\.`));
    expect(screen.button('Enregistrer').disabled).toBeFalsy();
    expect(screen.button('Afficher un code').disabled).toBeFalsy();
  });

  it('ils se rallument d’eux-mêmes à l’heure dite', async () => {
    await openHeld();
    const screen = openScreen(Profile);
    await vi.advanceTimersByTimeAsync(60_000);
    expect([screen.button(BUTTON).disabled, screen.button(DELETE).disabled]).toEqual([false, false]);
    expect(screen.buttons()).toContain('Envoyer');
    expect(screen.text()).not.toContain(WHY);
    expect(screen.text()).not.toContain('Possible ici');
  });

  it('dans l’avis « un code a servi » aussi', async () => {
    await openHeld();
    useCodeWatch.setState({ used: true });
    const screen = openScreen(CodeUsed);
    expect(screen.button(BUTTON).disabled).toBe(true);
    expect(screen.text()).toContain(WHY);
  });

  it('horloge de l’appareil en avance : le refus du serveur s’explique, à chaque bouton', async () => {
    await openHeld(UNTIL - 120_000);
    const refuse = () => Response.json({ error: 'CODE_DEVICE', until: UNTIL }, { status: 403 });
    for (const route of [NEW_TOKEN, 'POST /api/auth/magic-link', 'DELETE /api/me']) server[route] = refuse;
    const said = expect.stringContaining('il y a moins de trois jours');
    const screen = openScreen(Profile);
    await press(screen);
    expect(screen.alerts()).toEqual([said]);
    screen.fill('Votre adresse e-mail', 'alice@exemple.test');
    await press(screen, 'Envoyer');
    expect(screen.alerts()).toEqual([said, said]);
    await press(screen, DELETE);
    await press(screen, 'Confirmer la suppression définitive');
    expect(screen.alerts()).toEqual([said, said, said]);
    expect(stored()).toBe(heldToken(UNTIL - 120_000));
  });
});

describe('sur l’appareil déconnecté', () => {
  const openSignIn = () => openScreen(() => SignIn({ onSubmit: async () => {} }));

  it('en pleine partie : la connexion tombe, et l’écran dit pourquoi', async () => {
    await openApp();
    const socket = wire.sockets.at(-1) as FakeSocket;
    socket.accept();
    browser.storage.set('zapzap.history-cache', JSON.stringify({ userId: 'u_alice', games: [] }));
    server[ME] = signedOut;
    socket.connected = false;
    socket.active = false;
    socket.receive('disconnect', 'io server disconnect');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(useSession.getState()).toMatchObject({ user: null, loading: false });
    expect(browser.storage.has('zapzap.token')).toBe(false);
    expect(browser.storage.has('zapzap.history-cache')).toBe(false);
    const text = openSignIn().text();
    expect(text).toContain(AWAY);
    expect(text).toContain('touchez « J’ai déjà un compte »');
    expect(text).not.toContain('adresse e-mail');
  });

  it('à sa table, l’explication passe avant « la partie a commencé »', async () => {
    place.params = { code: 'ABCD' };
    server['GET /api/invite/ABCD'] = () => Response.json({ status: 'started' });
    await openApp();
    server[ME] = signedOut;
    useSession.getState().restore();
    await vi.advanceTimersByTimeAsync(0);
    const screen = openSignIn();
    await settle();
    expect(calls('GET /api/invite/ABCD')).toHaveLength(1);
    expect(screen.text()).toContain(AWAY);
    // Le code recopié le ramène à cette table : l'adresse n'a pas changé.
    expect(screen.buttons()).toContain('J’ai déjà un compte');
  });

  it('le dit encore après un rechargement, et plus du tout une fois un compte en main', async () => {
    await openApp();
    server[ME] = signedOut;
    useSession.getState().restore();
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.storage.get('zapzap.signed-out')).toBeTruthy();
    useSession.setState({ signedOut: null });
    useSession.getState().restore();
    await vi.advanceTimersByTimeAsync(0);
    expect(openSignIn().text()).toContain(AWAY);

    useSession.getState().adopt(TOKEN, player());
    expect(browser.storage.has('zapzap.signed-out')).toBe(false);
    expect(useSession.getState().signedOut).toBeNull();
  });

  it('rattaché à une adresse, le compte se rouvre aussi par elle', async () => {
    await openApp(player('alice@exemple.test'));
    server[ME] = signedOut;
    useSession.getState().restore();
    await vi.advanceTimersByTimeAsync(0);
    const text = openSignIn().text();
    expect(text).toContain('adresse e-mail');
    // Cet appareil n'est peut-être plus à lui : l'adresse, elle, n'y reste pas.
    expect([text, ...browser.storage.values()].join(' ')).not.toContain('alice@exemple.test');
  });

  it('un simple refus n’accuse personne', async () => {
    await openApp();
    server[ME] = () => Response.json({ error: 'INVALID_TOKEN' }, { status: 401 });
    useSession.getState().restore();
    await vi.advanceTimersByTimeAsync(0);
    expect(openSignIn().text()).not.toContain('déconnecté');
  });

  it('chez Apple, stockage vidé : le cookie ne rend rien, et l’on sait pourquoi', async () => {
    vi.stubGlobal('navigator', { userAgent: 'iPhone', vendor: 'Apple Computer, Inc.', platform: 'iPhone', standalone: true });
    server[CLAIM] = () => Response.json({ error: 'NO_HANDOFF', signedOut: true }, { status: 404 });
    useSession.getState().restore();
    await vi.advanceTimersByTimeAsync(0);
    expect(useSession.getState()).toMatchObject({ user: null, loading: false });
    const text = openSignIn().text();
    expect(text).toContain(AWAY);
    // Une seule explication à la fois.
    expect(text).not.toContain('Vous jouiez déjà dans Safari');
  });

  it('appuyer trop tard, sur un appareil déjà déconnecté, l’explique aussi', async () => {
    await openApp();
    server[NEW_TOKEN] = signedOut;
    server[ME] = signedOut;
    await press(openScreen(Profile));
    expect(calls(SIGN_OUT)).toHaveLength(0);
    expect(openSignIn().text()).toContain(AWAY);
  });
});
