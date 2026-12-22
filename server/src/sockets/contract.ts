import type { Server, Socket } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '@zapzap/shared';

/**
 * Le protocole partagé, tel que le serveur doit le tenir.
 *
 * Ce ne sont que des types : rien n'est ajouté ni copié quand un message passe.
 * Le compilateur garantit les noms, et la forme de tout ce qui part. Il ne
 * garantit rien de ce qui arrive : la charge utile vient du réseau, elle est
 * `unknown` ici quoi qu'en dise le contrat, et chaque gestionnaire la valide.
 */
type Received<Handler> = Handler extends (...args: infer Args) => void
  ? Args extends [infer Reply]
    ? (ack: Reply) => void
    : Args extends [unknown, infer Reply]
      ? (payload: unknown, ack: Reply) => void
      : never
  : never;

/** Un gestionnaire par événement du contrat, ni plus ni moins. */
export type ReceivedEvents = { [Event in keyof ClientToServerEvents]: Received<ClientToServerEvents[Event]> };
export type ReceivedEvent = keyof ReceivedEvents;

/** Ce que le serveur retient d'une connexion. */
export interface SocketData {
  userId: string;
  /** La table que cet onglet regarde. */
  roomCode?: string;
  /** Ceux que ce compte a masqués, relus à chaque connexion : la liste des tables ouvertes s'en sert. */
  hidden?: ReadonlySet<string>;
}

type Nothing = Record<string, never>;
export type GameServer = Server<ReceivedEvents, ServerToClientEvents, Nothing, SocketData>;
export type GameSocket = Socket<ReceivedEvents, ServerToClientEvents, Nothing, SocketData>;

interface Emitter {
  emit<Event extends keyof ServerToClientEvents>(
    event: Event,
    ...payload: Parameters<ServerToClientEvents[Event]>
  ): boolean;
}

/** Ce qu'une table demande au serveur, et rien d'autre : parler à tous ceux qui la regardent. */
export interface Broadcaster {
  to(code: string): Emitter;
}

/** Un onglet, vu d'une table. */
export interface Tab extends Emitter {
  join(code: string): unknown;
  leave(code: string): unknown;
}

/** Tous les onglets ouverts, vus de l'ensemble des tables. */
export interface OpenTabs {
  sockets: { sockets: ReadonlyMap<string, { data: Partial<SocketData>; disconnect(close?: boolean): unknown }> };
}
