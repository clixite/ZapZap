import {
  DEFAULT_AVATAR,
  amongStrangers,
  isBotId,
  shownAvatar,
  type ActiveGame,
  type ExpulsionNotice,
  type GameState,
  type OpenTable,
  type Player,
} from '@zapzap/shared';
import { newUserId } from '../auth/tokens';
import { config } from '../config';
import type { Db } from '../db/db';
import { eraseFromGame } from '../db/erase';
import { HIDDEN_NAME } from '../db/moderation.repo';
import { UsersRepo } from '../db/users.repo';
import { describeError, log } from '../log';
import { metrics } from '../metrics';
import type { Broadcaster, OpenTabs } from '../sockets/contract';
import { Room, type RoomOptions } from './Room';
import { RoomIndex } from './RoomIndex';
import { generateCode } from './roomCodes';
import { decodeState, encodeState } from './savedState';

interface SavedRow {
  code: string;
  state: string;
  updated_at: number;
}

type HostInfo = Pick<Player, 'id' | 'pseudo' | 'avatar'> & { photo?: string | null };

/**
 * Tables ouvertes proposées à l'accueil.
 *
 * La liste est au bas de l'écran et se redemande toutes les cinq secondes : au-
 * delà d'une dizaine personne ne la lit, et cinq mille tables faisaient une
 * réponse d'un mégaoctet. Qui veut simplement jouer a « partie rapide ».
 */
export const OPEN_TABLES_SHOWN = 10;

/**
 * Une partie finie avec un exclu reste ce temps-là, pour que chacun apprenne
 * comment elle a fini.
 *
 * Elle occupe une place parmi `maxRooms`. À cinq mille joueurs dont un tiers
 * « chacun son heure », si tous laissaient tomber leurs cinq parties à deux,
 * 4 200 finiraient ainsi chaque jour : trois jours en gardent 12 500, avec la
 * place de jouer à côté ; une semaine, 29 000, et plus personne n'ouvre de table.
 */
export const EXPULSION_KEPT_MS = 3 * 24 * 60 * 60_000;

/**
 * Avertissements demandés par balayage : chacun est un chiffrement et une
 * connexion sur le fil qui sert les tables. Il n'y en a autant à la fois
 * qu'après une panne ; les suivants partent une minute plus tard.
 */
export const WARNINGS_PER_SWEEP = 100;

/** Personne de masqué : ce que valent les listes quand on ne les demande pour personne. */
const NOBODY: ReadonlySet<string> = new Set();

/** Ce qu'une coupure brutale peut coûter : tout changement est sur le disque dans ce délai. */
const SAVE_WITHIN_MS = 2_000;
/** D'une tranche d'écriture à la suivante. */
const SAVE_STEP_MS = 50;

/** Plus une table de libre. Les gestionnaires en font un refus lisible, pas une panne. */
export class ServerFullError extends Error {}

/**
 * Un salon que son dernier humain a quitté.
 *
 * Quitté, pas perdu de vue : un hôte parti coller son invitation garde son
 * siège, et ce salon-là n'est pas désert. Voir `Room.releaseSeat`.
 */
function isDeserted({ phase, players }: GameState): boolean {
  return phase === 'lobby' && !players.some((p) => !isBotId(p.id));
}

/**
 * Une partie qui n'attend plus personne : finie, ou sans plus aucun humain.
 *
 * Entre robots elle ne finira jamais — ils ne jouent pas pour une salle vide —
 * et elle gardait sa place une semaine.
 */
function isOver({ phase, players }: GameState): boolean {
  return phase === 'game-over' || (phase !== 'lobby' && players.every((p) => isBotId(p.id) || p.forfeited));
}

/**
 * L'ensemble des tables.
 *
 * Deux responsabilités qu'on aurait tort de séparer : garder les tables
 * vivantes en mémoire, et les faire survivre à un redémarrage. Le second point
 * n'est pas un luxe — une partie asynchrone dure des jours, et un déploiement
 * ne doit pas la perdre.
 */
export class RoomManager {
  private rooms = new Map<string, Room>();
  private index = new RoomIndex();
  private sweepTimer: ReturnType<typeof setInterval>;

