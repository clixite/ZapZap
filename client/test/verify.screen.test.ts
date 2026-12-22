import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { clearToken } from '../src/api';
import { VerifyEmail } from '../src/screens/VerifyEmail';
import { useSession } from '../src/store/session';
import { FakeSocket, fakeBrowser } from './browser';
import { closeScreens, openScreen, place, settle } from './screen';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
vi.mock('../src/push', () => ({ followAccount: async () => {} }));
vi.mock('socket.io-client', () => ({ io: (options: { auth: { token: string } }) => new FakeSocket(options) }));

/**
 * Un lien reçu par e-mail s'ouvre là où l'e-mail se lit : souvent un appareil qui
 * a déjà un compte. Comme pour un code recopié, celui-là ne se quitte que si le
 * joueur le choisit, en sachant ce qu'il perd.
 */

const player = (id: string, pseudo: string, email: string | null = null): PublicUser => ({
  id,
  pseudo,
  avatar: '⚡',
  photo: null,
  email,
  isGuest: email === null,
});
const ALICE = player('u_alice', 'Alice', 'alice@exemple.test');
const ZOE = player('u_zoe', 'Zoé');
const HIS_TOKEN = 'entete.charge.signature-de-alice-0001';
const MY_TOKEN = 'entete.charge.signature-de-zoe-00002';
const LINK = 'lien-recu-par-courriel-0123456789abcdef0001';

let server: Record<string, () => Response>;
let asked: { route: string; body: unknown; bearer: string; device: string }[];
let browser: ReturnType<typeof fakeBrowser>;

const PEEK = 'POST /api/auth/link/peek';
const OPEN = `GET /api/auth/verify?t=${LINK}`;
const ERASE = 'DELETE /api/me';
const calls = (route: string) => asked.filter((call) => call.route === route);
const expired = () => Response.json({ error: 'LINK_EXPIRED' }, { status: 400 });

