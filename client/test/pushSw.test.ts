import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Le service worker qui reçoit les notifications, exécuté tel qu'il est servi.
 *
 * Deux familles de navigateurs. Chrome et Firefox remplacent d'eux-mêmes une
 * notification par la suivante de même étiquette. Safari — donc tout iPhone —
 * lit l'étiquette et n'en fait rien : les lignes s'empilent, à nous de retirer
 * l'ancienne. https://bugs.webkit.org/show_bug.cgi?id=258922
 */
const source = readFileSync(new URL('../public/push-sw.js', import.meta.url), 'utf8');

interface Shown {
  title: string;
  body: string;
  tag: string;
  silent?: boolean;
  renotify?: boolean;
  data: { url: string };
  close: () => void;
}
type Handler = (event: object) => void;

function phone({ replaces, late = false }: { replaces: boolean; late?: boolean }) {
  let tray: Shown[] = [];
  /** iOS met parfois un instant à compter celle qu'on vient de montrer. */
  let settling: Shown | null = null;
  const handlers = new Map<string, Handler>();
  const windows: { url: string; focus: ReturnType<typeof vi.fn>; navigate: ReturnType<typeof vi.fn>; controlled: boolean }[] = [];
  const badge = vi.fn(async (_count?: number) => {});
  const self = {
    addEventListener: (type: string, handler: Handler) => void handlers.set(type, handler),
    location: { origin: 'https://zapzap.test' },
    navigator: { setAppBadge: badge } as { setAppBadge?: typeof badge },
    registration: {
      showNotification: async (title: string, options: Omit<Shown, 'title' | 'close'>) => {
        const shown: Shown = { title, ...options, close: () => void (tray = tray.filter((other) => other !== shown)) };
        if (replaces) tray = tray.filter((other) => other.tag !== shown.tag);
        tray.push(shown);
        if (late) settling = shown;
      },
      getNotifications: async ({ tag }: { tag?: string } = {}) => {
        const listed = tray.filter((shown) => shown !== settling && (!tag || shown.tag === tag));
        settling = null;
        return listed;
      },
    },
    clients: {
      matchAll: async ({ includeUncontrolled = false } = {}) => windows.filter((w) => w.controlled || includeUncontrolled),
      openWindow: vi.fn(async () => null),
    },
  };
  new Function('self', source)(self);

  const fire = async (type: string, event: object) => {
    let work: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => void (work = promise) });
    await work;
  };
  return {
    self,
    badge,
    windows,
    open: (path: string, controlled = true) => {
      const window = { url: `https://zapzap.test${path}`, focus: vi.fn(async () => {}), navigate: vi.fn(async () => {}), controlled };
      windows.push(window);
      return window;
    },
    push: (payload: object | string) =>
      fire('push', { data: { json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload) } }),
    tap: (shown: Shown) => fire('notificationclick', { notification: shown }),
    tray: () => tray,
    lines: () => tray.map((shown) => `${shown.title} ${shown.data.url}`),
  };
}

const turn = (table: string, more: object = {}) => ({ title: 'à vous', body: `Table ${table}`, url: `/table/${table}`, table, ...more });

describe.each([
  ['Chrome, Firefox', { replaces: true }],
  ['Safari', { replaces: false }],
  ['Safari, liste en retard', { replaces: false, late: true }],
])('une ligne par table — %s', (_name, kind) => {
  let device: ReturnType<typeof phone>;
  beforeEach(() => {
    device = phone(kind);
  });

  it('trois tables font trois lignes', async () => {
    for (const table of ['AAAA', 'BBBB', 'CCCC']) await device.push(turn(table));
    expect(device.lines()).toEqual(['à vous /table/AAAA', 'à vous /table/BBBB', 'à vous /table/CCCC']);
  });

  it('la nouvelle remplace l’ancienne de la même table, et elle seule', async () => {
    await device.push(turn('AAAA'));
    await device.push(turn('BBBB'));
    await device.push({ ...turn('AAAA'), title: 'plus que 4 heures' });
    expect(device.lines()).toEqual(['à vous /table/BBBB', 'plus que 4 heures /table/AAAA']);
    await device.push({ ...turn('AAAA'), title: 'terminée', url: '/historique' });
    expect(device.lines()).toEqual(['à vous /table/BBBB', 'terminée /historique']);
  });
});

