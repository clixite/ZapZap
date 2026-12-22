import { describeError, log } from '../log';
import type { Db } from './db';

/**
 * Le ménage des comptes qui n'ont jamais servi.
 *
 * Ouvrir le jeu crée un compte : quelqu'un qui passe, regarde et repart laisse
 * une ligne pour toujours. On retire celles-là, et **seulement** celles-là —
 * invité, sans e-mail, sans partie terminée ni historique, à aucune table, et
 * jamais revenu depuis des mois. Dès qu'un joueur a terminé une partie, son
 * compte reste : son nom est dans l'historique des autres.
 *
 * Une fois par jour, et par petites pages : la base est synchrone, et ce fil est
 * celui qui sert les tables. Une seule requête sur toute la table les figerait
 * toutes le temps de la parcourir.
 */

/** Comptes examinés d'une traite, avant de rendre la main aux tables. */
export const PURGE_PAGE = 100;
/** Au plus par passage : davantage que ce que le plafond de création laisse naître en un jour. */
export const PURGE_MAX_PER_RUN = 200_000;
const PAUSE_MS = 100;
/** Le démarrage a mieux à faire : relire les parties, reprendre les connexions. */
const FIRST_RUN_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export class GuestPurge {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private db: Db,
    /** Assis à une table ? La mémoire fait foi : la base a un temps de retard. */
    private isSeated: (userId: string) => boolean,
    /** Zéro ou moins : pas de ménage. */
    private retentionDays: number,
  ) {}

  start(): void {
    if (this.retentionDays > 0) this.plan(FIRST_RUN_MS, () => this.run(0, 0));
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private plan(delayMs: number, next: () => void): void {
    this.timer = setTimeout(() => {
      try {
        next();
      } catch (error) {
        // Base occupée, disque plein : le ménage attendra demain.
        log('error', 'guests.purge_failed', describeError(error));
        this.plan(DAY_MS, () => this.run(0, 0));
      }
    }, delayMs);
    this.timer.unref?.();
  }

  private run(after: number, removed: number): void {
    const page = this.page(after, Date.now());
    const total = removed + page.removed;
    if (page.next !== null && total < PURGE_MAX_PER_RUN) {
      this.plan(PAUSE_MS, () => this.run(page.next!, total));
      return;
    }
    if (total > 0) log('info', 'guests.purged', { removed: total });
    this.plan(DAY_MS, () => this.run(0, 0));
  }

  /**
   * Une page : lire et retirer dans la même foulée.
   *
   * Rien ne s'intercale entre les deux — un joueur qui se connecte passe avant,
   * et n'est plus candidat, ou après, et trouve son compte déjà parti.
   */
  page(after: number, now: number): { removed: number; next: number | null } {
    // Un réglage négatif ne doit jamais se lire « tout le monde est inactif ».
    if (!(this.retentionDays > 0)) return { removed: 0, next: null };
    const rows = this.db
      .prepare(
        `SELECT users.rowid AS position, users.id AS id,
                users.is_guest = 1
                  AND users.email IS NULL
                  AND users.seen_at < @cutoff
                  AND COALESCE(stats.games_played, 0) = 0
                  AND NOT EXISTS (SELECT 1 FROM game_history WHERE user_id = users.id) AS unused
         FROM users LEFT JOIN stats ON stats.user_id = users.id
         WHERE users.rowid > @after
         ORDER BY users.rowid
         LIMIT @limit`,
      )
      .all({ cutoff: now - this.retentionDays * DAY_MS, after, limit: PURGE_PAGE }) as {
      position: number;
      id: string;
      unused: number;
    }[];

    const unused = rows.filter((row) => row.unused === 1 && !this.isSeated(row.id));
    if (unused.length > 0) {
      const remove = this.db.prepare('DELETE FROM users WHERE id = ?');
      this.db.transaction(() => {
        for (const { id } of unused) remove.run(id);
      })();
    }
    return { removed: unused.length, next: rows.length === PURGE_PAGE ? rows[rows.length - 1]!.position : null };
  }
}