beforeEach(() => {
  vi.useFakeTimers();
  browser = fakeBrowser();
  asked = [];
  place.visited = [];
  place.search = `t=${LINK}`;
  server = {
    [PEEK]: () =>
      Response.json({ opens: { id: 'u_alice', pseudo: 'Alice', games: 143 }, here: { id: 'u_zoe', games: 12, playing: false } }),
    [OPEN]: () => Response.json({ token: HIS_TOKEN, user: ALICE }),
    [ERASE]: () => Response.json({ ok: true }),
  };
  vi.stubGlobal('location', { assign: vi.fn(), reload: vi.fn() });
  vi.stubGlobal('navigator', { userAgent: 'Android', vendor: 'Google Inc.', platform: 'Linux' });
  vi.stubGlobal('fetch', async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
    const route = `${init.method ?? 'GET'} ${url}`;
    asked.push({
      route,
      body: init.body ? JSON.parse(init.body) : undefined,
      bearer: init.headers?.authorization?.replace('Bearer ', '') ?? '',
      device: init.headers?.['x-zapzap-device'] ?? '',
    });
    if (!server[route]) throw new TypeError('Failed to fetch');
    return server[route]();
  });
  useSession.setState({ user: null });
});
afterEach(() => {
  closeScreens();
  clearToken();
  place.search = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const flush = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await settle();
};
async function follow(user: PublicUser | null = ZOE) {
  if (user) browser.storage.set('zapzap.token', MY_TOKEN);
  useSession.setState({ user });
  const screen = openScreen(VerifyEmail);
  await flush();
  return screen;
}
const kept = () => browser.storage.get('zapzap.token');

it('sans compte ici, le lien s’ouvre aussitôt', async () => {
  await follow(null);
  expect(calls(PEEK)).toHaveLength(0);
  expect(kept()).toBe(HIS_TOKEN);
  expect(place.visited).toEqual(['/']);
});

it('le lien du compte d’ici, qui y rattache son adresse, ne demande rien', async () => {
  server[PEEK] = () => Response.json({ opens: { id: 'u_zoe', pseudo: 'Zoé', games: 12 }, here: { id: 'u_zoe', games: 12, playing: false } });
  server[OPEN] = () => Response.json({ token: HIS_TOKEN, user: { ...ZOE, email: 'zoe@exemple.test', isGuest: false } });
  await follow();
  expect(useSession.getState().user?.email).toBe('zoe@exemple.test');
  expect(place.visited).toEqual(['/']);
});

describe('un autre compte est déjà ici', () => {
  const BOX = 'Supprimer aussi le compte Zoé';

  it('rien ne s’ouvre avant qu’il l’ait choisi, en sachant ce qu’il quitte', async () => {
    const screen = await follow();
    expect(calls(PEEK)).toMatchObject([{ bearer: MY_TOKEN, body: { link: LINK } }]);
    expect(calls(OPEN)).toHaveLength(0);
    expect(kept()).toBe(MY_TOKEN);
    expect(place.visited).toEqual([]);
    const text = screen.text();
    expect(text).toContain('Ce lien ouvre un autre compte : Alice, 143 parties');
    expect(text).toContain('Zoé, 12 parties');
    expect(text).toContain('vous n’aurez plus aucun moyen de le rouvrir');
    expect(screen.box(BOX)!.checked).toBe(false);

    await screen.press('Remplacer par Alice');
    await flush();
    expect(kept()).toBe(HIS_TOKEN);
    expect(useSession.getState().user?.pseudo).toBe('Alice');
    expect(calls(ERASE)).toHaveLength(0);
    expect(place.visited).toEqual(['/']);
  });

  it('le garder laisse le lien intact', async () => {
    const screen = await follow();
    await screen.press('Garder Zoé');
    expect(calls(OPEN)).toHaveLength(0);
    expect(kept()).toBe(MY_TOKEN);
    expect(place.visited).toEqual(['/']);
  });

  it('le supprimer aussi, avec sa propre clé, une fois l’autre ouvert', async () => {
    const screen = await follow();
    screen.box(BOX)!.press();
    await screen.press('Supprimer Zoé et ouvrir Alice');
    await flush();
    expect(calls(ERASE).map((call) => call.bearer)).toEqual([MY_TOKEN]);
    const order = asked.map((call) => call.route);
    expect(order.indexOf(OPEN)).toBeLessThan(order.indexOf(ERASE));
    expect(kept()).toBe(HIS_TOKEN);
  });

  it('avec une adresse, il se rouvre : on le dit, sans proposer de le supprimer', async () => {
    const screen = await follow(player('u_zoe', 'Zoé', 'zoe@exemple.test'));
    expect(screen.text()).toContain('un lien envoyé à cette adresse peut le rouvrir');
    expect(screen.box(BOX)).toBeNull();
  });

  it('périmé pendant qu’il réfléchissait : on le dit, et rien n’a changé', async () => {
    const screen = await follow();
    screen.box(BOX)!.press();
    server[OPEN] = expired;
    await screen.press('Supprimer Zoé et ouvrir Alice');
    await flush();
    expect(screen.text()).toContain('Lien invalide ou expiré');
    expect(calls(ERASE)).toHaveLength(0);
    expect(kept()).toBe(MY_TOKEN);
  });

  it('une réponse perdue se redemande avec la même preuve', async () => {
    const screen = await follow();
    const answer = server[OPEN]!;
    delete server[OPEN];
    await screen.press('Remplacer par Alice');
    await flush();
    expect(screen.alerts()).toEqual(['Pas de connexion au serveur.']);
    expect(kept()).toBe(MY_TOKEN);
    server[OPEN] = answer;
    await screen.press('Remplacer par Alice');
    await flush();
    expect(new Set([...calls(PEEK), ...calls(OPEN)].map((call) => call.device)).size).toBe(1);
    expect(kept()).toBe(HIS_TOKEN);
  });

  it('serveur muet : on attend, sans rien ouvrir', async () => {
    const answer = server[PEEK]!;
    delete server[PEEK];
    const screen = await follow();
    expect(screen.text()).toContain('Le lien ne peut pas encore être vérifié');
    expect(calls(OPEN)).toHaveLength(0);
    server[PEEK] = answer;
    await screen.press('Réessayer maintenant');
    await flush();
    expect(screen.buttons()).toContain('Garder Zoé');
  });

  it('un lien périmé se dit tout de suite', async () => {
    server[PEEK] = expired;
    const screen = await follow();
    expect(screen.text()).toContain('Lien invalide ou expiré');
    expect(kept()).toBe(MY_TOKEN);
  });

  it('un compte arrivé dans un autre onglet pendant la vérification n’est pas remplacé non plus', async () => {
    const answer = server[OPEN]!;
    server[OPEN] = () => {
      browser.storage.set('zapzap.token', MY_TOKEN);
      useSession.setState({ user: ZOE });
      return answer();
    };
    const screen = await follow(null);
    expect(kept()).toBe(MY_TOKEN);
    expect(screen.buttons()).toContain('Garder Zoé');
  });
});

it('le compte d’ici n’existe plus : il n’y a rien à garder', async () => {
  server[PEEK] = () => Response.json({ error: 'INVALID_TOKEN' }, { status: 401 });
  await follow();
  expect(kept()).toBe(HIS_TOKEN);
});
