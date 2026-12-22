import { z } from 'zod';
import {
  DEAL_MAX,
  DEAL_MIN,
  PROTOCOL_VERSION,
  amongStrangers,
  isBotId,
  isEmoteId,
  isGamePace,
  isReportReason,
  isVisibility,
  isZapVariants,
  turnOf,
  type Ack,
  type ErrorCode,
  type GameAction,
  type Player,
} from '@zapzap/shared';
import { hashFromAddress } from '../db/photos';
import type { UsersRepo } from '../db/users.repo';
import { describeError, log } from '../log';
import { metrics } from '../metrics';
import { profileSchema } from '../profile';
import { REPORT_BURST, REPORTS_PER_SECOND, RateLimiter } from '../rateLimit';
import { normalizeCode } from '../rooms/roomCodes';
import { ServerFullError, type RoomManager } from '../rooms/RoomManager';
import type { Room } from '../rooms/Room';
import { readToken } from '../auth/tokens';
import type { GameServer, GameSocket, ReceivedEvent, ReceivedEvents } from './contract';

/**
 * Le protocole, côté serveur.
 *
 * Deux principes qui expliquent la forme de ce fichier :
 *
 *  - **rien n'est cru**. Tout ce qui arrive du réseau est validé avant de
 *    toucher au moteur : ni le pseudo, ni le code, ni la liste de cartes. Le
 *    moteur refuserait de lui-même un coup illégal, mais il ne devrait jamais
 *    avoir à se défendre contre un objet mal formé.
 *  - **chaque appel répond**. Tous les événements prennent un accusé de
 *    réception : sans lui, un client qui perd un paquet reste bloqué sur un
 *    bouton qui tourne, sans savoir si son coup est passé.
 */

const MESSAGES: Record<ErrorCode, string> = {
  BAD_PHASE: 'Ce n’est pas le moment de faire ça.',
  BAD_STEP: 'Il faut défausser avant de piocher.',
  NOT_HOST: 'Seul l’hôte de la partie peut faire ça.',
  NOT_DEALER: 'C’est au donneur de choisir.',
  NOT_YOUR_TURN: 'Ce n’est pas votre tour.',
  NOT_ENOUGH_PLAYERS: 'Il faut au moins deux joueurs.',
  ROOM_FULL: 'La table est complète.',
  PLAYER_NOT_FOUND: 'Joueur introuvable.',
  ILLEGAL_DEAL_COUNT: `Il faut distribuer entre ${DEAL_MIN} et ${DEAL_MAX} cartes.`,
  ILLEGAL_COMBO: 'Cette combinaison n’est pas posable.',
  ILLEGAL_DRAW: 'Cette carte n’est pas disponible.',
  ZAP_TOO_HIGH: 'Votre main est trop forte pour annoncer.',
  ILLEGAL_VARIANT: 'Réglage invalide.',
  ROOM_NOT_FOUND: 'Cette partie n’existe pas ou est terminée.',
  GAME_ALREADY_STARTED: 'La partie a déjà commencé.',
  EXPELLED: 'Vous avez été exclu de cette partie : plus de 24 heures sans jouer.',
  ALREADY_IN_ROOM: 'Vous êtes déjà à une table.',
  NOT_IN_ROOM: 'Vous n’êtes à aucune table.',
  NO_OPEN_TABLE: 'Aucune table ouverte pour le moment.',
  TOO_MANY_ROOMS: 'Vous avez déjà plusieurs parties en cours. Finissez-en une d’abord.',
  SERVER_FULL: 'Toutes les tables sont prises. Réessayez dans quelques minutes.',
  OPEN_TABLES_PAUSED: 'Les tables ouvertes à tous vous sont fermées pour un temps. Une table sur code reste possible.',
  RATE_LIMITED: 'Doucement ! Réessayez dans un instant.',
  INVALID_TOKEN: 'Session expirée, rechargez la page.',
  INVALID_PAYLOAD: 'Requête invalide.',
  INTERNAL: 'Un souci de notre côté. Réessayez.',
  // Le serveur n'émet jamais ces deux-là — ils décrivent son silence, et c'est
  // le client qui les fabrique. Ils figurent ici pour que la table reste
  // exhaustive : c'est ce qui garantit qu'aucun code n'arrive sans message.
  TIMEOUT: 'Le serveur ne répond pas.',
  OFFLINE: 'Pas de connexion au serveur.',
};

