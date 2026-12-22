import { io, type Socket } from 'socket.io-client';
import {
  PROTOCOL_VERSION,
  type Ack,
  type ClientToServerEvents,
  type ErrorCode,
  type ProtocolError,
  type ServerToClientEvents,
} from '@zapzap/shared';

export type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socket: GameSocket | null = null;
/** La connexion a-t-elle déjà abouti une fois ? Sépare « elle s'ouvre » de « elle est coupée ». */
let opened = false;
let outdated: (version: number) => void = () => {};

/** Qui prévenir quand le serveur parle un protocole plus récent que cette page. */
export function whenOutdated(listener: (version: number) => void): void {
  outdated = listener;
}

/** Ce qu'on présente à la poignée de main : qui l'on est, et quel protocole on parle. */
const introduction = (token: string) => ({ token, v: PROTOCOL_VERSION });

/**
 * La connexion temps réel, unique pour toute l'application.
 *
 * Elle n'est pas recréée d'un écran à l'autre : reconnecter à chaque navigation
 * ferait perdre sa place à table le temps du rétablissement, et le serveur
 * verrait un joueur partir puis revenir à chaque clic.
 *
 * `restart` la rouvre malgré tout, sans attendre le prochain essai de
 * socket.io : on vient d'apprendre que le serveur répond.
 */
export function connectSocket(token: string, restart = false): GameSocket {
  if (socket) {
    socket.auth = introduction(token);
    if (restart) socket.disconnect();
    // `active` : ouverte ou en train de s'ouvrir. Insister pendant l'ouverture
    // présente le jeton deux fois, et le serveur raccroche au nez du second.
    if (!socket.active) socket.connect();
    return socket;
  }
  const created: GameSocket = io({
    auth: introduction(token),
    transports: ['websocket', 'polling'],
    // Un téléphone qui change de réseau doit réessayer sans se décourager :
    // c'est la situation normale, pas une panne.
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5_000,
  });
  created.on('connect', () => {
    opened = true;
  });
  /*
   * Rien de ce qui a été demandé avant une coupure ne part après elle.
   *
   * socket.io garde en file ce qu'il n'a pas pu envoyer et le vide à la
   * reconnexion, avant même de nous prévenir — donc avant qu'on ait redit au
   * serveur quelle table on regarde. Un coup pouvait ainsi se jouer après avoir
   * été annoncé comme perdu, et sur une autre table. La file vidée ici, les
   * demandes en cours échouent aussitôt au lieu d'attendre leur délai.
   */
  created.on('disconnect', () => {
    created.sendBuffer = [];
  });
  created.on('app:outdated', ({ version }) => outdated(version));
  socket = created;
  return created;
}

export function getSocket(): GameSocket | null {
  return socket;
}

/** Raccrocher. L'objet reste : la prochaine session le reprendra. */
export function closeSocket(): void {
  opened = false;
  socket?.disconnect();
}

/**
 * Abandonner une connexion ouverte en apparence, morte en fait.
 *
 * socket.io met jusqu'à quarante-cinq secondes à s'apercevoir qu'un réseau ne
 * porte plus rien. On referme sous lui : il se reconnecte à son rythme, avec
 * l'étalement qui évite que tout le monde revienne à la même seconde.
 */
export function dropConnection(): void {
  socket?.io.engine.close();
}

/**
 * La réponse à une demande, telle que les écrans la reçoivent.
 *
 * Le serveur joint à son code une phrase en français, pour les clients d'avant.
 * Elle s'arrête ici : absente du type comme de l'objet, elle ne peut plus
 * atteindre l'écran d'un joueur qui lit une autre langue. Voir `errorText`.
 */
export type Reply<T = unknown> = ({ ok: true } & T) | { ok: false; error: Omit<ProtocolError, 'message'> };

/**
 * Un appel avec accusé de réception, en promesse.
 *
 * Le délai n'est pas une précaution de style : sans lui, un paquet perdu laisse
 * un bouton qui tourne indéfiniment, et le joueur ne sait pas si son coup est
 * passé.
 *
 * Hors connexion, on répond `OFFLINE` tout de suite et rien n'est émis : un
 * geste annoncé comme perdu ne doit pas se jouer plus tard. Seule exception,
 * l'ouverture de l'application, où la connexion est en train de s'établir : on
 * attend qu'elle aboutisse ou échoue, sans rien mettre en file.
 */
export function request<T>(event: keyof ClientToServerEvents, payload?: unknown, timeoutMs = 8_000): Promise<Reply<T>> {
  const current = socket;
  if (current?.connected) return deliver(current, event, payload, timeoutMs);
  if (!current || opened || !current.active) return Promise.resolve(failed('OFFLINE'));
  return opening(current, timeoutMs).then((ready) =>
    ready ? deliver<T>(current, event, payload, timeoutMs) : failed('OFFLINE'),
  );
}

function failed(code: ErrorCode, until?: number): Reply<never> {
  return { ok: false, error: { code, ...(until && { until }) } };
}

/** L'issue de la première connexion : aboutie, ou non. */
function opening(current: GameSocket, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (ready: boolean) => {
      clearTimeout(timer);
      current.off('connect', onConnect);
      current.off('connect_error', onError);
      resolve(ready);
    };
    const onConnect = () => settle(true);
    const onError = () => settle(false);
    const timer = setTimeout(onError, timeoutMs);
    current.on('connect', onConnect);
    current.on('connect_error', onError);
  });
}

function deliver<T>(
  current: GameSocket,
  event: keyof ClientToServerEvents,
  payload: unknown,
  timeoutMs: number,
): Promise<Reply<T>> {
  return new Promise((resolve) => {
    const done = (lost: Error | null, res: Ack<T>) => {
      if (lost) resolve(failed(current.connected ? 'TIMEOUT' : 'OFFLINE'));
      else resolve(res.ok ? res : failed(res.error.code, res.error.until));
    };
    const emitter = current.timeout(timeoutMs) as unknown as { emit: (event: string, ...args: unknown[]) => void };
    if (payload === undefined) emitter.emit(event, done);
    else emitter.emit(event, payload, done);
  });
}
