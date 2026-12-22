import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { config } from './config';
import type { Db } from './db/db';
import { raiseConcern } from './health';
import { log } from './log';

/**
 * Les deux pannes silencieuses d'une remise en route.
 *
 * Un volume mal nommé et un secret perdu ont le même effet — plus personne ne
 * retrouve son compte — et le même visage : un serveur qui démarre sans rien
 * dire et répond « tout va bien ». On ne refuse pas de démarrer, une première
 * installation passe aussi par là ; on le dit dans le journal et sur la sonde.
 */

const SECRET_KEY = 'jwt_fingerprint';

/** À appeler avant d'ouvrir la base : après, le fichier existe toujours. */
export function warnIfDatabaseIsNew(path = config.dbPath): void {
  if (!config.isProduction || path === ':memory:' || existsSync(path)) return;
  log('warn', 'database.created', { hint: 'normal à la première installation, sinon le volume n’est pas le bon' });
  raiseConcern('new-database');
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
