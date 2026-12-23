import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VARIANTS, MAX_PLAYERS, type Ack, type GameView, type Player } from '@zapzap/shared';
import { Lobby } from '../src/screens/Lobby';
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

/** Le salon : qui peut faire quoi, et ce que chaque geste demande au serveur. */

const seat = (id: string, pseudo = id) => ({ id, pseudo, avatar: '⚡' }) as Player;
const ALICE = seat('u_alice', 'Alice');
const BRUNO = seat('u_bruno', 'Bruno');
const VOLT = seat('bot:0', 'Volt');

const lobby = (change: Partial<GameView> = {}) =>
  ({
    code: 'KRTL',
    you: 'u_alice',
    hostId: 'u_alice',
    phase: 'lobby',
    visibility: 'private',
    pace: 'live',
    variants: DEFAULT_VARIANTS,
    players: [ALICE],
    round: null,
    ...change,
  }) as unknown as GameView;

const open = (change?: Partial<GameView>) => {
  useGame.setState({ serverView: lobby(change), wantedCode: 'KRTL' });
  return openScreen(Lobby);
};
const asked = () => vi.mocked(request).mock.calls.map(([event, payload]) => (payload === undefined ? [event] : [event, payload]));
const refuse = (code: string) => ({ ok: false, error: { code, message: 'non' } }) as Ack<object>;

beforeEach(() => {
  fakeBrowser();
  vi.stubGlobal('location', { origin: 'https://exemple.test', pathname: '/salon/KRTL' });
  vi.mocked(request).mockReset().mockResolvedValue({ ok: true });
  Object.assign(place, { params: { code: 'KRTL' }, search: '', visited: [] });
  useSession.setState({ user: { ...ALICE, photo: null, email: null, isGuest: true }, connected: true });
});
afterEach(() => {
  closeScreens();
  useGame.getState().clear();
  vi.unstubAllGlobals();
});

describe('l’hôte', () => {
  it('ne peut pas commencer seul, et l’écran dit ce qui manque', () => {
    const screen = open();
    expect(screen.button('Il faut 2 joueurs').disabled).toBe(true);
    expect(screen.buttons()).not.toContain('Commencer');
  });

  it('commence dès qu’ils sont deux', async () => {
    await open({ players: [ALICE, BRUNO] }).press('Commencer');
    expect(asked()).toEqual([['game:start']]);
  });

  it('exclut un joueur, retire un robot, mais pas lui-même', async () => {
    const screen = open({ players: [ALICE, BRUNO, VOLT] });
    expect(screen.buttons().filter((name) => name.startsWith('Retirer'))).toEqual(['Retirer Bruno', 'Retirer Volt']);
    await screen.press('Retirer Bruno');
    await screen.press('Retirer Volt');
    expect(asked()).toEqual([
      ['room:kick', { playerId: 'u_bruno' }],
      ['room:removeBot', { playerId: 'bot:0' }],
    ]);
  });

  it('peut masquer ou signaler un joueur, pas un robot ni lui-même', async () => {
    const screen = open({ players: [ALICE, BRUNO, VOLT] });
    expect(screen.buttons().filter((name) => name.startsWith('Masquer'))).toEqual(['Masquer ou signaler Bruno']);
    await screen.press('Masquer ou signaler Bruno');
    await screen.press('Nom choquant');
    expect(asked()).toEqual([['player:report', { code: 'KRTL', playerId: 'u_bruno', reason: 'name' }]]);
  });

  it('n’ajoute plus de robot quand la table est pleine', () => {
    const guests = (n: number) => [ALICE, ...Array.from({ length: n - 1 }, (_, i) => seat(`bot:${i}`))];
    expect(open({ players: guests(MAX_PLAYERS - 1) }).buttons()).toContain('+ Ajouter un robot');
    closeScreens();
    expect(open({ players: guests(MAX_PLAYERS) }).buttons()).not.toContain('+ Ajouter un robot');
  });

  it('voit sur place pourquoi le serveur a refusé', async () => {
    vi.mocked(request).mockResolvedValue(refuse('NOT_HOST'));
    const screen = open({ players: [ALICE, BRUNO] });
    await screen.press('Commencer');
    expect(screen.alerts()).toHaveLength(1);
    expect(screen.button('Commencer').disabled).toBe(false);
  });
});

