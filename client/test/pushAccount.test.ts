import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * Les notifications suivent la personne qui tient l'appareil.
 *
 * L'abonnement appartient au navigateur, pas au compte : en changer laissait le
 * serveur écrire ici au nom du précédent, et rien n'arrivait pour le nouveau,
 * alors que le réglage affichait « activées ». Le serveur déplace l'appareil dès
 * qu'on le lui présente sous un autre compte ; encore faut-il le présenter.
 */

vi.mock('socket.io-client', () => ({ io: (options: { auth: { token: string } }) => new FakeSocket(options) }));

const account = (name: string): PublicUser => ({
  id: `u_${name}`,
  pseudo: name,
  avatar: '⚡',
  photo: null,
  email: null,
  isGuest: true,
});
const DEVICE = { endpoint: 'https://fcm.googleapis.com/fcm/send/ici', keys: { p256dh: 'p', auth: 'a' } };
const TOKEN = 'entete.charge.signature-de-alice-0001';
const OTHER = 'entete.charge.signature-de-bruno-0002';

let browser: ReturnType<typeof fakeBrowser>;
let subscribed: boolean;
/** Ce que le serveur répond aux abonnements, et sous quel jeton il les a reçus. */
let answer: () => Promise<Response>;
let announced: { token: string; endpoint: string }[];
/** Le compte à qui le serveur écrirait en ce moment sur cet appareil. */
let owner: string | null;

const accept = async () => new Response('{"ok":true}');
const cut = async () => {
  throw new TypeError('Failed to fetch');
};

function openPage(): void {
  vi.resetModules();
  Object.assign(window, { PushManager: class {}, Notification: { permission: 'granted' } });
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubGlobal('navigator', {
    language: 'fr',
    serviceWorker: {
      ready: Promise.resolve({
        pushManager: { getSubscription: async () => (subscribed ? { ...DEVICE, toJSON: () => DEVICE } : null) },
      }),
    },
  });
}

async function session() {
  return (await import('../src/store/session')).useSession.getState();
}
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  browser = fakeBrowser();
  subscribed = true;
  answer = accept;
  announced = [];
  owner = null;
  vi.stubGlobal('fetch', async (path: string, init?: { headers?: Record<string, string>; body?: string }) => {
    const token = init?.headers?.authorization?.replace('Bearer ', '') ?? '';
    if (path === '/api/push/subscribe') {
      const res = await answer();
      announced.push({ token, endpoint: (JSON.parse(init!.body!) as { subscription: typeof DEVICE }).subscription.endpoint });
      if (res.ok) owner = token;
      return res;
    }
    return new Response(JSON.stringify({ user: account(token === OTHER ? 'bruno' : 'alice'), stats: {} }));
  });
  openPage();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('changer de compte sur un appareil abonné', () => {
  beforeEach(() => {
    browser.storage.set('zapzap.token', TOKEN);
    owner = TOKEN;
  });

  it('le présente au serveur sous le nouveau compte', async () => {
    (await session()).adopt(OTHER, account('bruno'));
    await settle();
    expect(owner).toBe(OTHER);
    expect(announced).toEqual([{ token: OTHER, endpoint: DEVICE.endpoint }]);
  });

  it('insiste si le réseau manque à ce moment-là', async () => {
    answer = cut;
    (await session()).adopt(OTHER, account('bruno'));
    await settle(5_000);
    expect(owner).toBe(TOKEN);

    answer = accept;
    await settle(31_000);
    expect(owner).toBe(OTHER);
  });

  it('se rattrape à l’ouverture suivante si la page s’est fermée trop tôt', async () => {
    answer = cut;
    (await session()).adopt(OTHER, account('bruno'));
    await settle();

    answer = accept;
    openPage();
    (await session()).restore();
    await settle();
    expect(owner).toBe(OTHER);
  });

  it('n’insiste pas contre un refus', async () => {
    answer = async () => new Response('{"error":"INVALID_PAYLOAD"}', { status: 400 });
    (await session()).adopt(OTHER, account('bruno'));
    await settle(120_000);
    expect(announced).toHaveLength(1);
  });

  it('deux changements de suite : le dernier compte l’emporte, même si le premier appel traîne', async () => {
    let slow = () => {};
    answer = () => new Promise((resolve) => (slow = () => void accept().then(resolve)));
    const store = await session();
    store.adopt(OTHER, account('bruno'));
    await settle();
    answer = accept;
    store.adopt('entete.charge.signature-de-chloe-0003', account('chloe'));
    await settle();
    slow();
    await settle(31_000);
    expect(owner).toBe('entete.charge.signature-de-chloe-0003');
  });
});

describe('le reste du temps', () => {
  it('ouvrir l’application ne le redit pas à chaque fois', async () => {
    browser.storage.set('zapzap.token', TOKEN);
    for (let i = 0; i < 3; i++) {
      openPage();
      (await session()).restore();
      await settle();
    }
    expect(announced).toHaveLength(1);
  });

  it('un appareil qui n’est pas abonné ne le devient pas', async () => {
    subscribed = false;
    (await session()).adopt(TOKEN, account('alice'));
    await settle(60_000);
    expect(announced).toEqual([]);
  });
});
