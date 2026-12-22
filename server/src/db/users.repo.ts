import { BOT_AVATARS, shownAvatar, type GameHistoryEntry, type LeaderboardRow, type PublicUser, type UserStats } from '@zapzap/shared';
import { newUserId, type TokenPayload } from '../auth/tokens';
import { describeError, log } from '../log';
import type { Db } from './db';
import { listDeletion } from './deletions';
import { dossierOf, type Dossier } from './dossier';
import { eraseFromGame, eraseFromStandings, lineOf, linesOf, type Seat } from './erase';
import { HIDDEN_NAME, ModerationRepo } from './moderation.repo';
import { jpegFromDataUrl, photoAddress, photoHash } from './photos';

export interface UserRow {
  id: string;
  pseudo: string;
  avatar: string;
  /** L'adresse de la photo — ou, pour un compte pas encore relu, l'ancienne data URL. */
  photo: string | null;
  email: string | null;
  is_guest: number;
  /** Les jetons délivrés jusqu'à cette seconde n'ouvrent plus le compte. Zéro : aucun n'a été retiré. */
  tokens_since: number;
  /** Le numéro du seul qui échappe à cette date. */
  kept_token: string | null;
}

/** Une ligne d'une partie finie. Un robot a les siens, et qui a supprimé son compte garde sa silhouette. */
function avatarOf({ avatar, deleted }: GameHistoryEntry['standings'][number]): string {
  return deleted || (BOT_AVATARS as readonly string[]).includes(avatar) ? avatar : shownAvatar(avatar);
}

type Sitter = Seat & { userId: string };

/** Un classement final, sous les noms d'aujourd'hui, sauf ceux que ce joueur a masqués. */
function named(
  standings: GameHistoryEntry['standings'],
  seats: readonly Sitter[],
  hidden: ReadonlySet<string>,
): GameHistoryEntry['standings'] {
  const lines = linesOf(standings, seats);
  return standings.map((entry, i) => {
    const seat = seats[lines.indexOf(i)];
    if (seat && hidden.has(seat.userId)) return { ...HIDDEN_NAME, score: entry.score };
    return { ...entry, avatar: avatarOf(entry), ...(seat && { pseudo: seat.pseudo }) };
  });
}

export class UsersRepo {
  /** Qui a masqué ou signalé qui. */
  readonly moderation: ModerationRepo;

  /** Les deux requêtes de chaque connexion. Compilées une fois : cinq mille joueurs arrivent parfois ensemble. */
  private readonly selectById;
  private readonly updateSeen;

  constructor(private db: Db) {
    this.moderation = new ModerationRepo(db);
    this.selectById = db.prepare('SELECT * FROM users WHERE id = ?');
    this.updateSeen = db.prepare('UPDATE users SET seen_at = ? WHERE id = ?');
  }

  private toPublic(row: UserRow): PublicUser {
    return {
      id: row.id,
      pseudo: row.pseudo,
      avatar: shownAvatar(row.avatar),
      photo: this.addressOf(row.id, row.photo),
      email: row.email,
      isGuest: row.is_guest === 1,
    };
  }

  get(id: string): PublicUser | null {
    const row = this.selectById.get(id) as UserRow | undefined;
    return row ? this.toPublic(row) : null;
  }

  /**
   * Le compte que ce jeton ouvre ; `signed-out` si le joueur a déconnecté cet
   * appareil depuis un autre.
   *
   * À chaque appel et à chaque connexion : la même lecture que `get`, pas une de plus.
   */
  openedBy(token: TokenPayload | null): PublicUser | 'signed-out' | null {
    const row = token && (this.selectById.get(token.sub) as UserRow | undefined);
    if (!row) return null;
    const stands = !row.tokens_since || (token.iat ?? 0) > row.tokens_since || (token.jti ?? '') === row.kept_token;
    return stands ? this.toPublic(row) : 'signed-out';
  }

