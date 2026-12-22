import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * Jouer sur un navigateur qui ne garde rien.
 *
 * Données de site bloquées, navigation privée de certains navigateurs, stockage
 * plein : le compte ne vit que dans la page. Il doit servir partout tant qu'elle
 * est ouverte, et le joueur doit savoir qu'il ne la quittera pas sans le perdre.
 */

vi.mock('socket.io-client', () => ({ io: (options: { auth: { token: string } }) => new FakeSocket(options) }));

const ALICE: PublicUser = { id: 'u_alice', pseudo: 'Alice', avatar: '⚡', photo: null, email: null, isGuest: true };
const BRUNO: PublicUser = { ...ALICE, id: 'u_bruno', pseudo: 'Bruno' };

/** Les appels passés, avec le jeton que chacun présentait. */
let calls: { path: string; token: string }[];
let browser: ReturnType<typeof fakeBrowser>;

/** Le navigateur refuse jusqu'à l'accès au stockage, comme Chrome quand les données de site sont bloquées. */
function blockStorage(): void {
  for (const name of ['localStorage', 'sessionStorage']) {
    vi.stubGlobal(name, undefined);
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get: () => {
        throw new DOMException('Access is denied for this document.', 'SecurityError');
      },
    });
  }
}

/** Le stockage se lit encore, mais n'accepte plus rien. */
function fillStorage(): void {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => browser.storage.get(key) ?? null,
    setItem: () => {
      throw new DOMException('full', 'QuotaExceededError');
    },
    removeItem: (key: string) => void browser.storage.delete(key),
  });
}

async function render(load: () => Promise<ReactElement>): Promise<string> {
  return renderToStaticMarkup(createElement(MemoryRouter, null, await load()));
}
const signIn = () =>
  render(async () => createElement((await import('../src/components/SignIn')).SignIn, { onSubmit: async () => {} }));
/** Rendu sans navigateur, un magasin zustand ne montre que son état de départ : on lui donne celui qu'on veut voir. */
const profile = (user: PublicUser) =>
  render(async () => {
    vi.doMock('../src/store/session', () => ({
      AVATAR_CHOICES: ['⚡'],
      useSession: (select: (state: unknown) => unknown) => select({ user, setUser: () => {} }),
    }));
    return createElement((await import('../src/screens/Profile')).Profile);
  });

beforeEach(() => {
  vi.resetModules();
  browser = fakeBrowser();
  calls = [];
  vi.stubGlobal('fetch', async (path: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ path, token: init?.headers?.authorization?.replace('Bearer ', '') ?? '' });
    return new Response(JSON.stringify({ token: 'jeton-alice', user: ALICE, history: [], games: [], leaderboard: [] }));
  });
});

afterEach(() => {
  vi.doUnmock('../src/store/session');
  vi.unstubAllGlobals();
});

describe('sans stockage', () => {
  beforeEach(blockStorage);

  it('tous les appels du compte aboutissent, à son nom', async () => {
    const { useSession } = await import('../src/store/session');
    const api = await import('../src/api');
    useSession.getState().restore();
    await useSession.getState().signIn('Alice', '⚡');
    calls.length = 0;

    expect(await api.fetchActiveGames()).not.toBeNull();
    expect(await api.fetchHistory('u_alice')).toEqual([]);
    expect(await api.fetchLeaderboard()).toEqual([]);
    expect(await api.updateProfile('Alix', '⚡')).not.toBeNull();
    expect(await api.uploadPhoto(null)).not.toBeNull();
    expect(calls.map((call) => call.token)).toEqual(Array(5).fill('jeton-alice'));
  });

  it('on l’apprend avant de créer le compte, puis dans le profil', async () => {
    const { t } = await import('../src/i18n');
    expect(await signIn()).toContain(t().session.notKept);

    (await import('../src/api')).storeToken('jeton-alice');
    expect(await profile(ALICE)).toContain(t().session.notKept);
  });

  it('mais pas quand le compte a une adresse e-mail : il se retrouve par elle', async () => {
    const { t } = await import('../src/i18n');
    (await import('../src/api')).storeToken('jeton-alice');
    const shown = await profile({ ...ALICE, email: 'alice@exemple.be', isGuest: false });
    expect(shown).toContain('alice@exemple.be');
    expect(shown).not.toContain(t().session.notKept);
  });

  it('la page ne se recharge pas d’elle-même : le compte partirait avec elle', async () => {
    const { useSession } = await import('../src/store/session');
    const { mayReload } = await import('../src/reload');
    await useSession.getState().signIn('Alice', '⚡');
    expect(mayReload(undefined)).toBe(false);
  });
});

describe('quand le stockage est plein', () => {
  it('changer de compte vaut pour la page, même si l’ancienne clé se lit encore', async () => {
    browser.storage.set('zapzap.token', 'jeton-alice');
    fillStorage();
    const { useSession } = await import('../src/store/session');
    const api = await import('../src/api');
    useSession.getState().adopt('jeton-bruno', BRUNO);
    calls.length = 0;
    await api.updateProfile('Bruno', '⚡');
    expect(calls).toEqual([{ path: '/api/me', token: 'jeton-bruno' }]);
    expect(api.accountKept()).toBe(false);
  });

  it('un compte déjà rangé y reste : rien à annoncer, et la page peut se recharger', async () => {
    browser.storage.set('zapzap.token', 'jeton-alice');
    fillStorage();
    const { accountKept } = await import('../src/api');
    const { mayReload, reloadOnce } = await import('../src/reload');
    expect(accountKept()).toBe(true);
    expect(mayReload(undefined)).toBe(true);
    expect(reloadOnce()).toBe(true);
  });

  it('un écran dont le fichier a disparu le dit, au lieu de recharger et de perdre le compte', async () => {
    fillStorage();
    const { useSession } = await import('../src/store/session');
    const { reloadOnce } = await import('../src/reload');
    await useSession.getState().signIn('Alice', '⚡');
    expect(reloadOnce()).toBe(false);
  });
});

describe('quand le stockage marche', () => {
  it('rien n’est annoncé, et la vérification ne laisse pas de trace', async () => {
    const { t } = await import('../src/i18n');
    expect(await signIn()).not.toContain(t().session.notKept);
    expect(browser.storage.size).toBe(0);
  });
});

it('une photo qui ne part pas n’est pas une exception : l’écran a de quoi le dire', async () => {
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('Failed to fetch');
  });
  const { uploadPhoto } = await import('../src/api');
  expect(await uploadPhoto(null)).toBeNull();
});