const QUESTIONS = [
  'Qui peut entrer',
  'Rythme',
  'On annonce avec au plus',
  'Suites',
  'Suite minimale',
  'Prendre au milieu',
  'Rebond à 50 et 100',
  'Jokers',
];

describe('les réglages', () => {
  const mine = { ...DEFAULT_VARIANTS, jokers: !DEFAULT_VARIANTS.jokers };

  it.each([
    ['Tout le monde', 'room:setVisibility', { visibility: 'public' }],
    ['Chacun son heure', 'room:setPace', { pace: 'async' }],
    ['7 points', 'room:setVariants', { variants: { ...mine, zapThreshold: 7 } }],
    ['Toutes couleurs', 'room:setVariants', { variants: { ...mine, sameSuitRuns: false } }],
    ['Même couleur', 'room:setVariants', { variants: { ...mine, sameSuitRuns: true } }],
    ['2 cartes', 'room:setVariants', { variants: { ...mine, minRun: 2 } }],
    ['Sans', 'room:setVariants', { variants: { ...mine, jokers: false } }],
    ['Avec', 'room:setVariants', { variants: { ...mine, jokers: true } }],
  ])('« %s » change ce qu’il dit, et garde les autres choix', async (choice, event, payload) => {
    const screen = open({ variants: mine });
    await screen.press(/Modifier$/);
    await screen.press(choice);
    expect(asked()).toEqual([[event, payload]]);
  });

  it.each([
    ['de référence', {}, ['Sur code', 'En direct', '5 points', 'Même couleur', '3 cartes', 'Non', 'Oui', 'Sans']],
    [
      'toutes changées',
      {
        visibility: 'public',
        pace: 'async',
        variants: { ...DEFAULT_VARIANTS, zapThreshold: 7, sameSuitRuns: false, minRun: 2, pickMiddle: true, rebound: false, jokers: true },
      },
      ['Tout le monde', 'Chacun son heure', '7 points', 'Toutes couleurs', '2 cartes', 'Oui', 'Non', 'Avec'],
    ],
  ] as const)('coche ce qui est en vigueur — règles %s', async (_which, change, expected) => {
    const screen = open({ players: [ALICE, BRUNO], ...change });
    await screen.press(/Modifier$/);
    const checked = QUESTIONS.map((question) => screen.group(question).filter((answer) => answer.checked).map((a) => a.name));
    expect(checked).toEqual(expected.map((name) => [name]));
  });

  it('oui et non portent sur la question posée à côté', async () => {
    const screen = open();
    await screen.press(/Modifier$/);
    screen.group('Rebond à 50 et 100').find(({ name }) => name === 'Non')!.press();
    screen.group('Prendre au milieu').find(({ name }) => name === 'Oui')!.press();
    expect(asked()).toEqual([
      ['room:setVariants', { variants: { ...DEFAULT_VARIANTS, rebound: false } }],
      ['room:setVariants', { variants: { ...DEFAULT_VARIANTS, pickMiddle: true } }],
    ]);
  });
});

describe('l’invité', () => {
  it('voit les règles et qui l’on attend, sans rien pouvoir régler', () => {
    const screen = open({ you: 'u_bruno', players: [ALICE, BRUNO, VOLT] });
    expect(screen.text()).toContain('Alice règle la partie');
    expect(screen.text()).toContain('En attente de l’hôte…');
    expect(screen.text()).toContain('En direct');
    const names = screen.buttons().join(' | ');
    for (const hosts of ['Retirer', 'robot', 'Modifier', 'Commencer']) expect(names).not.toContain(hosts);
  });

  it('peut partir, et le serveur l’apprend', async () => {
    await open({ you: 'u_bruno', players: [ALICE, BRUNO] }).press('Quitter la partie');
    expect(asked()).toEqual([['room:leave', { code: 'KRTL' }]]);
    expect(place.visited).toEqual(['/']);
  });
});

