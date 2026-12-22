import { HIDDEN_AVATAR, shownAvatar, type HiddenPlayer, type ReportReason } from '@zapzap/shared';
import type { Db } from './db';

/**
 * Ce qu'un joueur peut contre un autre, et ce que l'éditeur en garde.
 *
 *  - **masquer** ne regarde que lui : son compte retient qui il ne veut plus
 *    lire, et rien n'est dit à personne ;
 *  - **signaler** laisse une trace que l'éditeur lit sur le serveur (voir
 *    admin.ts) : ce qui était affiché, où, pourquoi, quand. Elle s'efface seule
 *    (voir housekeeping.ts).
 */

/**
 * Ce qu'on envoie à la place d'un nom masqué.
 *
 * Le serveur ne sait pas dans quelle langue on le lira. Le tiret est ce que voit
 * une application d'avant ; les autres écrivent leur mot en voyant `hidden`.
 */
export const HIDDEN_NAME = { pseudo: '—', avatar: HIDDEN_AVATAR, hidden: true } as const;

/** Joueurs masqués par compte. Personne n'en croise autant ; une boucle, si. */
export const HIDDEN_MAX = 200;

/** Ce qui était affiché au moment du signalement : c'est cela qu'on juge, pas ce qui l'a remplacé. */
export interface Report {
  reporterId: string;
  reportedId: string;
  pseudo: string;
  /** L'empreinte de sa photo, vide si la table ne la montrait pas. */
  photo: string;
  code: string;
  reason: ReportReason;
}

/** Un signalement relu par l'éditeur. Sans `reporterId`, son auteur a supprimé son compte. */
export interface FiledReport extends Omit<Report, 'reporterId'> {
  reporterId: string | null;
  at: number;
}

export class ModerationRepo {
  private readonly selectHidden;

  constructor(private db: Db) {
    // Relue à chaque connexion et à chaque retour à l'accueil.
    // Du plus ancien au plus récent : l'ordre numérote ceux qui se retrouvent à la même table.
    this.selectHidden = db
      .prepare('SELECT hidden_id FROM hidden_players WHERE user_id = ? ORDER BY hidden_at, hidden_id')
      .pluck();
  }

  /* ---------------------------------------------------------------- */
  /* Masquer                                                           */
  /* ---------------------------------------------------------------- */

  hiddenBy(userId: string): Set<string> {
    return new Set(this.selectHidden.all(userId) as string[]);
  }

  /** Au plafond, le plus ancien sort : le geste de maintenant est celui dont on a besoin. */
  hide(userId: string, hiddenId: string, now = Date.now()): void {
    this.db.transaction(() => {
      this.db
        .prepare('INSERT OR IGNORE INTO hidden_players (user_id, hidden_id, hidden_at) VALUES (?, ?, ?)')
        .run(userId, hiddenId, now);
      this.db
        .prepare(
          `DELETE FROM hidden_players WHERE user_id = @userId AND hidden_id IN (
             SELECT hidden_id FROM hidden_players WHERE user_id = @userId
             ORDER BY hidden_at DESC, hidden_id LIMIT -1 OFFSET ${HIDDEN_MAX})`,
        )
        .run({ userId });
    })();
  }

  unhide(userId: string, hiddenId: string): void {
    this.db.prepare('DELETE FROM hidden_players WHERE user_id = ? AND hidden_id = ?').run(userId, hiddenId);
  }

  /** De quoi reconnaître ceux qu'on a masqués, le dernier d'abord. Sans leur photo. */
  hiddenPlayers(userId: string): HiddenPlayer[] {
    const players = this.db
      .prepare(
        `SELECT users.id, users.pseudo, users.avatar FROM hidden_players
         JOIN users ON users.id = hidden_id WHERE user_id = ? ORDER BY hidden_at DESC`,
      )
      .all(userId) as HiddenPlayer[];
    return players.map((player) => ({ ...player, avatar: shownAvatar(player.avatar) }));
  }

  /* ---------------------------------------------------------------- */
  /* Signaler                                                          */
  /* ---------------------------------------------------------------- */

  /** Faux pour un doublon : la même personne, à la même table, au sujet de la même chose. */
  report({ reporterId, reportedId, pseudo, photo, code, reason }: Report, now = Date.now()): boolean {
    return (
      this.db
        .prepare(
          `INSERT OR IGNORE INTO reports (reporter_id, reported_id, pseudo, photo, code, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(reporterId, reportedId, pseudo, photo, code, reason, now).changes === 1
    );
  }

  /** Signalements que l'éditeur n'a pas encore traités. */
  openReports(): number {
    return this.db.prepare('SELECT COUNT(*) FROM reports WHERE handled_at IS NULL').pluck().get() as number;
  }

  /** Les signalements à traiter, du plus ancien au plus récent. */
  listOpen(): FiledReport[] {
    return this.db
      .prepare(
        `SELECT reporter_id AS reporterId, reported_id AS reportedId, pseudo, photo, code, reason, created_at AS at
         FROM reports WHERE handled_at IS NULL ORDER BY created_at, rowid`,
      )
      .all() as FiledReport[];
  }

  /** Marque ses signalements comme traités : tous, ou ceux d'un seul motif. Rend leur nombre. */
  close(reportedId: string, reason: ReportReason | null = null, now = Date.now()): number {
    return this.db
      .prepare(
        `UPDATE reports SET handled_at = @now
         WHERE reported_id = @reportedId AND handled_at IS NULL AND (@reason IS NULL OR reason = @reason)`,
      )
      .run({ now, reportedId, reason }).changes;
  }
}
