import { describeError, log } from '../log';
import type { Db } from './db';
import { forgetOldDeletions } from './deletions';

/**
 * Le ménage de ce qui ne sert plus à personne.
 *
 * Ces tables ne feraient que grossir, et toutes parlent de quelqu'un :
 *
 *  - les liens de connexion, qui portent une adresse e-mail. Passé leur quart
 *    d'heure ils n'ouvrent plus rien, qu'ils aient servi ou non ;
 *  - les billets de reprise d'un compte, retirés ou non, passé quatre cents jours
 *    sans visite ;
 *  - les codes à recopier : dix minutes, puis un mois pour que l'appareil qui
 *    les a affichés apprenne s'ils ont servi ;
 *  - les parties mises de côté faute de savoir les relire, avec les pseudos de
 *    toute la tablée. On les garde le temps de comprendre pourquoi, pas plus ;
 *  - les signalements, traités ou non. Trois mois : assez pour qu'un joueur qui
 *    recommence se voie, et pour répondre à qui conteste ; au-delà, c'est un
 *    casier ;
 *  - qui était écarté des tables ouvertes à tous, dès que c'est fini ;
 *  - la liste des comptes supprimés, un fichier à côté de la base : voir deletions.ts.
 *
 * Par petites pages, comme le ménage des comptes invités : la base est
 * synchrone, et ce fil est celui qui sert les tables.
 */

/** Lignes retirées d'une traite, par table, avant de rendre la main. */
export const PAGE = 200;
export const ASIDE_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** Le temps que l'appareil d'origine rouvre le jeu et apprenne que son code a servi. */
export const CODE_NOTICE_MS = 30 * 24 * 60 * 60_000;
export const REPORT_RETENTION_MS = 90 * 24 * 60 * 60_000;
/** Le démarrage a mieux à faire. */
const FIRST_RUN_MS = 60_000;
const EVERY_MS = 60 * 60_000;
const PAUSE_MS = 100;

/** Une page de chaque table ; vrai s'il en reste sans doute. */
export function sweepStale(db: Db, now: number): boolean {
  const remove = (table: string, column: string, before: number) =>
    db
      .prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} < ? LIMIT ${PAGE})`)
      .run(before).changes;

  const links = remove('magic_links', 'expires_at', now);
  const handoffs = remove('handoffs', 'expires_at', now);
  const signedOut = remove('signed_out_tickets', 'expires_at', now);
  const codes = remove('account_codes', 'expires_at', now - CODE_NOTICE_MS);
  const aside = remove('live_rooms_aside', 'aside_at', now - ASIDE_RETENTION_MS);
  const reports = remove('reports', 'created_at', now - REPORT_RETENTION_MS);
  const pauses = remove('open_table_pauses', 'until', now);
  forgetOldDeletions(db, now);
  return [links, handoffs, signedOut, codes, aside, reports, pauses].includes(PAGE);
}

/** Lance le ménage, toutes les heures. Rend de quoi l'arrêter avant de fermer la base. */
export function startHousekeeping(db: Db): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const plan = (delayMs: number): void => {
    timer = setTimeout(() => {
      let more = false;
      try {
        more = sweepStale(db, Date.now());
      } catch (error) {
        // Base occupée, disque plein : ce sera pour la prochaine heure.
        log('error', 'housekeeping.failed', describeError(error));
      }
      plan(more ? PAUSE_MS : EVERY_MS);
    }, delayMs);
    // Le ménage ne doit pas empêcher le processus de s'arrêter.
    timer.unref?.();
  };
  plan(FIRST_RUN_MS);
  return () => clearTimeout(timer);
}