  tokensSince(id: string): number {
    return (this.selectById.get(id) as UserRow | undefined)?.tokens_since ?? 0;
  }

  /** Aucun jeton délivré jusqu'ici n'ouvre plus le compte, sauf celui-là. */
  keepOnly(id: string, keptToken: string): void {
    this.db
      .prepare('UPDATE users SET tokens_since = max(tokens_since + 1, ?), kept_token = ? WHERE id = ?')
      .run(Math.floor(Date.now() / 1000), keptToken, id);
  }

  /** Les liens de connexion qu'il a demandés, ou qui mènent à son adresse. */
  dropLinks(id: string): void {
    this.db
      .prepare('DELETE FROM magic_links WHERE user_id = @id OR email = (SELECT email FROM users WHERE id = @id)')
      .run({ id });
  }

  create(id: string, pseudo: string, avatar: string): PublicUser {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO users (id, pseudo, avatar, photo, email, is_guest, created_at, seen_at)
         VALUES (?, ?, ?, NULL, NULL, 1, ?, ?)`,
      )
      .run(id, pseudo, avatar, now, now);
    this.db.prepare('INSERT OR IGNORE INTO stats (user_id) VALUES (?)').run(id);
    return { id, pseudo, avatar, photo: null, email: null, isGuest: true };
  }

  updateProfile(id: string, pseudo: string, avatar: string): void {
    this.db
      .prepare('UPDATE users SET pseudo = ?, avatar = ?, seen_at = ? WHERE id = ?')
      .run(pseudo, avatar, Date.now(), id);
  }

  touch(id: string): void {
    this.updateSeen.run(Date.now(), id);
  }

  /* ---------------------------------------------------------------- */
  /* Comptes e-mail (liens magiques)                                   */
  /* ---------------------------------------------------------------- */

  getByEmail(email: string): PublicUser | null {
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
    return row ? this.toPublic(row) : null;
  }

  /** Ceux qui portent exactement ce pseudo, le dernier venu d'abord. Parcourt tous les comptes : pour l'éditeur. */
  named(pseudo: string): { id: string; seenAt: number }[] {
    return this.db
      .prepare('SELECT id, seen_at AS seenAt FROM users WHERE pseudo = ? ORDER BY seen_at DESC, rowid DESC')
      .all(pseudo) as { id: string; seenAt: number }[];
  }

  /**
   * Promotion d'un invité : le compte gagne un e-mail, garde tout le reste.
   *
   * C'est le contrat du lien magique — l'identité, le pseudo, l'historique et
   * les statistiques restent, seul le moyen de les retrouver change.
   */
  attachEmail(id: string, email: string): void {
    this.db.prepare('UPDATE users SET email = ?, is_guest = 0, seen_at = ? WHERE id = ?').run(email, Date.now(), id);
  }

  createWithEmail(id: string, pseudo: string, avatar: string, email: string): PublicUser {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO users (id, pseudo, avatar, photo, email, is_guest, created_at, seen_at)
         VALUES (?, ?, ?, NULL, ?, 0, ?, ?)`,
      )
      .run(id, pseudo, avatar, email, now, now);
    this.db.prepare('INSERT OR IGNORE INTO stats (user_id) VALUES (?)').run(id);
    return { id, pseudo, avatar, photo: null, email, isGuest: false };
  }

  /* ---------------------------------------------------------------- */
  /* Photo de profil                                                   */
  /* ---------------------------------------------------------------- */

  updatePhoto(id: string, jpeg: Buffer | null): void {
    this.storePhoto(id, jpeg);
    this.touch(id);
  }

  /**
   * Retire la photo d'un joueur, et la même image chez tous ceux qui la portent :
   * son adresse est la leur, et elle répondrait encore. Rend les comptes touchés.
   */
  removePhotoOf(id: string): string[] {
    const accounts = this.db
      .prepare('SELECT user_id FROM photos WHERE hash = (SELECT hash FROM photos WHERE user_id = ?)')
      .pluck()
      .all(id) as string[];
    this.db.transaction(() => accounts.forEach((account) => this.storePhoto(account, null)))();
    return accounts;
  }

  /** Les octets servis à cette adresse, tant qu'au moins un compte la porte. */
  getPhoto(hash: string): Buffer | null {
    return (this.db.prepare('SELECT jpeg FROM photos WHERE hash = ? LIMIT 1').pluck().get(hash) as Buffer) ?? null;
  }

  private storePhoto(id: string, jpeg: Buffer | null): string | null {
    const hash = jpeg && photoHash(jpeg);
    const address = hash && photoAddress(hash);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM photos WHERE user_id = ?').run(id);
      if (jpeg) {
        this.db.prepare('INSERT INTO photos (user_id, hash, jpeg) VALUES (?, ?, ?)').run(id, hash, jpeg);
      }
      this.db.prepare('UPDATE users SET photo = ? WHERE id = ?').run(address, id);
    })();
    return address;
  }

  /**
   * L'adresse d'une photo, y compris pour un compte écrit par une version
   * antérieure — où la colonne contenait l'image elle-même, en data URL.
   *
   * Le compte est rangé à sa première lecture plutôt que tous d'un coup au
   * démarrage : rien à migrer avant de pouvoir servir, et rien à refaire si
   * l'ancienne version a tourné entre-temps. Une « photo » qui n'est pas un
   * JPEG ne peut pas venir de notre client ; elle est retirée.
   */
  private addressOf(id: string, stored: string | null): string | null {
    if (!stored?.startsWith('data:')) return stored;
    try {
      return this.storePhoto(id, jpegFromDataUrl(stored));
    } catch (error) {
      // Une lecture n'échoue pas parce que le disque refuse une écriture : le
      // compte s'affiche sans photo, et sera rangé à une prochaine lecture.
      log('error', 'photo.store_failed', describeError(error));
      return null;
    }
  }

  /** Tout ce qu'on garde de lui. Parcourt les parties en cours : à la demande, jamais en boucle. */
  dossier(id: string): Dossier | null {
    // Relire le compte range d'abord une photo d'avant : voir `addressOf`.
    return this.get(id) && dossierOf(this.db, id, this.getStats(id));
  }

  /** Supprime le compte, et retient de le refaire si une sauvegarde le ramène : voir deletions.ts. */
  deleteAccount(id: string): void {
    this.erase(id);
    listDeletion(this.db, id);
  }

  /**
   * L'effacement complet, tout ou rien.
   *
   * Photo, statistiques, historique et abonnements suivent le compte par
   * ON DELETE CASCADE. Le reste n'y est pas rattaché et se retire à la main : son
   * adresse dans les liens de connexion, son nom dans l'historique des autres et
   * dans les parties enregistrées. Celles qui sont ouvertes en ce moment sont
   * l'affaire de `RoomManager.forgetPlayer`.
   */
  erase(id: string): void {
    this.db.transaction(() => {
      this.dropLinks(id);
      this.rewriteHistory(id, eraseFromStandings);
      this.eraseFromSavedGames(id);
      this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    })();
  }

  /** Un autre pseudo, y compris dans les parties passées de ses adversaires. */
  rename(id: string, pseudo: string): void {
    this.db.transaction(() => {
      this.rewriteHistory(id, (standings, seat) => {
        const theirs = lineOf(standings, seat);
        return standings.map((entry, i) => (i === theirs ? { ...entry, pseudo } : entry));
      });
      this.db.prepare('UPDATE users SET pseudo = ? WHERE id = ?').run(pseudo, id);
    })();
  }

  /** Chaque adversaire garde ses parties ; toutes leurs lignes portent le même classement. */
  private rewriteHistory(
    id: string,
    rewrite: (standings: GameHistoryEntry['standings'], seat: Seat) => GameHistoryEntry['standings'],
  ): void {
    const games = this.db
      .prepare(
        `SELECT game_id, my_line AS line, my_rank AS rank, my_score AS score, standings, users.pseudo AS pseudo
         FROM game_history JOIN users ON users.id = user_id
         WHERE user_id = ?`,
      )
      .all(id) as (Seat & { game_id: string; standings: string })[];
    const update = this.db.prepare('UPDATE game_history SET standings = ? WHERE game_id = ?');
    for (const game of games) {
      const standings = JSON.parse(game.standings) as GameHistoryEntry['standings'];
      update.run(JSON.stringify(rewrite(standings, game)), game.game_id);
    }
  }

  /**
   * Les parties en cours, et celles qu'on a mises de côté faute de les relire.
   *
   * Ces dernières pourront revenir : elles restent, sans lui. Celle dont le
   * texte est abîmé au point qu'on ne puisse pas l'en retirer s'efface.
   */
  private eraseFromSavedGames(id: string): void {
    for (const table of ['live_rooms', 'live_rooms_aside']) {
      const rows = this.db
        .prepare(`SELECT rowid AS row, state FROM ${table} WHERE instr(state, ?) > 0`)
        .all(id) as { row: number; state: string }[];
      for (const { row, state } of rows) {
        const erased = eraseFromGame(state, id, newUserId());
        if (erased === null) this.db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(row);
        else this.db.prepare(`UPDATE ${table} SET state = ? WHERE rowid = ?`).run(erased, row);
      }
    }
    // La raison nomme le champ illisible, et ce peut être sa main.
    this.db.prepare(`UPDATE live_rooms_aside SET reason = replace(reason, ?, '…')`).run(id);
  }

  /* ---------------------------------------------------------------- */
  /* Statistiques et historique                                        */
  /* ---------------------------------------------------------------- */

  getStats(id: string): UserStats {
    const row = this.db.prepare('SELECT * FROM stats WHERE user_id = ?').get(id) as
      | { games_played: number; games_won: number; zaps_called: number; zaps_won: number; best_round: number }
      | undefined;
    return {
      gamesPlayed: row?.games_played ?? 0,
      gamesWon: row?.games_won ?? 0,
      zapsCalled: row?.zaps_called ?? 0,
      zapsWon: row?.zaps_won ?? 0,
      bestRound: row?.best_round ?? 0,
    };
  }

  recordGameResult(id: string, won: boolean, zapsCalled: number, zapsWon: number, bestRound: number): void {
    this.db
      .prepare(
        `INSERT INTO stats (user_id, games_played, games_won, zaps_called, zaps_won, best_round)
         VALUES (?, 1, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           games_played = games_played + 1,
           games_won    = games_won + excluded.games_won,
           zaps_called  = zaps_called + excluded.zaps_called,
           zaps_won     = zaps_won + excluded.zaps_won,
           best_round   = MAX(best_round, excluded.best_round)`,
      )
      .run(id, won ? 1 : 0, zapsCalled, zapsWon, bestRound);
  }

  /**
   * Une partie de plus au palmarès du joueur.
   *
   * `gameId` désigne la partie, pas la table : le code resservira. Enregistrer
   * deux fois la même partie n'en fait pas deux. `line` est la sienne dans
   * `entry.standings` : elle sert à l'en retirer le jour où il s'en va.
   * `strangers` : jouée à une table ouverte à tous, ce que lit le classement.
   */
  addHistoryEntry(
    userId: string,
    entry: GameHistoryEntry,
    gameId = `${entry.code}-${entry.playedAt}`,
    line: number | null = null,
    strangers = false,
  ): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO game_history
           (game_id, my_line, strangers, code, user_id, played_at, players_count, my_score, my_rank, won, standings)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        gameId,
        line,
        strangers ? 1 : 0,
        entry.code,
        userId,
        entry.playedAt,
        entry.playersCount,
        entry.myScore,
        entry.myRank,
        entry.won ? 1 : 0,
        JSON.stringify(entry.standings),
      );
  }

  /**
   * Le classement des gens avec qui l'on joue.
   *
   * Aucune table de plus : `game_history` porte déjà une ligne par humain et
   * par partie, donc deux lignes de même partie sont deux joueurs de la même
   * table. Une auto-jointure suffit à répondre à « qui ai-je affronté, et
   * comment nous en sommes-nous sortis ». Par identifiant de partie et non par
   * code : un code resservi amènerait des inconnus.
   *
   * Le tri met les victoires d'abord, puis le nombre de parties — quelqu'un qui
   * gagne une fois sur une partie ne passe pas devant un habitué — et enfin le
   * score moyen, le plus bas gagnant : c'est un jeu où l'on cherche à ne pas
   * marquer.
   *
   * La photo ne se montre qu'à ceux avec qui l'on a joué sur invitation au moins
   * une fois. Une partie d'avant ne dit pas ce qu'était sa table, mais ses
   * joueurs s'y sont déjà vus : elle compte comme une partie entre connaissances.
   */
  getLeaderboard(userId: string, limit = 20): LeaderboardRow[] {
    const hidden = this.moderation.hiddenBy(userId);
    const rows = this.db
      .prepare(
        `SELECT other.user_id AS user_id,
                users.pseudo  AS pseudo,
                users.avatar  AS avatar,
                users.photo   AS photo,
                COUNT(*)      AS games,
                SUM(other.won) AS wins,
                AVG(other.my_score) AS average,
                MIN(COALESCE(mine.strangers, 0)) AS strangers
         FROM game_history mine
         JOIN game_history other ON other.game_id = mine.game_id
         JOIN users ON users.id = other.user_id
         WHERE mine.user_id = ?
         GROUP BY other.user_id
         ORDER BY wins DESC, games DESC, average ASC
         LIMIT ?`,
      )
      .all(userId, limit) as {
      user_id: string;
      pseudo: string;
      avatar: string;
      photo: string | null;
      games: number;
      wins: number;
      average: number;
      strangers: number;
    }[];

    return rows.map((row) => ({
      userId: row.user_id,
      pseudo: row.pseudo,
      avatar: shownAvatar(row.avatar),
      photo: row.strangers === 0 || row.user_id === userId ? this.addressOf(row.user_id, row.photo) : null,
      games: row.games,
      wins: row.wins,
      averageScore: Math.round(row.average),
      isMe: row.user_id === userId,
      ...(hidden.has(row.user_id) && { ...HIDDEN_NAME, photo: null }),
    }));
  }

  /**
   * Ses dernières parties, chacun sous le nom qu'il porte aujourd'hui.
   *
   * Le nom se lit au compte au moment d'afficher : le réécrire dans toutes ses
   * parties à chaque changement figerait les tables pour un joueur assidu.
   */
  getHistory(userId: string, limit = 20): GameHistoryEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM game_history WHERE user_id = ? ORDER BY played_at DESC LIMIT ?')
      .all(userId, limit) as {
      game_id: string;
      code: string;
      played_at: number;
      players_count: number;
      my_score: number;
      my_rank: number;
      won: number;
      standings: string;
    }[];
    const seatsAt = this.db.prepare(
      `SELECT user_id AS userId, my_line AS line, my_rank AS rank, my_score AS score, users.pseudo AS pseudo
       FROM game_history JOIN users ON users.id = user_id
       WHERE game_id = ? ORDER BY my_rank, user_id`,
    );
    const hidden = this.moderation.hiddenBy(userId);
    return rows.map((row) => ({
      code: row.code,
      playedAt: row.played_at,
      playersCount: row.players_count,
      myScore: row.my_score,
      myRank: row.my_rank,
      won: row.won === 1,
      standings: named(JSON.parse(row.standings) as GameHistoryEntry['standings'], seatsAt.all(row.game_id) as Sitter[], hidden),
    }));
  }
}
