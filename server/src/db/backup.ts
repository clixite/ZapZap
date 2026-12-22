import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import * as nodeModule from 'node:module';
import { basename, dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { describeError, log } from '../log';
import { metrics } from '../metrics';

/**
 * La sauvegarde quotidienne, faite par le serveur lui-même.
 *
 * Elle vit à côté de la base, sur le même volume : elle protège d'une fausse
 * manœuvre, d'une migration ratée ou d'un fichier corrompu — pas de la perte du
 * disque. La copie hors de la machine reste à faire, voir deploy/DEPLOY.md.
 */

const KEEP_DAILY = 7;
const KEEP_WEEKLY = 4;
/** L'heure creuse, en UTC. */
const BACKUP_HOUR = 3;
const CHECK_EVERY_MS = 10 * 60_000;
/** Pas dans la minute du démarrage : tout le monde se reconnecte à ce moment-là. */
const FIRST_CHECK_MS = 2 * 60_000;
const WORKER_TIMEOUT_MS = 15 * 60_000;
/** Ce qu'on laisse libre sur un disque partagé avec d'autres services. */
const MIN_FREE_BYTES = 512 * 1_048_576;
/** Au-delà, la sauvegarde du jour a été manquée. */
export const LATE_AFTER_MS = 26 * 3_600_000;

const NAME = /^zapzap-(\d{4}-\d{2}-\d{2})\.db$/;
const DRAFT = /^\.zapzap-.*\.en-cours/;
const DAY_MS = 86_400_000;
/** Chacune est une copie entière : assez pour deux mises à jour ratées de suite, pas plus. */
const KEEP_UPGRADES = 3;
const UPGRADE_NAME = /^avant-mise-a-jour-.*\.db$/;
const VERSION_KEY = 'version';

export interface BackupResult {
  file: string;
  bytes: number;
  users: number;
  rooms: number;
}

export function backupDirFor(dbPath: string): string {
  return join(dirname(dbPath), 'sauvegardes');
}

/**
 * Le travail, dans un fil à part.
 *
 * `VACUUM INTO` lit une photographie cohérente de la base pendant que le jeu
 * continue d'écrire — ce qu'une copie de fichier ne sait pas faire en mode WAL —
 * et produit un seul fichier, sans journal à côté. Mais l'appel est synchrone,
 * comme le contrôle d'intégrité : sur le fil principal, une base de quelques
 * centaines de mégaoctets figerait toutes les tables plusieurs secondes.
 *
 * Le code est une chaîne parce que le serveur est livré en un seul fichier :
 * un module séparé n'existerait pas dans l'image.
 */
const WORKER = `
const { workerData: { driver, from, to }, parentPort } = require('node:worker_threads');
const { openSync, fsyncSync, closeSync, statSync } = require('node:fs');
const Database = require(driver);
const count = (db, table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;

const source = new Database(from, { readonly: true, fileMustExist: true });
const expected = count(source, 'users');
source.prepare('VACUUM INTO ?').run(to);
source.close();

// La copie est relue depuis le disque : c'est elle qu'on restaurera un jour.
const copy = new Database(to, { readonly: true, fileMustExist: true });
const verdict = copy.pragma('integrity_check', { simple: true });
if (verdict !== 'ok') throw new Error('copie corrompue : ' + verdict);
const users = count(copy, 'users');
const rooms = count(copy, 'live_rooms');
if (expected > 0 && users === 0) throw new Error('copie vide alors que la base a des comptes');
copy.close();

// SQLite ne force pas l'écriture d'une copie VACUUM INTO : une coupure de
// courant juste après laisserait un fichier du bon nom et du mauvais contenu.
const fd = openSync(to, 'r');
fsyncSync(fd);
closeSync(fd);
parentPort.postMessage({ users, rooms, bytes: statSync(to).size });
`;

function copyInWorker(from: string, to: string): Promise<Omit<BackupResult, 'file'>> {
  const driver = nodeModule.createRequire(import.meta.url).resolve('better-sqlite3');
  return new Promise((resolve, reject) => {
    // Ni environnement ni options héritées : ce fil n'a pas à connaître les secrets.
    const worker = new Worker(WORKER, { eval: true, workerData: { driver, from, to }, env: {}, execArgv: [] });
    const timer = setTimeout(() => {
      reject(new Error('sauvegarde interrompue : trop longue'));
      void worker.terminate();
    }, WORKER_TIMEOUT_MS);
    timer.unref();
    // Un arrêt du serveur ne doit pas attendre la fin d'une copie.
    worker.unref();
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`le fil de sauvegarde s’est arrêté (code ${code})`));
    });
  });
}

