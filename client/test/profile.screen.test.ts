import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { Profile } from '../src/screens/Profile';
import { hiddenReceived } from '../src/store/hidden';
import { useNarrator } from '../src/store/narrator';
import { useSession } from '../src/store/session';
import { fakeBrowser } from './browser';
import { closeScreens, openScreen, settle } from './screen';
import { request } from '../src/socket';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
// Pas de notifications ici : le réglage a son histoire dans `scripts/e2e.mjs`.
vi.mock('../src/socket', async (original) => ({
  ...(await original<typeof import('../src/socket')>()),
  request: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../src/push', () => ({ usePushSubscription: () => ({ state: 'unsupported' }) }));

/** Le compte : ce qui s'enregistre, ce qui se dit quand cela échoue, et ce qui s'efface. */

const ALICE: PublicUser = { id: 'u_alice', pseudo: 'Alice', avatar: '⚡', photo: null, email: null, isGuest: true };

/** Ce que le serveur répond, par « MÉTHODE /adresse ». Une fonction absente : pas de réseau. */
let server: Record<string, () => Response>;
let asked: { route: string; body: unknown }[];
let goTo: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  goTo = vi.fn();
  server = { 'GET /api/auth/mail-status': () => Response.json({ enabled: true }) };
  fakeBrowser().storage.set('zapzap.token', 'jeton');
  vi.stubGlobal('location', { assign: goTo });
  vi.stubGlobal('fetch', async (url: string, { method = 'GET', body }: { method?: string; body?: string } = {}) => {
    const route = `${method} ${url}`;
    if (method !== 'GET') asked.push({ route, body: body ? JSON.parse(body) : undefined });
    if (!server[route]) throw new TypeError('Failed to fetch');
    return server[route]();
  });
  useNarrator.setState({ lines: [] });
  useSession.setState({ user: ALICE });
});
afterEach(() => {
  closeScreens();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = async (user: PublicUser | null = ALICE) => {
  useSession.setState({ user });
  const screen = openScreen(Profile);
  await settle();
  return screen;
};
const said = () => useNarrator.getState().lines.map((line) => line.text);

describe('l’identité', () => {
  const PATCH = 'PATCH /api/me';

  it('se remplit quand le compte arrive après l’écran', async () => {
    const screen = await open(null);
    expect(screen.link(/./)).toBe('/');
    useSession.setState({ user: { ...ALICE, avatar: '🦊' } });
    expect(screen.field('Votre pseudo').value).toBe('Alice');
    expect(screen.button('Avatar 🦊')['aria-checked']).toBe(true);
  });

  it('s’enregistre, se dit, et se voit partout', async () => {
    server[PATCH] = () => Response.json({ user: { ...ALICE, pseudo: 'Alix', avatar: '🔥' } });
    const screen = await open();
    screen.fill('Votre pseudo', '  Alix ');
    await screen.press('Avatar 🔥');
    await screen.press('Enregistrer');
    expect(asked).toEqual([{ route: PATCH, body: { pseudo: 'Alix', avatar: '🔥' } }]);
    expect(useSession.getState().user?.pseudo).toBe('Alix');
    expect(said()).toEqual(['Enregistré']);
    expect(screen.buttons()).toContain('Enregistré ✓');
    vi.advanceTimersByTime(2_000);
    expect(screen.buttons()).toContain('Enregistrer');
  });

  it('un pseudo vidé garde l’ancien', async () => {
    server[PATCH] = () => Response.json({ user: ALICE });
    const screen = await open();
    screen.fill('Votre pseudo', '   ');
    await screen.press('Enregistrer');
    expect(asked[0].body).toMatchObject({ pseudo: 'Alice' });
  });

  it('dit qu’il n’a rien enregistré, puis se tait quand cela passe', async () => {
    const screen = await open();
    screen.fill('Votre pseudo', 'Alix');
    await screen.press('Enregistrer');
    expect(screen.alerts()).toEqual(['Quelque chose n’a pas marché. Réessayez.']);
    expect(said()).toEqual([]);
    expect(screen.buttons()).toContain('Enregistrer');
    expect(screen.field('Votre pseudo').value).toBe('Alix');

    server[PATCH] = () => Response.json({ user: { ...ALICE, pseudo: 'Alix' } });
    await screen.press('Enregistrer');
    expect(screen.alerts()).toEqual([]);
  });

  it('dit qui verra la photo avant qu’on ne la choisisse', async () => {
    const screen = await open();
    expect(screen.text()).toContain('À une table ouverte à tout le monde, c’est votre avatar dessiné qui s’affiche.');
    expect(screen.button('Changer la photo de profil')['aria-describedby']).toBe('photo-seen');
  });

  it('ne propose de retirer une photo qu’à celui qui en a une', async () => {
    expect((await open()).buttons()).not.toContain('Retirer la photo, garder l’avatar dessiné');
    closeScreens();
    server['PUT /api/me/photo'] = () => Response.json({ user: ALICE });
    const screen = await open({ ...ALICE, photo: '/api/photo/abc.jpg' });
    await screen.press('Retirer la photo, garder l’avatar dessiné');
    expect(asked).toEqual([{ route: 'PUT /api/me/photo', body: { photo: null } }]);
    expect(useSession.getState().user?.photo).toBeNull();
  });
});

describe('la sauvegarde par e-mail', () => {
  const POST = 'POST /api/auth/magic-link';
  const ADDRESS = 'Votre adresse e-mail';

  it('envoie le lien, et le dit', async () => {
    server[POST] = () => Response.json({ ok: true });
    const screen = await open();
    expect(screen.button('Envoyer').disabled).toBe(true);
    screen.fill(ADDRESS, ' alice@exemple.test ');
    await screen.press('Envoyer');
    expect(asked).toEqual([{ route: POST, body: { email: 'alice@exemple.test' } }]);
    expect(said()).toEqual(['Lien envoyé\u00a0! Ouvrez votre boîte mail sur cet appareil.']);
    expect(screen.text()).toContain('Lien envoyé !');
  });

  it('dit pourquoi le lien n’est pas parti', async () => {
    server[POST] = () => Response.json({ error: 'INVALID_PAYLOAD' }, { status: 400 });
    const screen = await open();
    screen.fill(ADDRESS, 'alice');
    await screen.press('Envoyer');
    const [invalid] = screen.alerts();
    delete server[POST];
    await screen.press('Envoyer');
    const [offline] = screen.alerts();
    expect(invalid).toBeTruthy();
    expect(offline).toBe('Pas de connexion au serveur.');
    expect(invalid).not.toBe(offline);
    expect(said()).toEqual([]);
  });

  it('ne se propose pas si le serveur n’envoie pas d’e-mails', async () => {
    server['GET /api/auth/mail-status'] = () => Response.json({ enabled: false });
    expect((await open()).text()).not.toContain('Sauvegarder mon compte');
  });

  it('montre l’adresse déjà rattachée, même alors', async () => {
    server['GET /api/auth/mail-status'] = () => Response.json({ enabled: false });
    const screen = await open({ ...ALICE, email: 'alice@exemple.test' });
    expect(screen.text()).toContain('Compte rattaché à alice@exemple.test');
    expect(screen.buttons()).not.toContain('Envoyer');
  });
});

describe('la suppression', () => {
  const DELETE = 'DELETE /api/me';
  const FINAL = 'Confirmer la suppression définitive';

  it('demande deux gestes, et annonce le second', async () => {
    server[DELETE] = () => new Response(null, { status: 204 });
    const screen = await open();
    await screen.press('Supprimer mon compte');
    expect(asked).toEqual([]);
    expect(said()).toEqual([FINAL]);
    await screen.press(FINAL);
    expect(asked).toEqual([{ route: DELETE, body: undefined }]);
    expect(goTo).toHaveBeenCalledExactlyOnceWith('/');
    expect(localStorage.getItem('zapzap.token')).toBeNull();
  });

  it('se reprend entre les deux', async () => {
    const screen = await open();
    await screen.press('Supprimer mon compte');
    await screen.press('Non, je garde mon compte');
    expect(screen.buttons()).toContain('Supprimer mon compte');
    expect(screen.buttons()).not.toContain(FINAL);
    expect(asked).toEqual([]);
  });

  it('manquée, elle le dit et garde le compte sur l’appareil', async () => {
    const screen = await open();
    await screen.press('Supprimer mon compte');
    await screen.press(FINAL);
    expect(screen.alerts()).toHaveLength(1);
    expect(goTo).not.toHaveBeenCalled();
    expect(localStorage.getItem('zapzap.token')).toBe('jeton');
  });
});

describe('les joueurs masqués', () => {
  afterEach(() => hiddenReceived({ ids: [] }));

  it('ne prennent aucune place tant qu’il n’y en a pas', async () => {
    expect((await open()).text()).not.toContain('Joueurs masqués');
  });

  it('se démasquent d’ici, même quand on ne les croise plus', async () => {
    server['GET /api/me/hidden'] = () => Response.json({ hidden: [{ id: 'u_b', pseudo: 'Grossier', avatar: '🐺' }] });
    hiddenReceived({ ids: ['u_b'] });
    const screen = await open();
    expect(screen.text()).not.toContain('Grossier');
    await screen.press(/^Joueurs masqués/);
    expect(screen.text()).toContain('Grossier');
    await screen.press('Ne plus masquer Grossier');
    expect(vi.mocked(request)).toHaveBeenLastCalledWith('player:unhide', { playerId: 'u_b' });
    expect(screen.text()).not.toContain('Grossier');
    expect(screen.text()).toContain('Vous ne masquez personne.');
  });

  it('le disent quand la liste n’arrive pas', async () => {
    hiddenReceived({ ids: ['u_b'] });
    const screen = await open();
    await screen.press(/^Joueurs masqués/);
    expect(screen.alerts()).toHaveLength(1);
  });
});
