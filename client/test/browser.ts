import { vi } from 'vitest';

/**
 * Le strict nécessaire d'un navigateur, pour tester les magasins d'état.
 *
 * Ni React ni DOM : la session et la partie sont des machines à états qui
 * parlent à un stockage, à `fetch` et à un socket. On leur donne ces trois-là,
 * pilotables, et l'on observe.
 */
export function fakeBrowser() {
  const storage = new Map<string, string>();
  const page = Object.assign(new EventTarget(), {
    visibilityState: 'visible' as 'visible' | 'hidden',
    documentElement: { lang: 'fr', dataset: {} as Record<string, string> },
    // Rien n'est dessiné : qui cherche un élément n'en trouve pas.
    querySelector: () => null,
  });
  const view = Object.assign(new EventTarget(), { location: { reload: vi.fn() } });

  const session = new Map<string, string>();
  vi.stubGlobal('localStorage', storageOver(storage));
  vi.stubGlobal('sessionStorage', storageOver(session));
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', view);

  return {
    storage,
    reload: view.location.reload,
    /** Le réseau revient. */
    online: () => view.dispatchEvent(new Event('online')),
    /** L'application passe à l'arrière-plan, ou en revient. */
    show: (visible: boolean) => {
      page.visibilityState = visible ? 'visible' : 'hidden';
      page.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

function storageOver(entries: Map<string, string>) {
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
}

type Listener = (...args: unknown[]) => void;

/** Un `Socket` de socket.io-client réduit à ce que l'application en utilise. */
export class FakeSocket {
  connected = false;
  /** Vrai tant que socket.io compte réessayer de lui-même. */
  active = true;
  auth: { token: string };
  /** Les jetons présentés, un par tentative de connexion. */
  readonly attempts: string[] = [];
  readonly sent: { event: string; payload: unknown; ack: (error: Error | null, res?: unknown) => void }[] = [];
  private readonly listeners = new Map<string, Listener[]>();

  constructor(options: { auth: { token: string } }) {
    this.auth = options.auth;
    this.attempts.push(this.auth.token);
  }

  on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  off(event: string, listener: Listener): this {
    this.listeners.set(event, (this.listeners.get(event) ?? []).filter((l) => l !== listener));
    return this;
  }

  /** Comme le vrai : pendant l'ouverture, un second appel présente le jeton une seconde fois. */
  connect(): this {
    if (this.connected) return this;
    this.active = true;
    this.attempts.push(this.auth.token);
    return this;
  }

  disconnect(): this {
    const was = this.connected;
    this.active = false;
    this.connected = false;
    if (was) this.receive('disconnect', 'io client disconnect');
    return this;
  }

  timeout(): this {
    return this;
  }

  emit(event: string, ...args: unknown[]): this {
    const ack = args.pop() as (error: Error | null, res?: unknown) => void;
    this.sent.push({ event, payload: args[0], ack });
    return this;
  }

  /** Ce que le serveur fait arriver ici. */
  receive(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }

  accept(): void {
    this.connected = true;
    this.active = true;
    this.receive('connect');
  }

  /** Refus d'un intergiciel du serveur : socket.io abandonne pour de bon. */
  deny(message = 'INVALID_TOKEN'): void {
    this.active = false;
    this.receive('connect_error', new Error(message));
  }
}