/**
 * Copie la base en cours d'utilisation vers `file`.
 *
 * Le nom définitif n'apparaît qu'à la fin : un fichier qui porte le nom d'une
 * sauvegarde est une sauvegarde complète et vérifiée, sans exception.
 */
export async function backupDatabase(dbPath: string, file: string): Promise<BackupResult> {
  const dir = dirname(file);
  // Ces fichiers contiennent les adresses e-mail et la clé des notifications.
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const size = sizeOf(dbPath) + sizeOf(`${dbPath}-wal`);
  const { bavail, bsize } = statfsSync(dir);
  if (bavail * bsize < size + MIN_FREE_BYTES) throw new Error('disque presque plein : sauvegarde refusée');

  const draft = join(dir, `.${basename(file)}.en-cours`);
  rmSync(draft, { force: true });
  try {
    const result = await copyInWorker(dbPath, draft);
    chmodSync(draft, 0o600);
    renameSync(draft, file);
    return { file, ...result };
  } catch (error) {
    rmSync(draft, { force: true });
    throw error;
  }
}

function sizeOf(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

/** Le lundi de la semaine d'un jour : deux sauvegardes de même lundi sont de la même semaine. */
function weekOf(day: string): number {
  const time = Date.parse(`${day}T00:00:00Z`);
  return time - ((new Date(time).getUTCDay() + 6) % 7) * DAY_MS;
}

/**
 * Ce qu'on peut supprimer : sept jours, puis la dernière de chaque semaine
 * pendant quatre semaines, puis ce qui dépasse la place allouée.
 *
 * On compte des sauvegardes, pas des jours écoulés : après un mois d'arrêt, ce
 * qui reste est tout ce qu'on a, et une règle d'âge aurait tout effacé. La plus
 * récente n'est jamais supprimée, même si elle dépasse la place à elle seule.
 */
export function backupsToPrune(files: readonly { name: string; bytes: number }[], maxBytes = Infinity): string[] {
  const known = files.filter((f) => NAME.test(f.name)).sort((a, b) => (a.name < b.name ? 1 : -1));
  const keep = known.slice(0, KEEP_DAILY);
  const weeks = new Set<number>();
  for (const file of known.slice(KEEP_DAILY)) {
    const week = weekOf(NAME.exec(file.name)![1]);
    // Une semaine encore représentée par une quotidienne n'a pas besoin d'une seconde copie.
    const covered = keep.slice(0, KEEP_DAILY).some((f) => weekOf(NAME.exec(f.name)![1]) === week);
    if (covered || weeks.has(week) || weeks.size === KEEP_WEEKLY) continue;
    weeks.add(week);
    keep.push(file);
  }
  let total = keep.reduce((sum, f) => sum + f.bytes, 0);
  while (keep.length > 1 && total > maxBytes) total -= keep.pop()!.bytes;
  const kept = new Set(keep.map((f) => f.name));
  return known.map((f) => f.name).filter((name) => !kept.has(name));
}

/** Faut-il sauvegarder maintenant ? Une fois par jour, à l'heure creuse, ou tout de suite s'il n'y a rien. */
export function backupDue(names: readonly string[], now: Date): boolean {
  const days = names.map((name) => NAME.exec(name)?.[1]).filter((day) => day !== undefined);
  if (days.length === 0) return true;
  return !days.includes(dayOf(now)) && now.getUTCHours() >= BACKUP_HOUR;
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface DailyBackups {
  /** Vrai quand la dernière sauvegarde valable date de plus de vingt-six heures. */
  late: () => boolean;
  /** Un passage de vérification ; exposé pour les tests. */
  tick: (now?: Date) => Promise<BackupResult | null>;
  stop: () => void;
}

export function startDailyBackups(dbPath: string, maxBytes: number): DailyBackups {
  const dir = backupDirFor(dbPath);
  const startedAt = Date.now();
  let running = false;

  const list = (): { name: string; bytes: number; at: number }[] => {
    try {
      return readdirSync(dir)
        .filter((name) => NAME.test(name))
        .map((name) => ({ name, bytes: sizeOf(join(dir, name)), at: statSync(join(dir, name)).mtimeMs }));
    } catch {
      return []; // Le dossier n'existe pas encore.
    }
  };

  /** Les copies laissées à moitié par un arrêt en plein travail. */
  const clearDrafts = (): void => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) if (DRAFT.test(name)) rmSync(join(dir, name), { force: true });
  };

  const tick = async (now = new Date()): Promise<BackupResult | null> => {
    if (running || !backupDue(list().map((f) => f.name), now)) return null;
    running = true;
    const begunAt = Date.now();
    try {
      clearDrafts();
      const result = await backupDatabase(dbPath, join(dir, `zapzap-${dayOf(now)}.db`));
      // Après la copie, jamais avant : on ne jette une ancienne sauvegarde que
      // lorsqu'une nouvelle, vérifiée, a pris sa place.
      const pruned = backupsToPrune(list(), maxBytes);
      for (const name of pruned) rmSync(join(dir, name), { force: true });
      log('info', 'backup.done', {
        file: basename(result.file),
        bytes: result.bytes,
        users: result.users,
        rooms: result.rooms,
        ms: Date.now() - begunAt,
        pruned: pruned.length,
      });
      return result;
    } catch (error) {
      metrics.count('backupFailures');
      log('error', 'backup.failed', describeError(error));
      return null;
    } finally {
      running = false;
    }
  };

  const first = setTimeout(() => void tick(), FIRST_CHECK_MS);
  const timer = setInterval(() => void tick(), CHECK_EVERY_MS);
  first.unref();
  timer.unref();

  return {
    late: () => {
      const files = list();
      // Sans aucune sauvegarde, on compte depuis le démarrage : une installation
      // neuve n'est pas en retard.
      const reference = files.length === 0 ? startedAt : Math.max(...files.map((f) => f.at));
      return Date.now() - reference > LATE_AFTER_MS;
    },
    tick,
    stop: () => {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}

/**
 * La base telle que la version précédente l'a laissée, avant que celle-ci y touche.
 *
 * Un déploiement remplace le programme et transforme la base dans le même
 * mouvement. Remettre l'ancien programme ne défait que la moitié : il faut une
 * copie d'avant. Le serveur la fait lui-même, parce qu'il est le seul point de
 * passage commun à toutes les façons de déployer.
 *
 * À appeler avant `openDatabase`, qui transforme les tables. Le travail est
 * synchrone, à dessein : personne n'est encore connecté, et rien ne doit
 * commencer avant qu'il soit fini. Il lève si la copie n'aboutit pas ; la base,
 * elle, n'a pas été modifiée.
 *
 * Rend le nom du fichier, ou `null` si cette version a déjà tourné sur cette base.
 */
export function backupBeforeUpgrade(dbPath: string, version: string, now = new Date()): string | null {
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    const known = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'`).get()
      ? db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(VERSION_KEY)
      : undefined;
    if (known === version) return null;

    const dir = backupDirFor(dbPath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = `avant-mise-a-jour-${now.toISOString().slice(0, 19).replaceAll(':', '')}Z.db`;
    const draft = join(dir, `.zapzap-${name}.en-cours`);
    rmSync(draft, { force: true });
    try {
      db.prepare('VACUUM INTO ?').run(draft);
      const copy = new Database(draft, { readonly: true, fileMustExist: true });
      const verdict = copy.pragma('integrity_check', { simple: true });
      const count = (from: Database.Database) => from.prepare('SELECT COUNT(*) FROM users').pluck().get();
      const complete = count(copy) === count(db);
      copy.close();
      if (verdict !== 'ok') throw new Error(`copie corrompue : ${String(verdict)}`);
      if (!complete) throw new Error('copie incomplète');
      chmodSync(draft, 0o600);
      const fd = openSync(draft, 'r');
      fsyncSync(fd);
      closeSync(fd);
      renameSync(draft, join(dir, name));
    } catch (error) {
      rmSync(draft, { force: true });
      throw error;
    }

    // Noté tout de suite, avant la transformation : si elle échoue et que le
    // serveur redémarre en boucle, la copie d'origine ne doit pas être chassée
    // par des copies d'une base à moitié transformée.
    db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(VERSION_KEY, version);

    const older = readdirSync(dir)
      .filter((file) => UPGRADE_NAME.test(file))
      .sort()
      .slice(0, -KEEP_UPGRADES);
    for (const file of older) rmSync(join(dir, file), { force: true });
    return name;
  } finally {
    db.close();
  }
}