describe('jouer maintenant, quand personne n’est là', () => {
  const alone = { visibility: 'public' } as const;

  it('installe deux robots puis commence', async () => {
    const screen = open(alone);
    expect(screen.text()).toContain('On cherche des joueurs…');
    await screen.press('Commencer avec deux robots');
    expect(asked()).toEqual([['room:addBot'], ['room:addBot'], ['game:start']]);
  });

  it('ne commence pas sans eux si le serveur en refuse un, et rend la main', async () => {
    vi.mocked(request).mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(refuse('ROOM_FULL'));
    const screen = open(alone);
    await screen.press('Commencer avec deux robots');
    expect(asked()).toEqual([['room:addBot'], ['room:addBot']]);
    expect(screen.alerts()).toHaveLength(1);
    const { disabled, 'aria-busy': busy } = screen.button('Commencer avec deux robots');
    expect([disabled, busy]).toEqual([undefined, undefined]);
  });

  it('quelqu’un s’assoit : c’est un salon comme les autres', () => {
    const screen = open(alone);
    useGame.setState({ serverView: lobby({ ...alone, players: [ALICE, BRUNO] }) });
    expect(screen.text()).not.toContain('On cherche des joueurs…');
    expect(screen.buttons()).toContain('Commencer');
  });

  const leavesFor = (pathname: string, change: Partial<GameView>, search = 'rapide=1') => {
    place.search = search;
    const screen = open(change);
    vi.stubGlobal('location', { origin: 'https://exemple.test', pathname });
    screen.close();
    return asked();
  };

  it('repartir à l’accueil ferme la table, que des inconnus trouveraient vide', () => {
    expect(leavesFor('/', alone)).toEqual([['room:leave', { code: 'KRTL' }]]);
  });

  it.each([
    ['on part à table', '/table/KRTL', alone, 'rapide=1'],
    ['quelqu’un est venu', '/', { ...alone, players: [ALICE, BRUNO] }, 'rapide=1'],
    ['on l’a créée pour des amis', '/', alone, ''],
  ])('mais la garde quand %s', (_why, pathname, change, search) => {
    expect(leavesFor(pathname, change, search)).toEqual([]);
  });
});

describe('à quelle table on est', () => {
  it('demande celle de l’adresse, même si une autre est en mémoire', () => {
    place.params = { code: 'NEUF' };
    open();
    expect(asked()).toEqual([['room:join', { code: 'NEUF' }]]);
  });

  it('attend la connexion pour la demander', () => {
    useSession.setState({ connected: false });
    const screen = openScreen(Lobby);
    expect(screen.text()).toBe('Connexion au salon…');
    expect(asked()).toEqual([]);
    useSession.setState({ connected: true });
    expect(asked()).toEqual([['room:join', { code: 'KRTL' }]]);
  });

  it('suit la partie qui commence', () => {
    open({ players: [ALICE, BRUNO] });
    expect(place.visited).toEqual([]);
    useGame.setState({ serverView: lobby({ phase: 'dealing', players: [ALICE, BRUNO] }) });
    expect(place.visited).toEqual(['/table/KRTL']);
  });

  it('exclu, revient à l’accueil et ne redemande pas sa place', () => {
    open({ players: [BRUNO, ALICE], hostId: 'u_bruno' });
    useGame.setState({ serverView: null, wantedCode: null, denied: 'KRTL' });
    expect(place.visited).toEqual(['/']);
    expect(asked()).toEqual([]);
  });

  it('refusé à l’entrée, dit pourquoi et laisse réessayer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'full' })));
    vi.mocked(request).mockResolvedValue(refuse('ROOM_FULL'));
    const screen = openScreen(Lobby);
    await vi.waitFor(() => expect(screen.alerts()).toEqual([expect.stringContaining('KRTL')]));
    vi.mocked(request).mockClear();
    await screen.press('Réessayer');
    await settle();
    expect(asked()).toEqual([['room:join', { code: 'KRTL' }]]);
    expect(screen.link('Créer une table')).toBe('/?creer=1');
  });
});