  constructor(
    private io: Broadcaster & OpenTabs,
    private db: Db | null = null,
    private roomOptions: RoomOptions = {},
    /** Appelé une fois par partie, au passage en fin de partie : stats, historique. */
    private onGameOver?: (room: Room) => void,
    /** Appelé quand la table attend quelqu'un qui n'a pas d'onglet ouvert. */
    private onTurnAwaited?: (room: Room, playerId: string) => void,
    /** Appelé quand quelqu'un va être exclu ; rend vrai s'il n'y a plus à le redire. */
    private onExpulsionNear?: (room: Room, playerId: string, leftMs: number) => Promise<boolean>,
  ) {
    this.restore();
    this.sweepTimer = setInterval(() => this.sweep(), 60_000);
    // Le balayage ne doit pas empêcher le processus de s'arrêter.
    this.sweepTimer.unref?.();
  }

  /* ---------------------------------------------------------------- */
  /* Persistance                                                       */
  /* ---------------------------------------------------------------- */

  /**
   * L'écriture, préparée une fois pour toutes.
   *
   * `db.prepare()` recompile la requête à chaque appel. Sur un chemin parcouru à
   * chaque coup de chaque table, c'est une recompilation par coup pour rien.
   */
  private writeStmt: { run: (...args: [string, string, number]) => unknown } | null = null;

  /**
   * Tables dont l'état a changé et attend d'être écrit, depuis le premier
   * changement non écrit. La plus ancienne est toujours en tête : une table qui
   * change encore garde son rang. L'heure est celle de `performance`, qu'aucune
   * remise à l'heure de la machine ne fait reculer.
   */
  private dirty = new Map<string, { room: Room; since: number }>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Tables que la base refuse d'écrire : dit une fois au journal, pas toutes les deux secondes. */
  private unsaved = new Set<string>();

