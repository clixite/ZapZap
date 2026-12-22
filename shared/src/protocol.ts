import type { EngineErrorCode } from './engine';
import type { ZapVariants } from './rules';
import type { Card, CardId, Combo, GamePace, GameView, OpenTable, RoundEvent, RoundView, Visibility } from './types';

/**
 * La version du protocole, à augmenter quand une application déjà installée
 * serait mal servie par la nouvelle forme d'un message.
 *
 * L'application la dit en se connectant. Plus ancienne que le serveur, elle est
 * invitée à se mettre à jour (`app:outdated`), et rien de plus : elle joue
 * jusqu'à ce que ce soit fait. Le serveur continue donc de comprendre la version
 * d'avant, et ce numéro n'autorise pas à la casser. Les applications installées
 * avant lui n'en disent aucune : elles comptent pour zéro.
 */
export const PROTOCOL_VERSION = 1;

export type ErrorCode =
  | EngineErrorCode
  | 'ROOM_NOT_FOUND'
  | 'GAME_ALREADY_STARTED'
  /** Exclu de cette partie pour ne pas avoir joué à temps. */
  | 'EXPELLED'
  | 'ALREADY_IN_ROOM'
  | 'NOT_IN_ROOM'
  | 'NO_OPEN_TABLE'
  | 'TOO_MANY_ROOMS'
  /** Le plafond du serveur, pas celui du joueur : plus aucune table à ouvrir. */
  | 'SERVER_FULL'
  /** Écarté pour un temps des tables ouvertes à tous ; `until` dit jusqu'à quand. */
  | 'OPEN_TABLES_PAUSED'
  | 'RATE_LIMITED'
  | 'INVALID_TOKEN'
  | 'INVALID_PAYLOAD'
  /** Le serveur a échoué, pas le joueur : la demande était recevable. */
  | 'INTERNAL'
  /*
   * Les deux seuls codes que le serveur n'émet jamais : ils décrivent son
   * silence. Le client fabrique lui-même l'accusé de réception quand la
   * demande n'aboutit pas — sans eux, une absence de réponse se déguisait en
   * `INVALID_PAYLOAD`, et le joueur lisait « requête invalide » là où sa
   * connexion avait simplement lâché.
   */
  | 'TIMEOUT'
  | 'OFFLINE';

export interface ProtocolError {
  code: ErrorCode;
  /** Phrase française, pour les clients d'avant : ceux d'aujourd'hui traduisent le code. */
  message: string;
  /** Pour un refus qui a une fin : l'heure du serveur, en millisecondes. */
  until?: number;
}

/**
 * Pourquoi l'on n'est plus à cette table : retiré, exclu pour absence, écarté des
 * tables ouvertes à tous, ou table fermée pour tous.
 */
export type RoomClosedCode = 'REMOVED' | 'EXPELLED' | 'PAUSED' | 'CLOSED';

export type Ack<T = unknown> = ({ ok: true } & T) | { ok: false; error: ProtocolError };

/** Événements transitoires, pour les animations et les annonces vocales. */
export type TransientEvent =
  | { type: 'player-joined'; playerId: string; pseudo: string }
  | { type: 'player-left'; playerId: string; pseudo: string }
  /** Exclu par la table, pour ne pas avoir joué à temps. */
  | { type: 'player-expelled'; playerId: string; pseudo: string }
  | { type: 'dealt'; dealerId: string; handSize: number }
  | { type: 'discarded'; playerId: string; combo: Combo }
  | { type: 'drew-stock'; playerId: string }
  | { type: 'drew-discard'; playerId: string; card: Card }
  | { type: 'zap-called'; playerId: string; success: boolean }
  | { type: 'player-eliminated'; playerId: string }
  | { type: 'round-scored' }
  | { type: 'player-disconnected'; playerId: string; graceSeconds: number }
  | { type: 'player-reconnected'; playerId: string }
  /** Mise en pause : un robot prend la main jusqu'au retour du joueur. */
  | { type: 'player-away'; playerId: string; away: boolean }
  | { type: 'host-changed'; hostId: string }
  | { type: 'rematch'; code: string }
  | { type: 'emote'; playerId: string; emote: EmoteId };