/** Où répondre. Le contrat le promet, le réseau pas toujours : on vérifie avant d'appeler. */
type Reply<T = unknown> = (res: Ack<T>) => void;

/** Les clients d'avant mettent l'accusé en premier, sans charge utile. */
function split(args: unknown[]): { payload: unknown; ack: Reply } {
  const ack = args.find((arg) => typeof arg === 'function') as Reply;
  return { payload: args[0] === ack ? undefined : args[0], ack };
}

function fail(code: ErrorCode, until?: number): Ack<never> {
  return { ok: false, error: { code, message: MESSAGES[code], ...(until && { until }) } };
}

/**
 * Enveloppe un accusé de réception pour qu'une exception ne laisse jamais le client en attente.
 *
 * Une exception ici est une panne du serveur, pas une faute du joueur : les
 * charges utiles invalides sont refusées avant, sans rien lever. Elle a donc
 * son propre code, et elle est écrite au journal — l'événement, la table, la
 * pile. Ni la charge utile, ni la main, ni le jeton, ni le pseudo.
 */
function reply<T>(socket: GameSocket, event: ReceivedEvent, ack: Reply<T>, produce: () => Ack<T>): void {
  let result: Ack<T>;
  try {
    result = produce();
  } catch (error) {
    if (error instanceof ServerFullError) return reply(socket, event, ack, () => fail('SERVER_FULL') as Ack<T>);
    metrics.count('exceptions');
    const table = socket.data.roomCode ?? null;
    log('error', 'socket.handler_failed', { on: event, table, ...describeError(error) });
    result = fail('INTERNAL');
  }
  if (typeof ack === 'function') ack(result);
}

const cardIdSchema = z.string().regex(/^[SHDCX](?:[0-9]|1[0-3])$/);
const discardSchema = z.object({ cardIds: z.array(cardIdSchema).min(1).max(13) });
const drawSchema = z.union([
  z.object({ source: z.literal('stock') }),
  z.object({ source: z.literal('discard'), cardId: cardIdSchema }),
]);
const joinSchema = z.object({ code: z.string().min(1).max(16) });
const playerSchema = z.object({ code: z.string().min(1).max(16), playerId: z.string().min(1).max(64) });
const targetSchema = z.object({
  code: z.string().min(1).max(16).optional(),
  turn: z
    .object({ round: z.number(), turnsPlayed: z.number(), step: z.enum(['deal', 'discard', 'draw']) })
    .optional(),
});

/** Parties simultanées par joueur : au-delà, il sème des tables sans les jouer. */
const MAX_ACTIVE_ROOMS = 5;

export interface HandlerDeps {
  io: GameServer;
  rooms: RoomManager;
  users: UsersRepo;
}

