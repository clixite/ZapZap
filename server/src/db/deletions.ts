import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describeError, log } from '../log';
import type { Db } from './db';

/**
 * Les suppressions à refaire après une restauration.
 *
 * Une sauvegarde remise en service ramène ceux qui sont partis depuis. La liste
 * vit donc hors de la base, juste à côté : restaurer échange la base et laisse
 * le reste du dossier en place.
 *
 * Elle parle de gens qui ont demandé qu'on les oublie, et dit donc le moins
 * possible : un jour et une empreinte. L'identifiant était tiré au hasard ; sans
 * une copie où il figure encore, l'empreinte ne mène à personne.
 */
const FILE = 'comptes-supprimes.txt';

/** Plus longtemps que les copies qu'on pourrait remettre ; au-delà, la ligne ne sert plus à rien. */
export const KEEP_DAYS = 365;
const DAY_MS = 86_400_000;
const LINE = /^(\d{4}-\d{2}-\d{2}) ([0-9a-f]{32})$/;

/** Une base en mémoire ne se restaure pas : elle n'a pas de liste. */
const listOf = (db: Db): string | null => (db.memory ? null : join(dirname(db.name), FILE));

const fingerprint = (userId: string): string => createHash('sha256').update(userId).digest('hex').slice(0, 32);

/** Les lignes entières. Une panne en pleine écriture en laisse une coupée, qu'on ignore. */
function read(file: string): { day: string; print: string }[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return text.split('\n').flatMap((line) => {
    const [, day, print] = LINE.exec(line) ?? [];
    return day && print ? [{ day, print }] : [];
  });
}

// Le retour à la ligne vient devant : il clôt celle qu'une panne aurait coupée.
const written = ({ day, print }: { day: string; print: string }): string => `\n${day} ${print}`;

/**
 * À appeler une fois le compte effacé. Ne lève jamais : le joueur est parti, et
 * ne pas pouvoir le noter n'est pas une raison de lui dire le contraire.
 */
export function listDeletion(db: Db, userId: string, now = Date.now()): void {
  const file = listOf(db);
  if (!file) return;
  try {
    const day = new Date(now).toISOString().slice(0, 10);
    appendFileSync(file, written({ day, print: fingerprint(userId) }), { mode: 0o600, flush: true });
  } catch (error) {
    log('error', 'deletions.not_listed', describeError(error));
  }
}

/** Au démarrage : `again` pour chaque compte que la base connaît encore, ou de nouveau. */
export function replayDeletions(db: Db, again: (userId: string) => void): void {
  const file = listOf(db);
  if (!file) return;
  try {
    const gone = new Set(read(file).map(({ print }) => print));
    if (gone.size === 0) return;
    const ids = db.prepare('SELECT id FROM users').pluck().all() as string[];
    const back = ids.filter((id) => gone.has(fingerprint(id)));
    for (const id of back) again(id);
    if (back.length > 0) log('info', 'deletions.replayed', { count: back.length });
  } catch (error) {
    // Refuser de démarrer priverait tout le monde du jeu, sans effacer personne.
    log('error', 'deletions.replay_failed', describeError(error));
  }
}

/** Retire les lignes échues, et le fichier avec la dernière. */
export function forgetOldDeletions(db: Db, now: number): void {
  const file = listOf(db);
  if (!file) return;
  const lines = read(file);
  const kept = lines.filter(({ day }) => now - Date.parse(day) < KEEP_DAYS * DAY_MS);
  if (kept.length === lines.length) return;
  if (kept.length === 0) return rmSync(file, { force: true });
  // Un brouillon, puis son nom : une panne en chemin laisse l'ancienne liste entière.
  const draft = `${file}.en-cours`;
  writeFileSync(draft, kept.map(written).join(''), { mode: 0o600, flush: true });
  renameSync(draft, file);
}
