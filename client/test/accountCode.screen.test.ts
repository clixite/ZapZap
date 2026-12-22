import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { codeShown, followCode, useCodeWatch } from '../src/accountCode';
import { clearToken } from '../src/api';
import { SignIn } from '../src/components/SignIn';
import { CodeUsed } from '../src/components/CodeUsed';
import { Profile } from '../src/screens/Profile';
import { useNarrator } from '../src/store/narrator';
import { useSession } from '../src/store/session';
import { FakeSocket, fakeBrowser } from './browser';
import { closeScreens, openScreen, place, settle } from './screen';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
vi.mock('../src/push', () => ({ usePushSubscription: () => ({ state: 'unsupported' }), followAccount: async () => {} }));
vi.mock('socket.io-client', () => ({ io: (options: { auth: { token: string } }) => new FakeSocket(options) }));

/**
 * Un code affiché d'un côté, recopié de l'autre.
 *
 * Deux choses à ne pas rater : quitter un compte sans savoir qu'on ne pourra pas
 * y revenir, et se faire prendre le sien sans rien en voir.
 */

const player = (id: string, pseudo: string, email: string | null = null): PublicUser => ({
  id,
  pseudo,
  avatar: '⚡',
  photo: null,
  email,
  isGuest: email === null,
});
const ALICE = player('u_alice', 'Alice');
const ZOE = player('u_zoe', 'Zoé');
const HIS_TOKEN = 'entete.charge.signature-de-alice-0001';
const MY_TOKEN = 'entete.charge.signature-de-zoe-00002';

/** Par « MÉTHODE /adresse ». Absente : pas de réseau. */
let server: Record<string, () => Response>;
let asked: { route: string; body: unknown; bearer: string; device: string }[];
let browser: ReturnType<typeof fakeBrowser>;

const SHOW = 'POST /api/auth/code';
const PEEK = 'POST /api/auth/code/peek';
const OPEN = 'POST /api/auth/code/open';
const STATE = 'GET /api/auth/code/c1';
const ERASE = 'DELETE /api/me';
const calls = (route: string) => asked.filter((call) => call.route === route);
const refused = () => Response.json({ error: 'CODE_REFUSED' }, { status: 400 });