/**
 * Réactions envoyables à la table.
 *
 * Une liste courte et fermée : elle se traduit toute seule, ne demande aucune
 * modération, et ne peut pas servir de messagerie détournée — ce qui compte
 * d'autant plus sur les tables publiques, où l'on joue avec des inconnus.
 */
export const EMOTES = ['clap', 'slap', 'kiss', 'laugh', 'cry', 'fire', 'think', 'wow'] as const;
export type EmoteId = (typeof EMOTES)[number];

export function isEmoteId(value: unknown): value is EmoteId {
  return typeof value === 'string' && (EMOTES as readonly string[]).includes(value);
}

/**
 * Ce qu'on peut reprocher à un joueur.
 *
 * Fermée elle aussi : un texte libre serait une messagerie de plus, à lire et à
 * modérer à son tour. `photo` ne vaut que là où une photo se voit.
 */
export const REPORT_REASONS = ['name', 'photo', 'behaviour'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export function isReportReason(value: unknown): value is ReportReason {
  return typeof value === 'string' && (REPORT_REASONS as readonly string[]).includes(value);
}

/** Un moment précis d'une partie : la manche, le tour, et ce qu'on y attend. */
export interface TurnRef {
  round: number;
  turnsPlayed: number;
  step: 'deal' | 'discard' | 'draw';
}

/**
 * À quoi un coup s'adresse : la table, et le moment où il a été joué.
 *
 * Un paquet peut arriver bien après que l'écran l'a annoncé perdu. Sans ces deux
 * champs, le serveur le jouait au tour suivant, ou à la table ouverte entre-temps.
 * Facultatifs, parce que les clients d'avant ne les envoient pas.
 */
export interface MoveTarget {
  code?: string;
  turn?: TurnRef;
}

/** Le moment où en est une partie, vu du serveur ou d'un écran ; `null` si elle n'attend aucun coup. */
export function turnOf(game: Pick<GameView, 'phase' | 'roundIndex'> & {
  round: Pick<RoundView, 'turnsPlayed' | 'turnStep'> | null;
}): TurnRef | null {
  const { phase, roundIndex, round } = game;
  if (!round || (phase !== 'dealing' && phase !== 'playing')) return null;
  return { round: roundIndex, turnsPlayed: round.turnsPlayed, step: phase === 'dealing' ? 'deal' : round.turnStep };
}

export interface ClientToServerEvents {
  'room:create': (ack: (res: Ack<{ code: string }>) => void) => void;
  'room:join': (payload: { code: string }, ack: (res: Ack<{ code: string }>) => void) => void;
  /**
   * Partie rapide : on s'assoit à une table publique en attente, ou on en ouvre
   * une. C'est ce qui permet de jouer sans connaître personne.
   */
  'room:quickMatch': (ack: (res: Ack<{ code: string; created: boolean }>) => void) => void;
  /** Les tables publiques qui attendent des joueurs. */
  'room:openTables': (ack: (res: Ack<{ tables: OpenTable[] }>) => void) => void;
  /**
   * Le code nomme la table à quitter. Les clients d'avant ne l'envoient pas —
   * l'accusé vient alors en premier — et le serveur s'en tient à la table que
   * l'onglet regarde. Il ne devine jamais.
   */
  'room:leave': (payload: { code: string }, ack: (res: Ack) => void) => void;
  /**
   * Quitter pour de bon, partie commencée comprise.
   *
   * `room:leave` rend le siège au salon, mais une fois la partie lancée il ne
   * fait que marquer absent : la table continuait d'attendre un joueur qui ne
   * reviendrait pas. Celui-ci sort vraiment. Même forme que `room:leave`.
   */
  'room:forfeit': (payload: { code: string }, ack: (res: Ack) => void) => void;
  /** Mettre sa place en pause, ou la reprendre : un robot joue l'intervalle. */
  'game:away': (payload: { away: boolean }, ack: (res: Ack) => void) => void;
  'room:kick': (payload: { playerId: string }, ack: (res: Ack) => void) => void;
  'room:addBot': (ack: (res: Ack<{ playerId: string }>) => void) => void;
  'room:removeBot': (payload: { playerId: string }, ack: (res: Ack) => void) => void;
  'room:setVariants': (payload: { variants: ZapVariants }, ack: (res: Ack) => void) => void;
  'room:setPace': (payload: { pace: GamePace }, ack: (res: Ack) => void) => void;
  'room:setVisibility': (payload: { visibility: Visibility }, ack: (res: Ack) => void) => void;
  'room:rematch': (ack: (res: Ack<{ code: string }>) => void) => void;
  'game:start': (ack: (res: Ack) => void) => void;
  /** Le donneur fixe la taille des mains, la même pour toute la table. */
  'game:deal': (payload: { handSize: number } & MoveTarget, ack: (res: Ack) => void) => void;
  'game:discard': (payload: { cardIds: CardId[] } & MoveTarget, ack: (res: Ack) => void) => void;
  'game:draw': (
    payload: ({ source: 'stock' } | { source: 'discard'; cardId: CardId }) & MoveTarget,
    ack: (res: Ack) => void,
  ) => void;
  /** Comme `room:leave` : chez les clients d'avant, l'accusé vient en premier. */
  'game:zap': (payload: MoveTarget, ack: (res: Ack) => void) => void;
  'game:nextRound': (ack: (res: Ack) => void) => void;
  /**
   * Le journal public de la manche en cours, à la demande.
   *
   * Il ne suit plus la vue : cumulatif et renvoyé à chaque coup, il pesait à lui
   * seul les trois quarts du trafic d'une partie. L'écran des cartes passées le
   * demande à son ouverture — c'est le seul moment où quiconque le lit.
   */
  'game:log': (ack: (res: Ack<{ log: RoundEvent[] }>) => void) => void;
  'profile:update': (payload: { pseudo: string; avatar: string }, ack: (res: Ack) => void) => void;
  'game:emote': (payload: { emote: EmoteId }, ack: (res: Ack) => void) => void;
  /** Signaler à l'éditeur quelqu'un assis à la même table. Lui n'en apprend rien. */
  'player:report': (payload: { code: string; playerId: string; reason: ReportReason }, ack: (res: Ack) => void) => void;
  /** Ne plus voir le nom de quelqu'un assis à la même table, ici et partout ensuite. */
  'player:hide': (payload: { code: string; playerId: string }, ack: (res: Ack) => void) => void;
  /** Sans table : on doit pouvoir revenir sur son choix sans recroiser la personne. */
  'player:unhide': (payload: { playerId: string }, ack: (res: Ack) => void) => void;
}

export interface ServerToClientEvents {
  'game:view': (view: GameView) => void;
  'game:event': (event: TransientEvent) => void;
  /**
   * `reason` : phrase française, pour les clients d'avant. `code` : ce que ceux
   * d'aujourd'hui traduisent ; absent, il vaut `REMOVED`, seul cas émis jusqu'ici.
   * `until` accompagne `PAUSED`.
   */
  'room:closed': (payload: { reason: string; code?: RoomClosedCode; until?: number }) => void;
  /**
   * Ceux que ce compte a masqués, une fois par connexion et avant toute vue.
   *
   * L'application les renomme elle-même : la vue reste la même pour toute la
   * table, et n'a rien à recalculer pour chacun à chaque coup.
   */
  'players:hidden': (payload: { ids: string[] }) => void;
  /** Ce serveur parle un protocole plus récent que cette application, qui peut continuer en attendant. */
  'app:outdated': (payload: { version: number }) => void;
}
