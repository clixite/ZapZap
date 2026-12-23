import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MyData } from '../src/components/MyData';
import { useNarrator } from '../src/store/narrator';
import { fakeBrowser } from './browser';
import { closeScreens, openScreen, settle } from './screen';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);

/**
 * « Télécharger mes données » : le fichier part, ou l'écran dit pourquoi.
 *
 * Un iPhone passe par la feuille de partage, qu'il n'ouvre qu'aussitôt après un
 * geste : le réseau a pu prendre trop longtemps. Ce qu'un vrai Safari en fait ne se
 * vérifie pas ici.
 */

const GET = 'Télécharger mes données';
const SAVE = 'Enregistrer le fichier';
const NAME = 'zapzap-2026-12-23.json';
const LOOK = `Cherchez ${NAME} dans vos téléchargements.`;
const DATA = { account: { id: 'u_zoe', pseudo: 'Zoé' }, games: [] };

let answer: () => Response;
let asked: { url: string; bearer: string }[];
let downloads: { name: string; file: File }[];
let share: ReturnType<typeof vi.fn<(data: { files: File[] }) => Promise<void>>>;

const refused = (name: string) => Object.assign(new Error('refusé'), { name });
const device = (platform: 'iPhone' | 'autre', canShare = true) =>
  vi.stubGlobal('navigator', {
    userAgent: platform === 'iPhone' ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)' : 'Mozilla/5.0 (Macintosh)',
    platform: platform === 'iPhone' ? 'iPhone' : 'MacIntel',
    maxTouchPoints: platform === 'iPhone' ? 5 : 0,
    canShare: ({ files }: { files: File[] }) => canShare && files.length === 1,
    share,
  });

beforeEach(() => {
  vi.useFakeTimers();
  // Le soir du 23 ici, déjà le 24 ailleurs : le fichier porte la date du joueur.
  vi.setSystemTime(new Date(2026, 11, 23, 23, 30));
  const { storage } = fakeBrowser();
  storage.set('zapzap.token', 'entete.charge.signature-0001');
  asked = [];
  downloads = [];
  answer = () => Response.json(DATA);
  share = vi.fn(async () => {});
  vi.stubGlobal('fetch', async (url: string, { headers }: { headers: Record<string, string> }) => {
    asked.push({ url, bearer: headers.authorization });
    return answer();
  });
  const files = new Map<string, File>();
  vi.stubGlobal('URL', {
    createObjectURL: (file: File) => {
      files.set('blob:1', file);
      return 'blob:1';
    },
    revokeObjectURL: (url: string) => files.delete(url),
  });
  Object.assign(document, {
    createElement: () => ({
      href: '',
      download: '',
      click() {
        downloads.push({ name: this.download, file: files.get(this.href)! });
      },
    }),
  });
  useNarrator.setState({ lines: [] });
  device('autre');
});
afterEach(() => {
  closeScreens();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = () => openScreen(MyData);
const press = async (screen: ReturnType<typeof open>, name: string) => {
  await screen.press(name);
  await vi.advanceTimersByTimeAsync(0);
  await settle();
};
const said = () => useNarrator.getState().lines.map((line) => line.text);

it('dit ce que le fichier contient, et ce qu’il tait, avant de le donner', () => {
  const screen = open();
  expect(screen.text()).toContain('Ce fichier ne nomme aucun autre joueur et ne dit pas si un signalement vous vise.');
  expect(screen.button(GET)['aria-describedby']).toBe('my-data');
  expect(asked).toEqual([]);
});

describe('sur un ordinateur ou un Android', () => {
  it('le télécharge, en lignes, sous un nom daté et sans pseudo, et dit où le chercher', async () => {
    const screen = open();
    await press(screen, GET);
    expect(asked).toEqual([{ url: '/api/me/data', bearer: 'Bearer entete.charge.signature-0001' }]);
    expect(downloads.map(({ name }) => name)).toEqual([NAME]);
    expect(await downloads[0].file.text()).toBe(JSON.stringify(DATA, null, 2));
    expect(share).not.toHaveBeenCalled();
    expect(screen.text()).toContain(LOOK);
    expect(screen.text()).toContain('S’il n’y est pas, ce navigateur ne sait pas l’enregistrer');
    expect(said()).toEqual([expect.stringContaining(LOOK)]);
    expect(screen.button(GET).disabled).toBe(false);
  });
});

describe('sur un iPhone', () => {
  beforeEach(() => device('iPhone'));

  it('ouvre la feuille de partage, avec le fichier et rien d’autre', async () => {
    const screen = open();
    await press(screen, GET);
    const [shared] = share.mock.calls[0];
    expect(Object.keys(shared)).toEqual(['files']);
    expect(shared.files[0]).toMatchObject({ name: NAME, type: 'application/json' });
    expect(downloads).toEqual([]);
    expect(screen.text()).not.toContain(LOOK);
  });

  it('refermer la feuille n’est pas une panne', async () => {
    share.mockRejectedValueOnce(refused('AbortError'));
    const screen = open();
    await press(screen, GET);
    expect(screen.alerts()).toEqual([]);
    expect(downloads).toEqual([]);
    expect(screen.buttons()).toEqual([GET]);
  });

  it('geste trop ancien : le même bouton le redemande, sans rappeler le serveur', async () => {
    share.mockRejectedValueOnce(refused('NotAllowedError'));
    const screen = open();
    await press(screen, GET);
    expect(screen.buttons()).toEqual([SAVE]);
    expect(said()).toEqual([SAVE]);
    expect(downloads).toEqual([]);
    // Sans rien attendre entre le geste et la feuille : c'est tout l'objet du second.
    void (screen.button(SAVE).onClick as () => void)();
    expect(share).toHaveBeenCalledTimes(2);
    await settle();
    expect(asked).toHaveLength(1);
    expect(screen.buttons()).toEqual([GET]);
  });

  it('feuille refusée pour de bon : il le télécharge, et l’écran le dit', async () => {
    share.mockRejectedValue(refused('NotAllowedError'));
    const screen = open();
    await press(screen, GET);
    await press(screen, SAVE);
    expect(downloads).toHaveLength(1);
    expect(screen.text()).toContain(LOOK);
    expect(screen.buttons()).toEqual([GET]);
  });

  it('un iPhone qui ne partage pas de fichier le télécharge', async () => {
    device('iPhone', false);
    const screen = open();
    await press(screen, GET);
    expect(share).not.toHaveBeenCalled();
    expect(downloads).toHaveLength(1);
    expect(screen.text()).toContain(LOOK);
  });
});

it.each([
  ['trop de demandes', () => Response.json({ error: 'RATE_LIMITED' }, { status: 429 }), 'Doucement ! Réessayez dans un instant.'],
  ['compte déconnecté d’ailleurs', () => Response.json({ error: 'INVALID_TOKEN' }, { status: 401 }), 'Session expirée, rechargez la page.'],
  ['horloge en avance', () => Response.json({ error: 'CODE_DEVICE' }, { status: 403 }), 'Ce compte a été ouvert ici avec un code il y a moins de trois jours.'],
  ['hors ligne', () => { throw new TypeError('Failed to fetch'); }, 'Pas de connexion au serveur.'],
])('%s : une phrase, puis on peut réessayer', async (_why, reply, phrase) => {
  answer = reply;
  const screen = open();
  await press(screen, GET);
  expect(screen.alerts()).toEqual([expect.stringContaining(phrase)]);
  expect(downloads).toEqual([]);
  answer = () => Response.json(DATA);
  await press(screen, GET);
  expect(screen.alerts()).toEqual([]);
  expect(downloads).toHaveLength(1);
});