  /**
   * L'état part sur le disque, mais pas à chaque coup.
   *
   * `better-sqlite3` est **synchrone** : chaque écriture bloque la boucle
   * d'événements pour toutes les autres tables. Une partie à cinq produisait
   * près de quatre cents écritures de six kilo-octets — deux mégaoctets par
   * partie et par table, sur le fil qui doit diffuser les vues de tout le monde.
   *
   * On regroupe donc : au plus une écriture toutes les deux secondes par table.
   * Et on étale : à mille deux cents tables, les écrire d'un trait tenait le fil
   * quarante millisecondes, toutes les deux secondes. Voir `due`.
   *
   * Ce qu'on risque en cas de coupure brutale, c'est deux secondes de jeu —
   * alors que les moments qui comptent vraiment (changement de phase, fin de
   * partie, table vide, arrêt du serveur) forcent l'écriture immédiate.
   */
  private persist(room: Room, immediate = false): void {
    if (!this.db) return;
    const waiting = this.dirty.get(room.code);
    if (waiting) waiting.room = room;
    else this.dirty.set(room.code, { room, since: performance.now() });
    if (immediate) this.save([room]);
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer || this.dirty.size === 0) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save(this.due());
      this.scheduleSave();
    }, SAVE_STEP_MS);
    this.saveTimer.unref?.();
  }

  /**
   * Les tables à écrire maintenant : le moins possible, sans jamais être en retard.
   *
   * Chacune peut attendre deux secondes, et c'est ce qui regroupe ses coups.
   * Mais si trop d'échéances approchent ensemble, on prend de l'avance : la
   * n-ième table en attente, à k pas de la sienne, demande n/k écritures par pas.
   */
  private due(): Room[] {
    const now = performance.now();
    let rank = 0;
    let quota = 0;
    for (const { since } of this.dirty.values()) {
      rank += 1;
      const stepsLeft = Math.max(1, Math.floor((since + SAVE_WITHIN_MS - now) / SAVE_STEP_MS));
      quota = Math.max(quota, Math.floor(rank / stepsLeft));
    }
    const rooms: Room[] = [];
    for (const { room } of this.dirty.values()) {
      if (rooms.length >= quota) break;
      rooms.push(room);
    }
    return rooms;
  }

  /** Écrit tout ce qui attend, sans étaler : à l'arrêt, il n'y a plus de fil à ménager. */
  private flush(): void {
    this.save([...this.dirty.values()].map(({ room }) => room));
  }

  /**
   * Écrit ces tables. Celles que le disque refuse reprennent leur attente du
   * début : les redemander à chaque tranche occuperait le fil pour rien.
   *
   * Un disque plein ne doit rien arrêter d'autre que la sauvegarde : l'exception
   * remontait jusqu'au coup qui venait d'être joué, privait la fin de partie de
   * ses statistiques et empêchait le serveur de s'éteindre. Le journal n'a
   * qu'une ligne par lot, et ne redit pas une table déjà signalée : ce n'est pas
   * le moment de remplir le disque.
   */
  private save(rooms: Room[]): void {
    const refused: string[] = [];
    let reason: unknown;
    for (const room of rooms) {
      try {
        this.write(room);
        this.dirty.delete(room.code);
        if (this.unsaved.delete(room.code)) log('info', 'room.saved_again', { table: room.code });
      } catch (error) {
        this.dirty.delete(room.code);
        this.dirty.set(room.code, { room, since: performance.now() });
        if (!this.unsaved.has(room.code)) refused.push(room.code);
        this.unsaved.add(room.code);
        reason = error;
      }
    }
    if (refused.length === 0) return;
    log('error', 'room.save_failed', { count: refused.length, tables: refused.slice(0, 10), ...describeError(reason) });
  }

  private write(room: Room): void {
    if (!this.db) return;
    this.writeStmt ??= this.db.prepare(
      `INSERT INTO live_rooms (code, state, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
    );
    this.writeStmt.run(room.code, encodeState(room.state), room.updatedAt);
  }

  private forget(code: string): void {
    // Sans quoi une écriture en attente ferait renaître la table effacée.
    this.dirty.delete(code);
    this.unsaved.delete(code);
    try {
      this.db?.prepare('DELETE FROM live_rooms WHERE code = ?').run(code);
    } catch (error) {
      // Elle reviendra au prochain démarrage, et sera balayée à nouveau.
      log('error', 'room.delete_failed', { table: code, ...describeError(error) });
    }
  }

  private restore(): void {
    if (!this.db) return;
    const users = new UsersRepo(this.db);
    const rows = this.db.prepare('SELECT code, state, updated_at FROM live_rooms').all() as SavedRow[];

    for (const row of rows) {
      let room: Room | undefined;
      try {
        const state = decodeState(row.state);
        const host = state.players.find((p) => p.id === state.hostId) ?? state.players[0];
        if (!host || isDeserted(state)) {
          this.forget(row.code);
          continue;
        }
        // La photo se reprend du compte, pas de la sauvegarde : une version
        // antérieure y écrivait l'image entière, et le joueur a pu en changer —
        // ou supprimer son compte — pendant que le serveur était arrêté.
        for (const player of state.players) {
          if (isBotId(player.id)) continue;
          player.photo = users.get(player.id)?.photo ?? null;
          if (!player.deleted) player.avatar = shownAvatar(player.avatar);
        }
        room = new Room(this.io, state.code, host, this.callbacks(), this.roomOptions, state);
        room.updatedAt = row.updated_at;
        // Une table reprise s'est déjà annoncée par `onChanged` : elle est indexée.
        this.rooms.set(room.code, room);
      } catch (error) {
        // Une table qu'on ne sait pas relire ne doit pas empêcher les autres de
        // revenir — c'est arrivé jusqu'au refus de démarrer.
        if (room) {
          room.dispose();
          this.index.delete(room);
          this.dirty.delete(room.code);
        }
        this.setAside(row, error);
      }
    }
  }

  /** Range une partie illisible hors du chemin, sans rien en perdre. */
  private setAside(row: SavedRow, cause: unknown): void {
    log('error', 'room.unreadable', { table: row.code, ...describeError(cause) });
    // En entier dans la base, à côté de la partie : c'est là qu'on ira la réparer.
    const reason = cause instanceof Error ? cause.message : String(cause);
    try {
      this.db?.transaction(() => {
        this.db
          ?.prepare('INSERT INTO live_rooms_aside (code, state, updated_at, reason, aside_at) VALUES (?, ?, ?, ?, ?)')
          .run(row.code, row.state, row.updated_at, reason, Date.now());
        this.db?.prepare('DELETE FROM live_rooms WHERE code = ?').run(row.code);
      })();
    } catch (error) {
      // Elle reste où elle est : on la retrouvera au prochain démarrage.
      log('error', 'room.set_aside_failed', { table: row.code, ...describeError(error) });
    }
  }

  private callbacks() {
    return {
      onChanged: (room: Room) => {
        this.index.update(room);
        this.persist(room);
      },
      onGameOver: (room: Room) => {
        // Fin de partie : on écrit tout de suite, c'est l'état qu'on ne veut
        // perdre sous aucun prétexte.
        this.persist(room, true);
        try {
          this.onGameOver?.(room);
        } catch (error) {
          // L'enregistrement des statistiques ne doit jamais faire tomber la
          // table : la partie est finie, les joueurs regardent le classement.
          log('error', 'room.game_over_failed', { table: room.code, ...describeError(error) });
        }
      },
      onEmpty: (room: Room) => {
        // Plus personne n'y est assis : son code ne mène à rien, il sert à d'autres.
        if (isDeserted(room.state)) return this.remove(room.code, 'Partie fermée.');
        // Sinon une table vide n'est pas fermée sur-le-champ : quelqu'un peut
        // revenir, et une partie asynchrone est vide par nature. Le balayage
        // tranchera.
        // Écriture immédiate : plus personne ne jouera pour déclencher le
        // regroupement.
        this.persist(room, true);
      },
      onTurnAwaited: (room: Room, playerId: string) => {
        try {
          this.onTurnAwaited?.(room, playerId);
        } catch (error) {
          // Une notification qui échoue ne doit jamais bloquer la partie : le
          // joueur rouvrira l'application de lui-même, c'est le pire des cas.
          log('error', 'room.turn_notice_failed', { table: room.code, ...describeError(error) });
        }
      },
      onExpulsionNear: async (room: Room, playerId: string, leftMs: number) => {
        try {
          return (await this.onExpulsionNear?.(room, playerId, leftMs)) ?? true;
        } catch (error) {
          log('error', 'room.expulsion_notice_failed', { table: room.code, ...describeError(error) });
          return false;
        }
      },
    };
  }

  /* ---------------------------------------------------------------- */
  /* Cycle de vie                                                      */
  /* ---------------------------------------------------------------- */

  /**
   * Lève `ServerFullError` quand toutes les tables sont prises.
   *
   * `strangers` : ceux qu'on y attend ne se connaissent pas, voir `GameState.strangers`.
   */
  create(host: HostInfo, strangers = false): Room {
    if (this.rooms.size >= config.maxRooms) throw new ServerFullError();
    const code = generateCode((c) => this.rooms.has(c));
    const room = new Room(this.io, code, host, this.callbacks(), this.roomOptions);
    if (strangers) room.state.strangers = true;
    this.rooms.set(code, room);
    this.index.update(room);
    this.persist(room);
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  /**
   * La table où ce joueur est assis — partie finie comprise.
   *
   * `gamesOf` exclut les parties terminées (elles n'ont rien à faire dans
   * « mes parties en cours »), mais la revanche se demande précisément depuis
   * l'écran de fin : il faut pouvoir retrouver cette table-là. À défaut d'une
   * autre seulement : finie sur une exclusion, elle est gardée plusieurs jours.
   */
  findRoomOf(userId: string): Room | undefined {
    const rooms = this.index.roomsOf(userId).filter((room) => room.isMember(userId));
    return rooms.find((room) => room.state.phase !== 'game-over') ?? rooms[0];
  }

  remove(code: string, reason: string): void {
    const room = this.rooms.get(code);
    if (!room) return;
    room.close(reason);
    this.drop(room);
  }

  /**
   * Oublie une table partout où elle est connue.
   *
   * L'écriture groupée en fait partie : une table fermée dans les deux secondes
   * qui suivent son dernier changement attendait encore d'être écrite, et le
   * minuteur la remettait en base juste après qu'on l'en avait effacée. Elle
   * revenait alors au redémarrage suivant.
   */
  private drop(room: Room): void {
    this.rooms.delete(room.code);
    this.index.delete(room);
    this.dirty.delete(room.code);
    this.forget(room.code);
  }

  /** Les tables où ce joueur est assis, et lesquelles l'attendent. `hidden` : ceux qu'il a masqués. */
  gamesOf(userId: string, hidden = NOBODY): ActiveGame[] {
    const games: ActiveGame[] = [];
    for (const room of this.index.roomsOf(userId)) {
      const state = room.state;
      const me = state.players.find((p) => p.id === userId);
      // Qui est parti pour de bon reste au tableau, mais n'est plus de la partie.
      if (state.phase === 'game-over' || !me || me.forfeited) continue;

      const round = state.round;
      const pendingSeat =
        state.phase === 'dealing' ? round?.dealerSeat : state.phase === 'playing' ? round?.currentSeat : undefined;
      const pending = pendingSeat === undefined ? null : (state.players.find((p) => p.seat === pendingSeat) ?? null);

      games.push({
        code: state.code,
        phase: state.phase,
        pace: state.pace,
        playersCount: state.players.length,
        myTurn: pending?.id === userId,
        waitingFor: pending && pending.id !== userId ? pending.pseudo : null,
        ...(pending && hidden.has(pending.id) && { waitingFor: HIDDEN_NAME.pseudo, waitingForHidden: true }),
        round: state.roundIndex + 1,
        myScore: me.totalScore,
        updatedAt: room.updatedAt,
      });
    }
    // Celle qui attend après nous d'abord : c'est la seule qu'on cherche.
    return games.sort((a, b) => Number(b.myTurn) - Number(a.myTurn) || b.updatedAt - a.updatedAt);
  }

  /**
   * Les exclusions que ce joueur n'a peut-être pas vues se produire : la sienne,
   * ou celle qui l'a fait gagner. La partie n'est alors plus « en cours », et
   * disparaissait de l'accueil sans un mot.
   */
  expulsionsOf(userId: string, hidden = NOBODY): ExpulsionNotice[] {
    const notices: ExpulsionNotice[] = [];
    for (const { state } of this.index.roomsOf(userId)) {
      const me = state.players.find((p) => p.id === userId);
      if (me?.expelled) notices.push({ code: state.code, pseudo: null });
      if (!me || me.forfeited || state.phase !== 'game-over') continue;
      // Classé deuxième, il ne restait plus qu'un joueur : c'est ce qui a fini la
      // partie. Exclu plus tôt, la suite s'est jouée normalement, et à table.
      const last = state.players.find((p) => p.expelled && p.finishRank === 2);
      if (!last) continue;
      const { pseudo } = HIDDEN_NAME;
      if (hidden.has(last.id)) notices.push({ code: state.code, pseudo, hidden: true });
      else notices.push({ code: state.code, pseudo: last.pseudo, ...(last.deleted && { deleted: true }) });
    }
    return notices;
  }

  /**
   * Le profil a changé ailleurs qu'à table : toutes ses tables l'apprennent.
   *
   * Rien n'est rediffusé à celles qui affichent déjà la bonne identité.
   */
  profileChanged(user: HostInfo): void {
    const { id: playerId, pseudo, avatar, photo = null } = user;
    for (const room of this.index.roomsOf(playerId)) {
      const me = room.state.players.find((p) => p.id === playerId);
      if (!me || (me.pseudo === pseudo && me.avatar === avatar && (me.photo ?? null) === photo)) continue;
      room.apply({ type: 'UPDATE_PROFILE', playerId, pseudo, avatar, photo });
    }
  }

  /**
   * Il est écarté des tables ouvertes à tous : il sort de celles qui n'ont pas
   * commencé. Une partie lancée se finit, et ses salons sur code ne bougent pas.
   * Rend le nombre de salons quittés.
   */
  leaveOpenLobbies(userId: string, until: number): number {
    const lobbies = this.index
      .roomsOf(userId)
      .filter(({ state }) => state.phase === 'lobby' && amongStrangers(state));
    for (const room of lobbies) {
      room.removePlayer(userId, until);
      if (isDeserted(room.state)) this.remove(room.code, 'Partie fermée.');
    }
    return lobbies.length;
  }

  /**
   * Son compte n'existe plus : il quitte toutes ses tables, et son nom avec lui.
   *
   * L'effacement passe avant l'abandon. Dans l'autre ordre, la table annoncerait
   * une dernière fois son départ sous son nom, à tout le monde.
   */
  forgetPlayer(userId: string): void {
    const seats: { room: Room; ghostId: string }[] = [];
    for (const room of this.index.roomsOf(userId)) {
      if (!room.state.players.some((p) => p.id !== userId && !isBotId(p.id) && !p.deleted)) {
        this.remove(room.code, 'Partie fermée.');
        continue;
      }
      // Un identifiant neuf par table : rien ne doit les relier entre elles.
      const ghostId = newUserId();
      room.state = JSON.parse(eraseFromGame(JSON.stringify(room.state), userId, ghostId)!) as GameState;
      seats.push({ room, ghostId });
    }
    // Ses onglets, avant la première diffusion : aucune place ne leur répond plus.
    this.closeTabs(userId);
    for (const { room, ghostId } of seats) {
      const seat = room.state.players.find((p) => p.id === ghostId)!;
      if (room.state.phase === 'game-over' || seat.eliminated) room.broadcastViews();
      else room.forfeit(ghostId);
      this.index.update(room);
      this.persist(room, true);
    }
  }

  /** Raccroche aux onglets du joueur, sauf `except`. Il garde ses places. */
  closeTabs(userId: string, except?: string): void {
    for (const [id, socket] of this.io.sockets.sockets) {
      if (id !== except && socket.data.userId === userId) socket.disconnect(true);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Tables publiques                                                  */
  /* ---------------------------------------------------------------- */

  /** La plus remplie d'abord : on complète une table plutôt que d'en semer. */
  private openRooms(): Room[] {
    return this.index
      .openRooms()
      .sort(({ state: a }, { state: b }) => b.players.length - a.players.length || a.createdAt - b.createdAt);
  }

  openTables(hidden = NOBODY): OpenTable[] {
    return this.openRooms()
      .slice(0, OPEN_TABLES_SHOWN)
      .map(({ state }) => {
        const host = state.players.find((p) => p.id === state.hostId);
        return {
          code: state.code,
          hostPseudo: host?.pseudo ?? '?',
          hostAvatar: host?.avatar ?? DEFAULT_AVATAR,
          ...(hidden.has(state.hostId) && { hostPseudo: HIDDEN_NAME.pseudo, hostAvatar: HIDDEN_NAME.avatar, hostHidden: true }),
          playersCount: state.players.length,
          maxPlayers: state.maxPlayers,
          variants: state.variants,
          pace: state.pace,
          createdAt: state.createdAt,
        };
      });
  }

  /**
   * Partie rapide.
   *
   * On s'assoit à la table publique la plus avancée plutôt que d'en ouvrir une
   * de plus : sans cette préférence, dix joueurs arrivant en même temps
   * ouvriraient dix tables d'un joueur et personne ne jouerait.
   */
  quickMatch(user: HostInfo): { room: Room; created: boolean } {
    for (const room of this.openRooms()) {
      if (room.isMember(user.id)) continue;
      const result = room.apply({ type: 'ADD_PLAYER', player: user });
      if (result.ok) return { room, created: false };
    }

    const room = this.create(user);
    room.apply({ type: 'SET_VISIBILITY', playerId: user.id, visibility: 'public' });
    return { room, created: true };
  }

  /** Tables vivantes en mémoire — pour la sonde de santé. */
  get size(): number {
    return this.rooms.size;
  }

  /* ---------------------------------------------------------------- */
  /* Balayage                                                          */
  /* ---------------------------------------------------------------- */

  sweep(now = Date.now()): void {
    let warnings = WARNINGS_PER_SWEEP;
    for (const room of this.rooms.values()) {
      if (isDeserted(room.state)) {
        this.remove(room.code, 'Partie fermée.');
        continue;
      }
      room.checkStalled(now);
      room.checkOverdue(now);
      if (warnings > 0 && room.warnOverdue(now)) warnings -= 1;
      if (room.connectedCount() > 0) continue;
      // Une partie asynchrone est vide par nature : la fermer parce que
      // personne n'est en ligne serait exactement l'inverse du mode.
      let idleMs = room.state.pace === 'async' ? config.asyncRoomIdleMs : config.roomIdleMs;
      // Une partie finie s'oublie aussitôt, sauf si quelqu'un en a été exclu :
      // personne n'était devant, et chacun doit pouvoir apprendre comment.
      const over = isOver(room.state);
      if (over) idleMs = EXPULSION_KEPT_MS;
      const forgotten = over && !room.state.players.some((p) => p.expelled);
      if (forgotten || now - room.updatedAt > idleMs) {
        if (!over && room.state.phase !== 'lobby') metrics.count('gamesAbandoned');
        room.dispose();
        this.drop(room);
      }
    }
  }

  stop(): void {
    clearInterval(this.sweepTimer);
    // Rien ne doit rester en attente d'écriture quand le processus s'arrête :
    // c'est le seul moment où le regroupement pourrait coûter une partie.
    this.flush();
    this.dirty.clear();
    for (const room of this.rooms.values()) room.dispose();
    this.rooms.clear();
    this.index.clear();
  }
}
