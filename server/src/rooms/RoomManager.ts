import type { Server } from 'socket.io';
import { isBotId, type ActiveGame, type ExpulsionNotice, type OpenTable, type Player } from '@zapzap/shared';
import { config } from '../config';
import type { Db } from '../db/db';
import { UsersRepo } from '../db/users.repo';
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
    private io: Server,
    private db: Db | null = null,
    private roomOptions: RoomOptions = {},
    /** Appelé une fois par partie, au passage en fin de partie : stats, historique. */
    private onGameOver?: (room: Room) => void,
    /** Appelé quand la table attend quelqu'un qui n'a pas d'onglet ouvert. */
    private onTurnAwaited?: (room: Room, playerId: string) => void,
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

  /** Tables dont l'état a changé et attend d'être écrit. */
  private dirty = new Map<string, Room>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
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
   * Ce qu'on risque en cas de coupure brutale, c'est deux secondes de jeu —
   * alors que les moments qui comptent vraiment (changement de phase, fin de
   * partie, table vide, arrêt du serveur) forcent l'écriture immédiate.
   */
  private persist(room: Room, immediate = false): void {
    if (!this.db) return;
    this.dirty.set(room.code, room);
    if (immediate) this.save([room]);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.dirty.size === 0) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
      this.scheduleFlush();
    }, 2_000);
    this.flushTimer.unref?.();
  }

  /** Écrit tout ce qui attend. Appelé par le minuteur et à l'arrêt. */
  private flush(): void {
    this.save(this.dirty.values());
  }

  /**
   * Écrit ces tables. Celles que le disque refuse restent en attente.
   *
   * Un disque plein ne doit rien arrêter d'autre que la sauvegarde : l'exception
   * remontait jusqu'au coup qui venait d'être joué, privait la fin de partie de
   * ses statistiques et empêchait le serveur de s'éteindre. Le journal n'a
   * qu'une ligne par lot, et ne redit pas une table déjà signalée : ce n'est pas
   * le moment de remplir le disque.
   */
  private save(rooms: Iterable<Room>): void {
    const refused: string[] = [];
    let reason: unknown;
    for (const room of rooms) {
      try {
        this.write(room);
        this.dirty.delete(room.code);
        if (this.unsaved.delete(room.code)) console.log(`[room ${room.code}] enregistrée de nouveau.`);
      } catch (error) {
        if (!this.unsaved.has(room.code)) refused.push(room.code);
        this.unsaved.add(room.code);
        reason = error;
      }
    }
    if (refused.length === 0) return;
    const some = refused.slice(0, 10).join(', ') + (refused.length > 10 ? '…' : '');
    console.error(`${refused.length} table(s) non sauvegardée(s), ${some} :`, String(reason));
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
      console.error(`Table ${code} non effacée :`, String(error));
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
        if (!host) {
          this.forget(row.code);
          continue;
        }
        // La photo se reprend du compte, pas de la sauvegarde : une version
        // antérieure y écrivait l'image entière, et le joueur a pu en changer —
        // ou supprimer son compte — pendant que le serveur était arrêté.
        for (const player of state.players) {
          if (!isBotId(player.id)) player.photo = users.get(player.id)?.photo ?? null;
        }
        room = new Room(this.io, state.code, host, this.callbacks(), this.roomOptions, state);
        room.updatedAt = row.updated_at;
        // Personne n'est connecté au redémarrage : l'état persisté peut affirmer
        // le contraire, il faut le remettre d'équerre avant la première diffusion.
        for (const player of state.players) {
          if (!isBotId(player.id) && player.connected) {
            room.apply({ type: 'SET_CONNECTED', playerId: player.id, connected: false });
          }
        }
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
        this.setAside(row, error instanceof Error ? error.message : String(error));
      }
    }
  }

  /** Range une partie illisible hors du chemin, sans rien en perdre. */
  private setAside(row: SavedRow, reason: string): void {
    console.error(`Table ${row.code} illisible, mise de côté : ${reason}`);
    try {
      this.db?.transaction(() => {
        this.db
          ?.prepare('INSERT INTO live_rooms_aside (code, state, updated_at, reason, aside_at) VALUES (?, ?, ?, ?, ?)')
          .run(row.code, row.state, row.updated_at, reason, Date.now());
        this.db?.prepare('DELETE FROM live_rooms WHERE code = ?').run(row.code);
      })();
    } catch (error) {
      // Elle reste où elle est : on la retrouvera au prochain démarrage.
      console.error(`Table ${row.code} non rangée :`, String(error));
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
          console.error('onGameOver a échoué :', error);
        }
      },
      onEmpty: (room: Room) => {
        // Une table vide n'est pas fermée sur-le-champ : quelqu'un peut revenir,
        // et une partie asynchrone est vide par nature. Le balayage tranchera.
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
          console.error('onTurnAwaited a échoué :', error);
        }
      },
    };
  }

  /* ---------------------------------------------------------------- */
  /* Cycle de vie                                                      */
  /* ---------------------------------------------------------------- */

  create(host: HostInfo): Room {
    const code = generateCode((c) => this.rooms.has(c));
    const room = new Room(this.io, code, host, this.callbacks(), this.roomOptions);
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

  /** Les tables où ce joueur est assis, et lesquelles l'attendent. */
  gamesOf(userId: string): ActiveGame[] {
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
  expulsionsOf(userId: string): ExpulsionNotice[] {
    const notices: ExpulsionNotice[] = [];
    for (const { state } of this.index.roomsOf(userId)) {
      const me = state.players.find((p) => p.id === userId);
      if (me?.expelled) notices.push({ code: state.code, pseudo: null });
      if (!me || me.forfeited || state.phase !== 'game-over') continue;
      // Classé deuxième, il ne restait plus qu'un joueur : c'est ce qui a fini la
      // partie. Exclu plus tôt, la suite s'est jouée normalement, et à table.
      const last = state.players.find((p) => p.expelled && p.finishRank === 2);
      if (last) notices.push({ code: state.code, pseudo: last.pseudo });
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

  /* ---------------------------------------------------------------- */
  /* Tables publiques                                                  */
  /* ---------------------------------------------------------------- */

  openTables(): OpenTable[] {
    const tables = this.index.openRooms().map(({ state }): OpenTable => {
      const host = state.players.find((p) => p.id === state.hostId);
      return {
        code: state.code,
        hostPseudo: host?.pseudo ?? '?',
        hostAvatar: host?.avatar ?? '⚡',
        playersCount: state.players.length,
        maxPlayers: state.maxPlayers,
        variants: state.variants,
        pace: state.pace,
        createdAt: state.createdAt,
      };
    });
    // La plus remplie d'abord : on complète une table plutôt que d'en semer.
    return tables.sort((a, b) => b.playersCount - a.playersCount || a.createdAt - b.createdAt);
  }

  /**
   * Partie rapide.
   *
   * On s'assoit à la table publique la plus avancée plutôt que d'en ouvrir une
   * de plus : sans cette préférence, dix joueurs arrivant en même temps
   * ouvriraient dix tables d'un joueur et personne ne jouerait.
   */
  quickMatch(user: HostInfo): { room: Room; created: boolean } {
    for (const table of this.openTables()) {
      const room = this.rooms.get(table.code);
      if (!room || room.isMember(user.id)) continue;
      const result = room.apply({ type: 'ADD_PLAYER', player: user });
      if (result.ok) return { room, created: false };
    }

    const room = this.create(user);
    room.apply({ type: 'SET_VISIBILITY', playerId: user.id, visibility: 'public' });
    return { room, created: true };
  }

  /* ---------------------------------------------------------------- */
  /* Balayage                                                          */
  /* ---------------------------------------------------------------- */

  sweep(now = Date.now()): void {
    for (const room of this.rooms.values()) {
      room.checkStalled(now);
      room.checkOverdue(now);
      if (room.connectedCount() > 0) continue;
      // Une partie asynchrone est vide par nature : la fermer parce que
      // personne n'est en ligne serait exactement l'inverse du mode.
      const idleMs = room.state.pace === 'async' ? config.asyncRoomIdleMs : config.roomIdleMs;
      // Une partie finie s'oublie aussitôt, sauf si elle l'est sur une exclusion :
      // personne n'était devant, et chacun doit pouvoir apprendre comment.
      const finished = room.state.phase === 'game-over' && !room.state.players.some((p) => p.expelled);
      if (finished || now - room.updatedAt > idleMs) {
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