export function registerHandlers({ io, rooms, users }: HandlerDeps): void {
  /**
   * Débit par joueur sur les événements qui mutent quelque chose.
   *
   * Trente d'un coup puis huit par seconde : très au-dessus du rythme d'un
   * humain — même pressé, on joue deux actions par tour — mais assez bas pour
   * qu'un script en boucle n'occupe pas le serveur. Les émotes ont leur propre
   * seau, plus strict : c'est le seul événement qui se diffuse à toute la
   * table sans limite naturelle de tour.
   */
  const actionLimiter = new RateLimiter(30, 8);
  const emoteLimiter = new RateLimiter(5, 0.5);
  /*
   * Les lectures ont aussi leur seau : une réponse coûte plus qu'un coup, et
   * rien ne les bornait. Trente d'un coup puis cinq par seconde, quand un
   * joueur en demande une toutes les cinq secondes à l'accueil et une par coup
   * joué avec le panneau ouvert. À part, pour qu'avoir trop regardé n'empêche
   * jamais de jouer.
   */
  const readLimiter = new RateLimiter(30, 5);
  const reportLimiter = new RateLimiter(REPORT_BURST, REPORTS_PER_SECOND);
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    const user = token ? users.openedBy(readToken(token)) : null;
    // Déconnecté depuis un autre appareil : le client demande la raison à l'API.
    if (!user || user === 'signed-out') return next(new Error('INVALID_TOKEN'));
    socket.data.userId = user.id;
    next();
  });

  io.on('connection', (socket) => {
    const { userId } = socket.data;
    // Invitée, jamais refusée : à la mise en ligne, toutes les applications
    // ouvertes sont anciennes, et leurs parties sont en cours.
    const spoken: unknown = socket.handshake.auth.v;
    if (!(typeof spoken === 'number' && spoken >= PROTOCOL_VERSION)) {
      socket.emit('app:outdated', { version: PROTOCOL_VERSION });
    }
    try {
      // Avant toute vue : le nom qu'on ne veut plus lire ne doit pas passer à
      // l'écran, même un instant.
      const hidden = users.moderation.hiddenBy(userId);
      socket.data.hidden = hidden;
      socket.emit('players:hidden', { ids: [...hidden] });
      users.touch(userId);
    } catch (error) {
      // Une base en panne ne vaut pas une connexion : sans ce filet, disque
      // plein, le socket restait ouvert sans aucun gestionnaire.
      console.error('Date de passage non enregistrée :', error instanceof Error ? error.message : 'erreur inconnue');
    }

    /** Comme `reply`, avec le seau de jetons devant : un flot d'appels est rejeté, pas traité. */
    const limited = <T,>(event: ReceivedEvent, ack: Reply<T>, produce: () => Ack<T>): void =>
      reply(socket, event, ack, () => (actionLimiter.allow(userId) ? produce() : (fail('RATE_LIMITED') as Ack<T>)));

    /**
     * La table que **ce socket** regarde.
     *
     * Un joueur peut être assis à plusieurs tables à la fois — c'est tout
     * l'intérêt du mode asynchrone. Chercher « une table dont il est membre »
     * renvoyait alors la première venue : créer une seconde partie donnait un
     * salon où ajouter un robot, régler ou démarrer n'avait aucun effet visible,
     * parce que tout partait sur l'ancienne table.
     *
     * L'onglet dit donc explicitement où il est, à chaque fois qu'il s'assoit.
     */
    const focusOn = (room: Room): Room => {
      /*
       * Un onglet ne regarde qu'une table à la fois.
       *
       * Le joueur, lui, peut être assis à cinq — mais ce socket-ci n'en affiche
       * qu'une. Tant qu'il restait attaché à la précédente, les deux tables lui
       * poussaient leurs `game:view` : le client gardait la dernière arrivée,
       * et la table affichée sautait d'une partie à l'autre au gré des coups
       * des autres joueurs. On se décroche donc de l'ancienne en s'asseyant à
       * la nouvelle — le joueur y reste membre, il n'y a simplement plus d'œil
       * dessus, ce qui est exactement la vérité.
       */
      const previous = socket.data.roomCode;
      if (previous && previous !== room.code) rooms.get(previous)?.detach(userId, socket);
      socket.data.roomCode = room.code;
      return room;
    };

    /** La table que l'onglet a dit regarder, si elle existe encore et qu'il y est assis. */
    const focusedRoom = (): Room | undefined => {
      const room = rooms.get(socket.data.roomCode ?? '');
      return room?.isMember(userId) ? room : undefined;
    };

    /**
     * La table visée par un geste ordinaire.
     *
     * Un geste fait hors ligne attend chez le client et part à la reconnexion
     * **avant** que l'onglet n'ait redemandé sa table. On l'accepte alors s'il
     * n'y a pas de doute — le joueur n'a qu'une partie. Entre deux, on refuse :
     * mieux vaut un geste à refaire qu'un coup joué ailleurs. Et un onglet dont
     * la table a fermé ne désigne pas une autre table à la place.
     */
    const myRoom = (): Room | undefined => {
      if (socket.data.roomCode) return focusedRoom();
      const [only, ...others] = rooms.gamesOf(userId);
      if (others.length > 0) return undefined;
      return only ? rooms.get(only.code) : rooms.findRoomOf(userId);
    };

    /**
     * La table visée par un geste sans retour : quitter, abandonner.
     *
     * Celle que la demande nomme, sinon celle que l'onglet regarde, et jamais
     * une devinée. Les clients d'avant n'envoient pas de code : pour eux rien ne
     * change une fois à table, et un départ parti trop tôt est refusé au lieu
     * de sortir le joueur d'une partie qu'il ne visait pas.
     */
    const leaveTable = (event: 'room:leave' | 'room:forfeit', args: unknown[], leave: (room: Room) => Ack): void => {
      const { payload, ack } = split(args);
      limited(event, ack, () => {
        let room = focusedRoom();
        if (payload !== undefined && payload !== null) {
          const parsed = joinSchema.safeParse(payload);
          if (!parsed.success) return fail('INVALID_PAYLOAD');
          room = rooms.get(normalizeCode(parsed.data.code));
          if (!room) return fail('ROOM_NOT_FOUND');
        }
        if (!room?.isMember(userId)) return fail('NOT_IN_ROOM');
        const result = leave(room);
        if (socket.data.roomCode === room.code) socket.data.roomCode = undefined;
        return result;
      });
    };

    /** La table nommée, sauf si l'onglet en regarde une autre : il est passé à autre chose. */
    const namedRoom = (code: string): Room | undefined => {
      if (socket.data.roomCode && socket.data.roomCode !== code) return undefined;
      const room = rooms.get(code);
      return room?.isMember(userId) ? room : undefined;
    };

    /**
     * Un coup de jeu, joué à la table et au moment auxquels il s'adresse.
     *
     * Un paquet retenu par le réseau arrive après que l'écran l'a annoncé perdu,
     * et que le joueur l'a refait. Il dit donc sa table et son tour : à côté, il
     * est refusé. Un client d'avant ne dit rien ; `guess` devine alors la table,
     * comme toujours.
     */
    const playMove = (
      event: 'game:deal' | 'game:discard' | 'game:draw' | 'game:zap',
      args: unknown[],
      read: (payload: unknown) => GameAction | null,
      guess: () => Room | undefined = myRoom,
    ): void => {
      const { payload, ack } = split(args);
      limited(event, ack, () => {
        const target = targetSchema.safeParse(payload ?? {});
        if (!target.success) return fail('INVALID_PAYLOAD');
        const { code, turn } = target.data;
        const room = code === undefined ? guess() : namedRoom(normalizeCode(code));
        if (!room) return fail('NOT_IN_ROOM');
        const action = read(payload);
        if (!action) return fail('INVALID_PAYLOAD');
        if (turn) {
          const now = turnOf(room.state);
          const late = !now || (['round', 'turnsPlayed', 'step'] as const).some((key) => now[key] !== turn[key]);
          if (late) return fail('BAD_PHASE');
        }
        const result = room.apply(action);
        return result.ok ? { ok: true } : fail(result.error);
      });
    };

    /**
     * Quelqu'un d'autre, assis à la même table que nous — ou pourquoi ce n'est
     * pas le cas. Un robot n'a ni nom choisi ni photo, un compte supprimé n'en a
     * plus : il n'y a rien à masquer ni à signaler.
     */
    const tablemate = (payload: unknown): { room: Room; player: Player } | ErrorCode => {
      const parsed = playerSchema.safeParse(payload);
      if (!parsed.success) return 'INVALID_PAYLOAD';
      const { playerId } = parsed.data;
      if (playerId === userId || isBotId(playerId)) return 'INVALID_PAYLOAD';
      const room = rooms.get(normalizeCode(parsed.data.code));
      if (!room?.isMember(userId)) return 'NOT_IN_ROOM';
      const player = room.state.players.find((p) => p.id === playerId);
      return player && !player.deleted && users.get(playerId) ? { room, player } : 'PLAYER_NOT_FOUND';
    };

    /** Le refus d'une table ouverte à tous, s'il en est écarté. Lu en base à l'entrée seulement, jamais à un coup. */
    const pausedHere = (): Ack<never> | null => {
      const until = users.moderation.pausedUntil(userId);
      return until === null ? null : fail('OPEN_TABLES_PAUSED', until);
    };

    const profile = (): Pick<Player, 'id' | 'pseudo' | 'avatar'> & { photo?: string | null } => {
      const user = users.get(userId)!;
      return { id: user.id, pseudo: user.pseudo, avatar: user.avatar, photo: user.photo };
    };

    /*
     * Tout le contrat, et rien que lui : un événement ajouté, retiré ou renommé
     * dans le protocole ne compile plus ici tant qu'on n'a pas suivi.
     */
    const received: ReceivedEvents = {
      /* -------------------------------------------------------------- */
      /* Salon                                                           */
      /* -------------------------------------------------------------- */

      'room:create': (ack) =>
        limited('room:create', ack, () => {
          if (rooms.gamesOf(userId).length >= MAX_ACTIVE_ROOMS) return fail('TOO_MANY_ROOMS');
          const room = focusOn(rooms.create(profile()));
          room.attach(userId, socket);
          return { ok: true, code: room.code };
        }),

      'room:join': (payload, ack) =>
        limited('room:join', ack, () => {
          const parsed = joinSchema.safeParse(payload);
          if (!parsed.success) return fail('INVALID_PAYLOAD');
          const room = rooms.get(normalizeCode(parsed.data.code));
          if (!room) return fail('ROOM_NOT_FOUND');

          if (!room.isMember(userId)) {
            if (room.hasExpelled(userId)) return fail('EXPELLED');
            if (room.state.phase !== 'lobby') return fail('GAME_ALREADY_STARTED');
            const refused = amongStrangers(room.state) && pausedHere();
            if (refused) return refused;
            const result = room.apply({ type: 'ADD_PLAYER', player: profile() });
            if (!result.ok) return fail(result.error);
            room.emitEvent({ type: 'player-joined', playerId: userId, pseudo: profile().pseudo });
          }
          focusOn(room).attach(userId, socket);
          return { ok: true, code: room.code };
        }),

      'room:quickMatch': (ack) =>
        limited('room:quickMatch', ack, () => {
          /*
           * Une table où l'on est déjà **assis à attendre** n'est pas à quitter :
           * y renvoyer, c'est reprendre sa place. Une partie déjà lancée, si —
           * « partie rapide » veut dire « trouve-moi une table maintenant », et
           * renvoyer vers un jeu en cours donnait l'impression que le bouton ne
           * faisait rien. Les parties en cours ont leur propre liste à l'accueil.
           */
          const existing = focusedRoom() ?? rooms.findRoomOf(userId);
          if (existing && existing.state.phase === 'lobby') {
            focusOn(existing).attach(userId, socket);
            return { ok: true, code: existing.code, created: false };
          }
          const refused = pausedHere();
          if (refused) return refused;
          if (rooms.gamesOf(userId).length >= MAX_ACTIVE_ROOMS) return fail('TOO_MANY_ROOMS');
          const { room, created } = rooms.quickMatch(profile());
          if (!created) room.emitEvent({ type: 'player-joined', playerId: userId, pseudo: profile().pseudo });
          focusOn(room).attach(userId, socket);
          return { ok: true, code: room.code, created };
        }),

      'room:openTables': (ack) =>
        reply(socket, 'room:openTables', ack, () =>
          readLimiter.allow(userId) ? { ok: true, tables: rooms.openTables(socket.data.hidden) } : fail('RATE_LIMITED'),
        ),

      'room:leave': (...args) =>
        leaveTable('room:leave', args, (room) => {
          room.leave(userId, socket);
          return { ok: true };
        }),

      'room:forfeit': (...args) =>
        leaveTable('room:forfeit', args, (room) => {
          const result = room.forfeit(userId, socket);
          return result.ok ? { ok: true } : fail(result.error);
        }),

      'game:away': (payload, ack) =>
        limited('game:away', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          const away = (payload as { away?: unknown } | undefined)?.away;
          if (typeof away !== 'boolean') return fail('INVALID_PAYLOAD');
          const result = room.apply({ type: 'SET_AWAY', playerId: userId, away });
          if (!result.ok) return fail(result.error);
          room.emitEvent({ type: 'player-away', playerId: userId, away });
          return { ok: true };
        }),

      'room:addBot': (ack) =>
        limited('room:addBot', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          if (room.state.hostId !== userId) return fail('NOT_HOST');
          const result = room.addBot();
          if (!result.ok) return fail(result.error);
          room.emitEvent({ type: 'player-joined', playerId: result.player.id, pseudo: result.player.pseudo });
          return { ok: true, playerId: result.player.id };
        }),

      'room:removeBot': (payload, ack) =>
        limited('room:removeBot', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          if (room.state.hostId !== userId) return fail('NOT_HOST');
          const playerId = (payload as { playerId?: unknown } | undefined)?.playerId;
          // Un robot, et rien d'autre. Sans ce contrôle, « retirer un robot »
          // acceptait n'importe quel identifiant : l'hôte pouvait exclure un
          // humain par la porte de service, sans passer par `room:kick` ni par
          // l'événement qui prévient l'intéressé.
          if (typeof playerId !== 'string' || !isBotId(playerId)) return fail('INVALID_PAYLOAD');
          const result = room.removePlayer(playerId);
          return result.ok ? { ok: true } : fail(result.error);
        }),

      'room:kick': (payload, ack) =>
        limited('room:kick', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          if (room.state.hostId !== userId) return fail('NOT_HOST');
          const playerId = (payload as { playerId?: unknown } | undefined)?.playerId;
          if (typeof playerId !== 'string' || playerId === userId) return fail('INVALID_PAYLOAD');
          // L'échec remonte tel quel : hors salon, retirer quelqu'un ne fait
          // rien, et l'hôte doit le savoir plutôt que de croire le joueur parti.
          const result = room.removePlayer(playerId);
          return result.ok ? { ok: true } : fail(result.error);
        }),

      'room:rematch': (ack) =>
        limited('room:rematch', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          if (!room.isMember(userId)) return fail('NOT_IN_ROOM');
          if (room.state.phase !== 'game-over') return fail('BAD_PHASE');
          const refused = amongStrangers(room.state) && pausedHere();
          if (refused) return refused;

          /*
           * La revanche n'appartient pas à l'hôte.
           *
           * Elle lui était réservée, et l'hôte est précisément celui qui ferme
           * son onglet le premier quand la partie est finie : les quatre autres
           * restaient devant un écran de fin avec un seul bouton, « retour à
           * l'accueil », et devaient remonter une table et se réinviter à la
           * main. C'est le moment où l'on perd une tablée entière.
           *
           * Deux qui cliquent en même temps ne font pas deux tables : la première
           * demande retient le code sur l'ancienne table, la seconde le retrouve
           * et rejoint. C'est ce qui rend l'ouverture sûre.
           */
          const existing = room.rematchCode ? rooms.get(room.rematchCode) : undefined;
          if (existing && existing.state.phase === 'lobby') {
            if (!existing.isMember(userId)) {
              const joined = existing.apply({ type: 'ADD_PLAYER', player: profile() });
              if (!joined.ok) return fail(joined.error);
              existing.emitEvent({ type: 'player-joined', playerId: userId, pseudo: profile().pseudo });
            }
            // L'appel est passé avant qu'il n'arrive. Son écran n'affiche que la
            // table qu'il a demandée : sans le refaire pour lui seul, il restait
            // devant les scores alors que la nouvelle table le comptait assis.
            socket.emit('game:event', { type: 'rematch', code: existing.code });
            focusOn(existing).attach(userId, socket);
            return { ok: true, code: existing.code };
          }

          // Une toute nouvelle table, avec son ouvreur seul dedans. L'événement
          // `rematch` est diffusé à l'ancienne : chaque client encore connecté
          // rejoint la nouvelle de lui-même — c'est ce qui fait basculer toute
          // la tablée sans que personne n'ait à retaper un code.
          const next = rooms.create(profile(), amongStrangers(room.state));
          room.rematchCode = next.code;
          room.emitEvent({ type: 'rematch', code: next.code });
          focusOn(next).attach(userId, socket);
          return { ok: true, code: next.code };
        }),

      /* -------------------------------------------------------------- */
      /* Réglages de la table                                            */
      /* -------------------------------------------------------------- */

      'room:setVariants': (payload, ack) =>
        limited('room:setVariants', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          const variants = (payload as { variants?: unknown } | undefined)?.variants;
          if (!isZapVariants(variants)) return fail('ILLEGAL_VARIANT');
          const result = room.apply({ type: 'SET_VARIANTS', playerId: userId, variants });
          return result.ok ? { ok: true } : fail(result.error);
        }),

      'room:setPace': (payload, ack) =>
        limited('room:setPace', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          const pace = (payload as { pace?: unknown } | undefined)?.pace;
          if (!isGamePace(pace)) return fail('ILLEGAL_VARIANT');
          const result = room.apply({ type: 'SET_PACE', playerId: userId, pace });
          return result.ok ? { ok: true } : fail(result.error);
        }),

      'room:setVisibility': (payload, ack) =>
        limited('room:setVisibility', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          const visibility = (payload as { visibility?: unknown } | undefined)?.visibility;
          if (!isVisibility(visibility)) return fail('ILLEGAL_VARIANT');
          const opening = visibility === 'public' && room.state.visibility !== 'public';
          const refused = opening && room.state.hostId === userId && pausedHere();
          if (refused) return refused;
          const result = room.apply({ type: 'SET_VISIBILITY', playerId: userId, visibility });
          if (!result.ok) return fail(result.error);
          // Un invité écarté était là sur invitation ; des inconnus vont entrer.
          for (const { id } of opening ? [...room.state.players] : []) {
            const until = isBotId(id) ? null : users.moderation.pausedUntil(id);
            if (until !== null) room.removePlayer(id, until);
          }
          return { ok: true };
        }),

      /* -------------------------------------------------------------- */
      /* Le jeu                                                          */
      /* -------------------------------------------------------------- */

      'game:start': (ack) =>
        limited('game:start', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          const result = room.apply({ type: 'START_GAME', playerId: userId });
          return result.ok ? { ok: true } : fail(result.error);
        }),

      'game:deal': (...args) =>
        playMove('game:deal', args, (payload) => {
          const handSize = (payload as { handSize?: unknown } | undefined)?.handSize;
          return typeof handSize === 'number' ? { type: 'DEAL', playerId: userId, handSize } : null;
        }),

      'game:discard': (...args) =>
        playMove('game:discard', args, (payload) => {
          const parsed = discardSchema.safeParse(payload);
          return parsed.success ? { type: 'DISCARD', playerId: userId, cardIds: parsed.data.cardIds } : null;
        }),

      'game:draw': (...args) =>
        playMove('game:draw', args, (payload) => {
          const parsed = drawSchema.safeParse(payload);
          return parsed.success ? { type: 'DRAW', playerId: userId, from: parsed.data } : null;
        }),

      // L'annonce et les éliminations sont diffusées par `Room.apply`, qui seul
      // voit celles qui viennent d'arriver. Trente points si elle échoue : sans
      // table nommée, elle ne part que de celle qu'on regarde.
      'game:zap': (...args) =>
        playMove('game:zap', args, () => ({ type: 'CALL_ZAP', playerId: userId }), focusedRoom),

      'game:nextRound': (ack) =>
        limited('game:nextRound', ack, () => {
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          const result = room.apply({ type: 'NEXT_ROUND', playerId: userId });
          return result.ok ? { ok: true } : fail(result.error);
        }),

      'game:log': (ack) =>
        reply(socket, 'game:log', ack, () => {
          if (!readLimiter.allow(userId)) return fail('RATE_LIMITED');
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          if (!room.isMember(userId)) return fail('NOT_IN_ROOM');
          // Journal strictement public : qui a donné, posé, ramassé, pioché à
          // l'aveugle. Aucune main, aucune carte de la pioche.
          return { ok: true, log: room.state.round?.log ?? [] };
        }),

      'game:emote': (payload, ack) =>
        reply(socket, 'game:emote', ack, () => {
          // Seau dédié, plus strict : l'émote se diffuse à toute la table sans
          // limite naturelle de tour, c'est la seule voie de spam possible.
          if (!emoteLimiter.allow(userId)) return fail('RATE_LIMITED');
          const room = myRoom();
          if (!room) return fail('NOT_IN_ROOM');
          const emote = (payload as { emote?: unknown } | undefined)?.emote;
          if (!isEmoteId(emote)) return fail('INVALID_PAYLOAD');
          room.emitEvent({ type: 'emote', playerId: userId, emote });
          return { ok: true };
        }),

      /* -------------------------------------------------------------- */
      /* Entre joueurs : rien de ceci n'est dit à la table               */
      /* -------------------------------------------------------------- */

      'player:report': (payload, ack) =>
        reply(socket, 'player:report', ack, () => {
          if (!reportLimiter.allow(userId)) return fail('RATE_LIMITED');
          const target = tablemate(payload);
          if (typeof target === 'string') return fail(target);
          const { room, player } = target;
          const { reason } = payload as { reason?: unknown };
          // Ce que l'auteur avait sous les yeux : à une table ouverte, aucune photo.
          const photo = amongStrangers(room.state) ? null : hashFromAddress(player.photo);
          if (!isReportReason(reason) || (reason === 'photo' && !photo)) return fail('INVALID_PAYLOAD');
          const isNew = users.moderation.report({
            reporterId: userId,
            reportedId: player.id,
            pseudo: player.pseudo,
            photo: photo ?? '',
            code: room.code,
            reason,
          });
          // Un doublon est accepté comme le premier : il n'y a rien à refaire.
          if (isNew) log('warn', 'report.received', { open: users.moderation.openReports() });
          return { ok: true };
        }),

      'player:hide': (payload, ack) =>
        limited('player:hide', ack, () => {
          const target = tablemate(payload);
          if (typeof target === 'string') return fail(target);
          users.moderation.hide(userId, target.player.id);
          socket.data.hidden = users.moderation.hiddenBy(userId);
          return { ok: true };
        }),

      'player:unhide': (payload, ack) =>
        limited('player:unhide', ack, () => {
          const playerId = (payload as { playerId?: unknown } | undefined)?.playerId;
          if (typeof playerId !== 'string') return fail('INVALID_PAYLOAD');
          users.moderation.unhide(userId, playerId);
          socket.data.hidden = users.moderation.hiddenBy(userId);
          return { ok: true };
        }),

      /* -------------------------------------------------------------- */
      /* Profil                                                          */
      /* -------------------------------------------------------------- */

      'profile:update': (payload, ack) =>
        limited('profile:update', ack, () => {
          const parsed = profileSchema.safeParse(payload);
          if (!parsed.success) return fail('INVALID_PAYLOAD');
          users.updateProfile(userId, parsed.data.pseudo, parsed.data.avatar);
          const room = focusedRoom() ?? rooms.findRoomOf(userId);
          room?.apply({
            type: 'UPDATE_PROFILE',
            playerId: userId,
            pseudo: parsed.data.pseudo,
            avatar: parsed.data.avatar,
          });
          return { ok: true };
        }),
    };
    for (const event of Object.keys(received) as ReceivedEvent[]) socket.on(event, received[event]);

    socket.on('disconnect', () => {
      /*
       * On se décroche de la table que ce socket regardait, et d'elle seule.
       *
       * La version précédente balayait `gamesOf(userId)`, qui **exclut les
       * parties terminées** : un onglet resté sur l'écran de fin n'était jamais
       * détaché, et la table gardait son socket mort à vie — elle continuait à
       * compter un joueur connecté, donc n'était jamais balayée, donc restait
       * en mémoire et en base. Une soirée de parties finies suffisait à faire
       * grossir le processus sans rien qui puisse le faire redescendre.
       */
      const code = socket.data.roomCode;
      if (code) rooms.get(code)?.detach(userId, socket);
    });
  });
}