describe('sonner ou non', () => {
  it('suit ce que dit le serveur', async () => {
    const device = phone({ replaces: true });
    await device.push(turn('AAAA'));
    await device.push(turn('BBBB', { silent: true }));
    expect(device.tray().map(({ silent, renotify }) => ({ silent, renotify }))).toEqual([
      // Sans mention, le système fait à son habitude : `false` ferait sonner Safari sur Mac.
      { silent: undefined, renotify: true },
      { silent: true, renotify: false },
    ]);
  });
});

describe('la pastille de l’icône', () => {
  it('porte le nombre de tables qui attendent', async () => {
    const device = phone({ replaces: true });
    await device.push(turn('AAAA', { waiting: 3 }));
    expect(device.badge).toHaveBeenCalledExactlyOnceWith(3);
  });

  it.each([
    ['un navigateur sans pastille', (device: ReturnType<typeof phone>) => void delete device.self.navigator.setAppBadge],
    ['une pastille refusée', (device: ReturnType<typeof phone>) => void device.badge.mockRejectedValue(new Error('non'))],
    [
      'une liste illisible',
      (device: ReturnType<typeof phone>) => {
        device.self.registration.getNotifications = async () => {
          throw new Error('non');
        };
      },
    ],
  ])('la notification se montre quand même : %s', async (_name, spoil) => {
    const device = phone({ replaces: true });
    spoil(device);
    await device.push(turn('AAAA', { waiting: 1 }));
    expect(device.lines()).toEqual(['à vous /table/AAAA']);
  });

  it('reste comme elle est quand un serveur d’avant n’en dit rien', async () => {
    const device = phone({ replaces: true });
    await device.push({ title: 'à vous', body: '', url: '/table/AAAA' });
    expect(device.badge).not.toHaveBeenCalled();
    expect(device.lines()).toEqual(['à vous /table/AAAA']);
  });
});

it('un message illisible se montre quand même', async () => {
  const device = phone({ replaces: true });
  await device.push('{pas du json');
  expect(device.lines()).toEqual(['ZapZap /']);
});

describe('un appui', () => {
  let device: ReturnType<typeof phone>;
  beforeEach(async () => {
    device = phone({ replaces: false });
    await device.push(turn('AAAA'));
    await device.push(turn('BBBB'));
  });

  it('ouvre la table de cette notification-là, et laisse l’autre', async () => {
    await device.tap(device.tray()[1]);
    expect(device.self.clients.openWindow).toHaveBeenCalledExactlyOnceWith('/table/BBBB');
    expect(device.lines()).toEqual(['à vous /table/AAAA']);
  });

  it('y mène la fenêtre déjà ouverte', async () => {
    const window = device.open('/');
    await device.tap(device.tray()[1]);
    expect(window.navigate).toHaveBeenCalledExactlyOnceWith('/table/BBBB');
    expect(window.focus).toHaveBeenCalled();
    expect(device.self.clients.openWindow).not.toHaveBeenCalled();
  });

  it('choisit celle qui montre déjà la table', async () => {
    const other = device.open('/table/AAAA');
    const there = device.open('/table/BBBB');
    await device.tap(device.tray()[1]);
    expect(there.focus).toHaveBeenCalled();
    // Safari donne l'adresse du chargement : elle ne prouve pas qu'on y est encore.
    expect(there.navigate).toHaveBeenCalledExactlyOnceWith('/table/BBBB');
    expect(other.focus).not.toHaveBeenCalled();
    expect(other.navigate).not.toHaveBeenCalled();
  });

  it('ouvre la table plutôt que de montrer une fenêtre qu’on ne peut pas y mener', async () => {
    const stranger = device.open('/', false);
    await device.tap(device.tray()[1]);
    expect(stranger.focus).not.toHaveBeenCalled();
    expect(device.self.clients.openWindow).toHaveBeenCalledExactlyOnceWith('/table/BBBB');
  });
});