beforeEach(() => {
  vi.useFakeTimers();
  browser = fakeBrowser();
  asked = [];
  place.visited = [];
  server = {
    'GET /api/auth/mail-status': () => Response.json({ enabled: true }),
    [SHOW]: () => Response.json({ id: 'c1', code: 'K7M4PQ2X' }),
    [STATE]: () => Response.json({ state: 'live' }),
    [PEEK]: () => Response.json({ opens: { id: 'u_alice', pseudo: 'Alice', games: 143 }, here: { games: 12, playing: false } }),
    [OPEN]: () => Response.json({ token: HIS_TOKEN, user: ALICE }),
    [ERASE]: () => Response.json({ ok: true }),
  };
  vi.stubGlobal('location', { assign: vi.fn(), reload: vi.fn() });
  vi.stubGlobal('navigator', { userAgent: 'Android', vendor: 'Google Inc.', platform: 'Linux' });
  vi.stubGlobal(
    'fetch',
    async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
      const route = `${init.method ?? 'GET'} ${url}`;
      asked.push({
        route,
        body: init.body ? JSON.parse(init.body) : undefined,
        bearer: init.headers?.authorization?.replace('Bearer ', '') ?? '',
        device: init.headers?.['x-zapzap-device'] ?? '',
      });
      if (!server[route]) throw new TypeError('Failed to fetch');
      return server[route]();
    },
  );
  useNarrator.setState({ lines: [] });
  useSession.setState({ user: null });
});
afterEach(() => {
  closeScreens();
  useCodeWatch.getState().dismiss();
  clearToken();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const FIELD = 'Code de l’autre appareil';
const submit = async (screen: ReturnType<typeof openScreen>) => {
  await screen.submit();
  await vi.advanceTimersByTimeAsync(0);
  await settle();
};

describe('sans compte ici', () => {
  const openSignIn = async () => {
    const screen = openScreen(() => SignIn({ onSubmit: async () => {} }));
    await settle();
    return screen;
  };

  it('le code recopié ouvre le compte', async () => {
    const screen = await openSignIn();
    await screen.press('J’ai déjà un compte');
    expect(screen.text()).toContain('touchez « Afficher un code »');
    screen.fill(FIELD, 'k7m4 pq2x');
    await submit(screen);
    expect(calls(OPEN)).toMatchObject([{ body: { code: 'k7m4 pq2x' } }]);
    expect(calls(OPEN)[0]!.device).toMatch(/^[\w-]{43,}$/);
    expect(useSession.getState().user?.pseudo).toBe('Alice');
    expect(browser.storage.get('zapzap.token')).toBe(HIS_TOKEN);
    // De quoi redemander la même réponse, pas de quoi ouvrir le compte.
    expect([...browser.storage.values()].join(' ').toUpperCase()).not.toMatch(/K7M4/);
  });

  it('un refus se lit sous le champ, garde ce qui est tapé, et s’efface en corrigeant', async () => {
    server[OPEN] = refused;
    const screen = await openSignIn();
    await screen.press('J’ai déjà un compte');
    screen.fill(FIELD, 'K7M4 PQ2Y');
    await submit(screen);
    expect(screen.alerts()).toEqual(['Ce code est faux ou périmé. Vérifiez-le, ou affichez-en un nouveau.']);
    expect(screen.field(FIELD)).toMatchObject({ value: 'K7M4 PQ2Y', 'aria-invalid': true });
    delete server[OPEN];
    await submit(screen);
    expect(screen.alerts()).toEqual(['Pas de connexion au serveur.']);
    expect(useSession.getState().user).toBeNull();
  });

  it('réessayer après une réponse perdue présente la même preuve', async () => {
    const screen = await openSignIn();
    await screen.press('J’ai déjà un compte');
    screen.fill(FIELD, 'K7M4 PQ2X');
    const answer = server[OPEN]!;
    delete server[OPEN];
    await submit(screen);
    server[OPEN] = answer;
    await submit(screen);
    const [first, second] = calls(OPEN);
    expect(second!.device).toBe(first!.device);
    expect(useSession.getState().user?.pseudo).toBe('Alice');
  });

  it('un compte créé entre-temps dans un autre onglet n’est pas remplacé', async () => {
    const screen = await openSignIn();
    await screen.press('J’ai déjà un compte');
    screen.fill(FIELD, 'K7M4 PQ2X');
    browser.storage.set('zapzap.token', MY_TOKEN);
    await submit(screen);
    expect(calls(OPEN)).toHaveLength(0);
    expect(browser.storage.get('zapzap.token')).toBe(MY_TOKEN);
  });

  it('on revient au choix d’un nom', async () => {
    const screen = await openSignIn();
    await screen.press('J’ai déjà un compte');
    expect(screen.button('Retrouver mon compte').disabled).toBe(true);
    await screen.press('Créer plutôt un nouveau compte');
    expect(screen.field('Votre pseudo')).toBeTruthy();
  });
});

describe('dans le profil', () => {
  const openProfile = async (user = ZOE) => {
    browser.storage.set('zapzap.token', MY_TOKEN);
    useSession.setState({ user });
    const screen = openScreen(Profile);
    await settle();
    return screen;
  };

  it('le code n’apparaît que si on le demande, et pas au retour', async () => {
    const screen = await openProfile();
    expect(calls(SHOW)).toHaveLength(0);
    await screen.press('Afficher un code');
    expect(screen.text()).toContain('K7M4 PQ2X');
    expect(screen.text()).toContain('Ne le donnez à personne');
    screen.close();
    const again = await openProfile();
    expect(again.text()).not.toContain('K7M4');
    expect(calls(SHOW)).toHaveLength(1);
  });

  it('un code qui ne s’affiche pas le dit', async () => {
    delete server[SHOW];
    const screen = await openProfile();
    await screen.press('Afficher un code');
    expect(screen.alerts()).toEqual(['Pas de connexion au serveur.']);
  });

  it('périmé, il disparaît', async () => {
    const screen = await openProfile();
    await screen.press('Afficher un code');
    server[STATE] = () => Response.json({ state: 'gone' });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(screen.text()).not.toContain('K7M4');
    expect(screen.buttons()).toContain('Afficher un code');
    expect(screen.alerts()).toEqual([]);
  });

  it('servi, il laisse la place à un signe, dit aussi à voix haute', async () => {
    const screen = await openProfile();
    await screen.press('Afficher un code');
    server[STATE] = () => Response.json({ state: 'used' });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(screen.text()).not.toContain('K7M4');
    expect(screen.alerts()).toEqual([expect.stringContaining('ouvert sur un autre appareil')]);
  });

  const enter = async (screen: ReturnType<typeof openScreen>) => {
    await screen.press('J’ai un code d’un autre appareil');
    screen.fill(FIELD, 'K7M4 PQ2X');
    await submit(screen);
  };

  it('remplacer dit à qui est le code, ce qu’on quitte, et qu’on ne pourra pas y revenir', async () => {
    const screen = await openProfile();
    await enter(screen);
    expect(calls(PEEK)).toMatchObject([{ bearer: MY_TOKEN, body: { code: 'K7M4 PQ2X' } }]);
    expect(calls(OPEN)).toHaveLength(0);
    const text = screen.text();
    expect(text).toContain('Alice, 143 parties');
    expect(text).toContain('Zoé, 12 parties');
    expect(text).toContain('vous n’aurez plus aucun moyen de le rouvrir');
    expect(text).not.toContain('Une partie est en cours');

    await screen.press('Remplacer par Alice');
    await vi.advanceTimersByTimeAsync(0);
    expect(useSession.getState().user?.pseudo).toBe('Alice');
    expect(browser.storage.get('zapzap.token')).toBe(HIS_TOKEN);
    expect(place.visited).toEqual(['/']);
  });

  it('dit d’abord qu’une partie est en cours sur ce compte', async () => {
    server[PEEK] = () => Response.json({ opens: { id: 'u_alice', pseudo: 'Alice', games: 143 }, here: { games: 12, playing: true } });
    const screen = await openProfile();
    await enter(screen);
    const text = screen.text();
    expect(text.indexOf('Une partie est en cours')).toBeGreaterThan(-1);
    expect(text.indexOf('Une partie est en cours')).toBeLessThan(text.indexOf('Remplacer par Alice'));
  });

  it('avec une adresse e-mail, le compte quitté se rouvre : on le dit', async () => {
    const screen = await openProfile(player('u_zoe', 'Zoé', 'zoe@exemple.test'));
    await enter(screen);
    expect(screen.text()).toContain('zoe@exemple.test : un lien envoyé à cette adresse peut le rouvrir');
    expect(screen.text()).not.toContain('plus aucun moyen');
  });

  it('… sauf si ce serveur n’envoie pas d’e-mails', async () => {
    server['GET /api/auth/mail-status'] = () => Response.json({ enabled: false });
    const screen = await openProfile(player('u_zoe', 'Zoé', 'zoe@exemple.test'));
    await enter(screen);
    expect(screen.text()).toContain('plus aucun moyen');
  });

  const BOX = 'Supprimer aussi le compte Zoé';

  it('supprimer aussi le compte quitté se propose, sans jamais être choisi d’avance', async () => {
    const screen = await openProfile();
    await enter(screen);
    expect(screen.box(BOX)!.checked).toBe(false);
    expect(screen.buttons()).toContain('Remplacer par Alice');

    screen.box(BOX)!.press();
    // Le bouton dit ce qu'il fera, et l'avertissement est celui de la zone rouge du profil.
    expect(screen.buttons()).toContain('Supprimer Zoé et ouvrir Alice');
    expect(screen.buttons()).not.toContain('Remplacer par Alice');
    expect(screen.text().split('C’est définitif.')).toHaveLength(3);
    expect(screen.text()).not.toContain('ne le supprime pas');

    // On change d'avis : remplacer ne supprime rien.
    screen.box(BOX)!.press();
    expect(screen.text()).toContain('ne le supprime pas');
    await screen.press('Remplacer par Alice');
    await vi.advanceTimersByTimeAsync(0);
    expect(useSession.getState().user?.pseudo).toBe('Alice');
    expect(calls(ERASE)).toHaveLength(0);
  });

  it('choisi, il part avec sa propre clé, une fois l’autre ouvert', async () => {
    vi.stubGlobal('navigator', { userAgent: 'iPhone', vendor: 'Apple Computer, Inc.', platform: 'iPhone' });
    const screen = await openProfile();
    await enter(screen);
    screen.box(BOX)!.press();
    await screen.press('Supprimer Zoé et ouvrir Alice');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls(ERASE).map((call) => call.bearer)).toEqual([MY_TOKEN]);
    const order = asked.map((call) => call.route);
    expect(order.indexOf(OPEN)).toBeLessThan(order.indexOf(ERASE));
    // Le serveur vient d'oublier ce navigateur : il doit réapprendre le nouveau compte ensuite.
    const remembered = asked.map((call) => `${call.route} ${call.bearer}`).lastIndexOf(`POST /api/auth/handoff ${HIS_TOKEN}`);
    expect(remembered).toBeGreaterThan(order.indexOf(ERASE));
    expect(browser.storage.get('zapzap.token')).toBe(HIS_TOKEN);
    expect(useSession.getState().user?.pseudo).toBe('Alice');
    expect(place.visited).toEqual(['/']);
  });

  it('un code périmé ne supprime rien', async () => {
    const screen = await openProfile();
    await enter(screen);
    screen.box(BOX)!.press();
    server[OPEN] = refused;
    await screen.press('Supprimer Zoé et ouvrir Alice');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls(ERASE)).toHaveLength(0);
    expect(browser.storage.get('zapzap.token')).toBe(MY_TOKEN);
  });

  it('une suppression manquée se dit, garde le compte ici, et se recommence', async () => {
    server['GET /api/me'] = () => Response.json({ user: ZOE });
    const screen = await openProfile();
    await enter(screen);
    screen.box(BOX)!.press();
    const erased = server[ERASE]!;
    delete server[ERASE];
    await screen.press('Supprimer Zoé et ouvrir Alice');
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(screen.alerts()).toEqual(['Pas de connexion au serveur.']);
    expect(browser.storage.get('zapzap.token')).toBe(MY_TOKEN);
    expect(useSession.getState().user?.pseudo).toBe('Zoé');
    expect(place.visited).toEqual([]);

    server[ERASE] = erased;
    await screen.press('Supprimer Zoé et ouvrir Alice');
    await vi.advanceTimersByTimeAsync(0);
    // Le même code, redemandé par le même appareil : le serveur redonne la même réponse.
    const [first, second] = calls(OPEN);
    expect(second!.device).toBe(first!.device);
    expect(useSession.getState().user?.pseudo).toBe('Alice');
  });

  it('un autre onglet a changé de compte : le sien n’est pas supprimé', async () => {
    const screen = await openProfile();
    await enter(screen);
    screen.box(BOX)!.press();
    browser.storage.set('zapzap.token', HIS_TOKEN);
    browser.storage.set('zapzap.profile', JSON.stringify({ token: HIS_TOKEN.slice(-16), user: ALICE }));
    await screen.press('Supprimer Zoé et ouvrir Alice');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls(ERASE)).toHaveLength(0);
    expect(browser.storage.get('zapzap.token')).toBe(HIS_TOKEN);
  });

  it('ne se propose ni quand un e-mail peut le rouvrir, ni tant que cet appareil attend ses trois jours', async () => {
    const mailed = await openProfile(player('u_zoe', 'Zoé', 'zoe@exemple.test'));
    await enter(mailed);
    expect(mailed.box(BOX)).toBeNull();
    closeScreens();

    const claims = btoa(JSON.stringify({ heldUntil: Date.now() + 86_400_000 }));
    browser.storage.set('zapzap.token', `entete.${claims}.signature-de-zoe-00002`);
    useSession.setState({ user: ZOE });
    const held = openScreen(Profile);
    await settle();
    await enter(held);
    expect(held.buttons()).toContain('Remplacer par Alice');
    expect(held.box(BOX)).toBeNull();
  });

  it('garder son compte n’a rien consommé', async () => {
    const screen = await openProfile();
    await enter(screen);
    await screen.press('Garder Zoé');
    expect(calls(OPEN)).toHaveLength(0);
    expect(browser.storage.get('zapzap.token')).toBe(MY_TOKEN);
    expect(screen.buttons()).toContain('Afficher un code');
  });

  it('son propre code ne remplace rien', async () => {
    server[PEEK] = () => Response.json({ opens: { id: 'u_zoe', pseudo: 'Zoé', games: 12 }, here: { games: 12, playing: false } });
    const screen = await openProfile();
    await enter(screen);
    expect(screen.alerts()).toEqual(['Ce code ouvre le compte que vous utilisez déjà ici.']);
    expect(screen.buttons()).not.toContain('Remplacer par Zoé');
  });

  it('périmé pendant qu’on réfléchissait : on le dit, et rien n’a changé', async () => {
    const screen = await openProfile();
    await enter(screen);
    server[OPEN] = refused;
    await screen.press('Remplacer par Alice');
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.alerts()).toEqual(['Ce code est faux ou périmé. Vérifiez-le, ou affichez-en un nouveau.']);
    expect(useSession.getState().user?.pseudo).toBe('Zoé');
    expect(browser.storage.get('zapzap.token')).toBe(MY_TOKEN);
  });
});

