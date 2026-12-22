import { createHmac } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { config } from './config';
import { backupBeforeUpgrade } from './db/backup';
import type { Db } from './db/db';
import { raiseConcern } from './health';
import { describeError, log } from './log';
import { buildId } from './version';

/**
 * Les deux pannes silencieuses d'une remise en route.
 *
 * Un volume mal nommé et un secret perdu ont le même effet — plus personne ne
 * retrouve son compte — et avaient le même visage : un serveur qui démarre sans
 * rien dire et répond « tout va bien ».
 */

const SECRET_KEY = 'jwt_fingerprint';

/**
 * En production, une base absente est un accident, pas un début.
 *
 * Un serveur qui ne démarre pas se répare. Un serveur qui démarre sur une base
 * neuve répond à chaque joueur que son compte n'existe pas, et son téléphone
 * efface alors la seule clé qui permettait d'y revenir : remettre le bon volume
 * une heure plus tard ne lui rend rien. On refuse donc, sauf si l'exploitant dit
 * que c'est une première installation.
 *
 * À appeler avant d'ouvrir la base : après, le fichier existe toujours.
 */
export function refuseMissingDatabase(path = config.dbPath): void {
  if (!config.isProduction || path === ':memory:') return;
  // Un fichier vide n'est pas une base : c'est ce que laisse un démarrage interrompu.
  if (existsSync(path) && statSync(path).size > 0) return;
  if (!config.newDatabase) {
    log('error', 'database.missing', {
      path,
      hint: 'arrêt volontaire : mauvais volume, ou base perdue (deploy/INCIDENT.md, point 2). Première installation seulement : NEW_DATABASE=1',
    });
    process.exit(1);
  }
  // Autorisé, mais dit : la variable a pu rester dans un .env depuis l'installation.
  log('warn', 'database.created', { path, hint: 'NEW_DATABASE=1 : normal à la première installation seulement' });
  raiseConcern('new-database');
}

/**
 * Une copie de la base avant que cette version ne la transforme.
 *
 * Sans copie, on ne démarre pas : une transformation ratée ne se défait pas, un
 * serveur arrêté se relance. L'ancienne version, elle, sait toujours lire la base.
 */
export function secureBeforeUpgrade(path = config.dbPath): void {
  if (!config.isProduction || path === ':memory:' || !existsSync(path)) return;
  const begunAt = Date.now();
  try {
    const file = backupBeforeUpgrade(path, buildId);
    if (file) log('info', 'upgrade.backup_done', { file, ms: Date.now() - begunAt });
  } catch (error) {
    log('error', 'upgrade.backup_failed', {
      hint: 'arrêt volontaire, la base est intacte : libérer de la place, ou remettre la version précédente (deploy/INCIDENT.md, point 4)',
      ...describeError(error),
    });
    process.exit(1);
  }
}

/**
 * Le secret est-il celui qui a signé les jetons des joueurs de cette base ?
 *
 * La base retient une empreinte, jamais le secret. Elle ne révèle rien de plus
 * qu'un jeton de joueur, qui est lui aussi une signature du même secret.
 */
export function warnIfSecretChanged(db: Db, secret = config.jwtSecret): void {
  const fingerprint = createHmac('sha256', secret).update('zapzap:empreinte').digest('hex').slice(0, 16);
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SECRET_KEY) as { value: string } | undefined;
  if (row?.value === fingerprint) return;
  if (row) {
    log('error', 'secret.changed', { hint: 'les jetons déjà distribués sont refusés : remettre l’ancien JWT_SECRET' });
    raiseConcern('secret-changed');
  }
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(SECRET_KEY, fingerprint);
}
