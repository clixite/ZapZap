import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveGame } from '@zapzap/shared';
import { useTableCalls } from '../src/hooks/useTableCalls';
import { keepWaiting, tableSeen } from '../src/waiting';
import { fakeBrowser } from './browser';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Une notification « c'est à vous » n'a plus rien à dire une fois la table
 * ouverte ou le tour joué. Et la pastille de l'icône compte les tables qui
 * attendent, là où le système en a une.
 */
let browser: ReturnType<typeof fakeBrowser>;
let tray: { data?: { url?: string } | null; close: () => void }[];
let badge: ReturnType<typeof vi.fn>;
let games: ActiveGame[];
let asked: number;

const show = (...urls: (string | null)[]) => {
  for (const url of urls) {
    const shown = { data: url === null ? null : { url }, close: () => void (tray = tray.filter((other) => other !== shown)) };
    tray.push(shown);
  }
};
const urls = () => tray.map((shown) => shown.data?.url ?? null);
const game = (code: string, more: Partial<ActiveGame> = {}): ActiveGame => ({
  code, phase: 'playing', pace: 'async', playersCount: 3, myTurn: true, waitingFor: null, round: 1, myScore: 0, updatedAt: 0, ...more,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const navigatorWith = (more: object) =>
  vi.stubGlobal('navigator', {
    language: 'fr',
    serviceWorker: { getRegistration: async () => ({ getNotifications: async () => [...tray] }) },
    ...more,
  });

beforeEach(() => {
  browser = fakeBrowser();
  tray = [];
  games = [];
  asked = 0;
  badge = vi.fn(async () => {});
  navigatorWith({ setAppBadge: badge });
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubGlobal('fetch', async () => {
    asked += 1;
    return new Response(JSON.stringify({ games, expulsions: [] }));
  });
});
afterEach(() => void vi.unstubAllGlobals());

describe('ce qu’on retire', () => {
  it('la notification de la table qu’on ouvre, et elle seule', async () => {
    show('/table/AAAA', '/table/BBBB', '/historique', '/', null);
    await tableSeen('aaaa');
    expect(urls()).toEqual(['/table/BBBB', '/historique', '/', null]);
  });

  it('celles des tables qui ne m’attendent plus : jouées ailleurs, finies, fermées', async () => {
    show('/table/AAAA', '/table/BBBB', '/table/CCCC', '/table/DDDD', '/historique');
    await keepWaiting([
      game('AAAA'),
      game('BBBB', { myTurn: false, waitingFor: 'Paul' }),
      // Au décompte, la table attend que quelqu'un la relance : l'appel tient toujours.
      game('CCCC', { phase: 'round-scoring', myTurn: false }),
    ]);
    expect(urls()).toEqual(['/table/AAAA', '/table/CCCC', '/historique']);
  });
});

describe('la pastille', () => {
  it('compte les tables « chacun son heure » qui m’attendent', async () => {
    await keepWaiting([game('AAAA'), game('BBBB'), game('CCCC', { myTurn: false }), game('DDDD', { pace: 'live' })]);
    expect(badge).toHaveBeenLastCalledWith(2);
    await keepWaiting([]);
    expect(badge).toHaveBeenLastCalledWith(0);
  });
});

describe('rien ne casse là où cela n’existe pas', () => {
  it.each([
    ['ni service worker ni pastille', () => navigatorWith({ serviceWorker: undefined })],
    ['aucun service worker inscrit', () => navigatorWith({ serviceWorker: { getRegistration: async () => undefined } })],
    ['un onglet Safari, sans notifications', () => navigatorWith({ serviceWorker: { getRegistration: async () => ({}) } })],
    [
      'un navigateur qui refuse tout',
      () =>
        navigatorWith({
          serviceWorker: { getRegistration: async () => Promise.reject(new Error('non')) },
          setAppBadge: () => Promise.reject(new Error('non')),
        }),
    ],
  ])('%s', async (_name, stub) => {
    stub();
    await expect(tableSeen('AAAA')).resolves.toBeUndefined();
    await expect(keepWaiting([game('AAAA')])).resolves.toBeUndefined();
  });

  it('la pastille se met à jour même si la liste des notifications échoue', async () => {
    navigatorWith({ serviceWorker: { getRegistration: async () => Promise.reject(new Error('non')) }, setAppBadge: badge });
    await keepWaiting([game('AAAA')]);
    expect(badge).toHaveBeenCalledWith(1);
  });
});

describe('à la table', () => {
  const open = async (props: { code: string; mine: boolean; async: boolean }) => {
    const table = mount((p: typeof props) => void useTableCalls(p.code, p.mine, p.async), props);
    await settle();
    return table;
  };

  it('l’ouvrir retire son appel ; y revenir aussi', async () => {
    games = [game('AAAA'), game('BBBB')];
    show('/table/AAAA', '/table/BBBB');
    const table = await open({ code: 'AAAA', mine: true, async: true });
    expect(urls()).toEqual(['/table/BBBB']);

    browser.show(false);
    show('/table/AAAA');
    await settle();
    expect(urls()).toEqual(['/table/BBBB', '/table/AAAA']);
    browser.show(true);
    await settle();
    expect(urls()).toEqual(['/table/BBBB']);

    table.unmount();
    show('/table/AAAA');
    browser.show(true);
    await settle();
    expect(urls()).toEqual(['/table/BBBB', '/table/AAAA']);
  });

  it('jouer son tour remet la pastille à ce qui attend encore', async () => {
    games = [game('AAAA'), game('BBBB')];
    const table = await open({ code: 'AAAA', mine: true, async: true });
    await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith(2));
    games = [game('AAAA', { myTurn: false }), game('BBBB')];
    table.update({ mine: false });
    await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith(1));
  });

  it('ne demande rien au serveur en direct, ni quand cela ne servirait à rien', async () => {
    await open({ code: 'AAAA', mine: true, async: false });
    expect(asked).toBe(0);
    navigatorWith({});
    vi.stubGlobal('Notification', { permission: 'default' });
    await open({ code: 'AAAA', mine: true, async: true });
    expect(asked).toBe(0);
  });
});