describe('« un code a servi »', () => {
  const notice = () => openScreen(CodeUsed).alerts();

  it('attend le joueur parti entre-temps, et revient jusqu’à ce qu’il l’ait lu', async () => {
    codeShown('u_zoe', 'c1');
    browser.show(false);
    server[STATE] = () => Response.json({ state: 'used' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notice()).toEqual([]);

    // L'application rouverte, demain : aussitôt.
    browser.show(true);
    followCode('u_zoe');
    await vi.advanceTimersByTimeAsync(0);
    expect(notice()).toHaveLength(1);
    const asks = calls(STATE).length;
    closeScreens();
    followCode('u_zoe');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notice()).toHaveLength(1);
    expect(calls(STATE)).toHaveLength(asks);

    closeScreens();
    const screen = openScreen(CodeUsed);
    await screen.press('Fermer');
    expect(screen.alerts()).toEqual([]);
    followCode('u_zoe');
    expect(screen.alerts()).toEqual([]);
  });

  it('un nouveau code affiché ne l’efface pas', async () => {
    codeShown('u_zoe', 'c1');
    server[STATE] = () => Response.json({ state: 'used' });
    await vi.advanceTimersByTimeAsync(6_000);
    server['GET /api/auth/code/c2'] = () => Response.json({ state: 'live' });
    codeShown('u_zoe', 'c2');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(notice()).toHaveLength(1);
    closeScreens();

    // Lu : le second code, lui, reste suivi.
    const screen = openScreen(CodeUsed);
    await screen.press('Fermer');
    expect(screen.alerts()).toEqual([]);
    server['GET /api/auth/code/c2'] = () => Response.json({ state: 'used' });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(screen.alerts()).toHaveLength(1);
  });

  it('servi juste avant d’en afficher un autre, il se sait quand même', async () => {
    browser.storage.set('zapzap.token', MY_TOKEN);
    useSession.setState({ user: ZOE });
    codeShown('u_zoe', 'c1');
    server[STATE] = () => Response.json({ state: 'used' });
    server[SHOW] = () => Response.json({ id: 'c2', code: 'H3J4K5M6' });
    server['GET /api/auth/code/c2'] = () => Response.json({ state: 'live' });
    const screen = openScreen(Profile);
    await settle();
    await screen.press('Afficher un code');
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(screen.text()).toContain('H3J4 K5M6');
    expect(screen.alerts()).toEqual([expect.stringContaining('ouvert sur un autre appareil')]);
  });

  it('un autre onglet a affiché un code plus récent : celui d’ici s’éteint, l’autre reste suivi', async () => {
    codeShown('u_zoe', 'c1');
    browser.storage.set('zapzap.code', JSON.stringify({ user: 'u_zoe', id: 'c2', used: false }));
    server[STATE] = () => Response.json({ error: 'NO_CODE' }, { status: 404 });
    server['GET /api/auth/code/c2'] = () => Response.json({ state: 'live' });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(JSON.parse(browser.storage.get('zapzap.code')!)).toMatchObject({ id: 'c2' });
    expect(useCodeWatch.getState().live).toBe('c2');
  });

  it('ne concerne que ce compte', async () => {
    codeShown('u_zoe', 'c1');
    server[STATE] = () => Response.json({ state: 'used' });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(useCodeWatch.getState().used).toBe(true);
    followCode('u_alice');
    expect(notice()).toEqual([]);
  });

  it('un compte refusé cesse de demander', async () => {
    codeShown('u_zoe', 'c1');
    server[STATE] = () => Response.json({ error: 'INVALID_TOKEN' }, { status: 401 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls(STATE)).toHaveLength(1);
  });

  it('une panne ne conclut rien, et l’on cesse de demander quand c’est joué', async () => {
    codeShown('u_zoe', 'c1');
    delete server[STATE];
    await vi.advanceTimersByTimeAsync(20_000);
    expect(notice()).toEqual([]);
    server[STATE] = () => Response.json({ error: 'NO_CODE' }, { status: 404 });
    await vi.advanceTimersByTimeAsync(6_000);
    const asks = calls(STATE).length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls(STATE)).toHaveLength(asks);
  });
});
