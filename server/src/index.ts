import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { openAdminDoor, runAdminCommand } from './admin';
import { magicLinkRoutes } from './auth/magicLink';
import { createApp, requestFailed } from './app';
import { config } from './config';
import { startDailyBackups } from './db/backup';
import { openDatabase } from './db/db';
import { replayDeletions } from './db/deletions';
import { GuestPurge } from './db/guestPurge';
import { startHousekeeping } from './db/housekeeping';
import { UsersRepo } from './db/users.repo';
import { raiseConcern } from './health';
import { accessGate, claimDatabase, refuseForeignDatabase } from './instance';
import { describeError, log } from './log';
import { createMailer } from './mail/mailer';
import { metrics, observeSockets } from './metrics';
import { stillAwaited, waitingTables } from './push/awaited';
import { PushService } from './push/push';
import { startReportNotice } from './push/reportNotice';
import { warnExpulsion } from './rooms/expulsionNotice';
import { notifyGameOver } from './rooms/gameOverNotice';
import { Room } from './rooms/Room';
import { RoomManager } from './rooms/RoomManager';
import { recordGameOver } from './rooms/recordGameOver';
import { notifyTurn } from './rooms/turnNotice';
import type { GameServer } from './sockets/contract';
import { registerHandlers } from './sockets/handlers';
import { refuseMissingDatabase, secureBeforeUpgrade, warnIfSecretChanged } from './startup';
import { buildId } from './version';

/** Une ligne de compteurs au journal toutes les cinq minutes : l'historique qu'on relit après coup. */
const REPORT_EVERY_MS = 5 * 60_000;
/** Doit rester sous le `stop_grace_period` de docker-compose.yml, qui tue sans prévenir. */
const SHUTDOWN_TIMEOUT_MS = 5_000;

refuseMissingDatabase();
refuseForeignDatabase();
// Avant d'ouvrir : c'est l'ouverture qui transforme les tables.
secureBeforeUpgrade();
const db = openDatabase();
claimDatabase(db);
warnIfSecretChanged(db);
const users = new UsersRepo(db);
// Accesseur paresseux : l'application naît avant le gestionnaire de tables.
let rooms: RoomManager | null = null;
const push = new PushService(db, (userId) => waitingTables(rooms, userId));
const app = createApp(db, () => rooms, push);
app.use('/api', magicLinkRoutes(db, users, createMailer(config), (userId) => rooms?.gamesOf(userId) ?? []));
app.use(requestFailed);
const http = createServer(app);

/**
 * Combien de connexions peuvent attendre d'être prises en charge.
 *
 * Après un redémarrage, tout le monde revient dans la même seconde. Node n'en
 * laisse attendre que 511 : le système ignore les suivantes, sans refus, et le
 * téléphone ne réessaie qu'au bout d'une seconde, puis trois, puis sept. Le
 * système plafonne à son tour (`net.core.somaxconn`, 4 096 sur un Linux récent).
 */
const LISTEN_BACKLOG = 4_096;

const io: GameServer = new Server(http, {
  // Le client est servi par le même processus : aucune origine tierce à
  // autoriser. En développement, Vite fait proxy, donc même origine également.
  cors: { origin: false },
  /*
   * Ni compression, ni reprise de session : ce sont elles, et non les parties,
   * qui bornaient le nombre de joueurs. Mesuré à 5 000 connexions et 1 250
   * tables, sur quatre cœurs réservés :
   *
   *  - la compression gardait un contexte par connexion et faisait passer toutes
   *    les vues par une même file. 1 788 Mo, 89 % d'un cœur et 97 ms d'attente
   *    au 95e centile ; sans elle, 525 Mo, 39 % et 6 ms. Une vue pèse environ
   *    2 Ko depuis que les photos et le journal n'y sont plus ;
   *  - la reprise de session retenait chaque message pendant deux minutes, pour
   *    rien : à chaque connexion, le client redemande sa table et reçoit une vue
   *    complète, qui remplace aussitôt ce qu'on lui rejouerait.
   */
  perMessageDeflate: false,
  ...accessGate?.sockets,
});

function notifyAwaited(room: Room, playerId: string): void {
  notifyTurn(push, room, playerId, (id) => stillAwaited(rooms, id)).catch((error) =>
    log('error', 'push.failed', describeError(error)),
  );
}

/** Dans cet ordre : l'avis de fin mène à l'historique, la partie doit y être. */
function onGameOver(room: Room): void {
  metrics.count('gamesFinished');
  recordGameOver(users, room);
  notifyGameOver(push, room, (playerId) => stillAwaited(rooms, playerId));
}

rooms = new RoomManager(io, db, {}, onGameOver, notifyAwaited, (...args) => warnExpulsion(push, ...args));
// Les tables d'abord : celles d'une sauvegarde ont encore leur joueur, qui doit les quitter.
replayDeletions(db, (userId) => {
  users.erase(userId);
  rooms?.forgetPlayer(userId);
});
observeSockets(io);
registerHandlers({ io, rooms, users });
metrics.gauge('rooms', () => rooms?.size ?? 0);
// Zéro est la seule bonne valeur : au-delà, le chien de garde a dû relancer une table.
metrics.gauge('stalledTables', () => Room.stalledTables);
metrics.gauge('connections', () => io.engine.clientsCount);
metrics.gauge('openReports', () => users.moderation.openReports());
// Ouvrir l'application, c'est voir la liste de ses parties : plus rien à rappeler.
io.on('connection', (socket) => push.cancelReminder(socket.data.userId));

const guestPurge = new GuestPurge(db, (userId) => rooms?.findRoomOf(userId) !== undefined, config.guestRetentionDays);
guestPurge.start();
const stopHousekeeping = startHousekeeping(db);
const stopReportNotice = startReportNotice(push, users.moderation);
const { dbPath, publicUrl } = config;
const manager = rooms;
const closeAdminDoor =
  dbPath === ':memory:' ? null : openAdminDoor(dbPath, (args) => runAdminCommand(args, { users, rooms: manager, push, publicUrl }));

const backups =
  config.backupDaily && config.dbPath !== ':memory:' ? startDailyBackups(config.dbPath, config.backupMaxBytes) : null;
if (backups) raiseConcern('backup-late', backups.late);

setInterval(() => {
  const { moveMs, loopLagMs, ...counters } = metrics.snapshot();
  log('info', 'metrics', { ...counters, moveP95Ms: moveMs?.p95 ?? null, loopP99Ms: loopLagMs.p99 });
}, REPORT_EVERY_MS).unref();

// Sans port, il n'y a pas de service : le filet « le serveur continue » plus bas
// laisserait un processus muet que Docker croit en marche.
// Au démarrage seulement : une fois en service, une erreur réseau passagère ne
// doit pas arrêter toutes les parties.
const listenFailed = (error: Error): never => {
  log('error', 'server.listen_failed', describeError(error));
  process.exit(1);
};
http.once('error', listenFailed);
http.listen({ port: config.port, backlog: LISTEN_BACKLOG }, () => {
  http.off('error', listenFailed);
  // Celui qu'on a pris, et non celui qu'on a demandé : avec PORT=0, le système choisit.
  const { port } = http.address() as AddressInfo;
  log('info', 'server.started', { port, url: config.publicUrl, version: buildId, rooms: rooms?.size ?? 0 });
});

let stopping = false;

/** Écrire les parties d'abord, fermer les connexions ensuite. */
function shutdown(signal: string): void {
  // Un second signal pendant l'arrêt ne doit pas recommencer sur une base fermée.
  if (stopping) return;
  stopping = true;
  const startedAt = Date.now();
  const saved = rooms?.size ?? 0;
  backups?.stop();
  push.stop();
  guestPurge.stop();
  stopHousekeeping();
  stopReportNotice();
  closeAdminDoor?.();
  try {
    rooms?.stop();
    log('info', 'server.stopping', { signal, rooms: saved, saveMs: Date.now() - startedAt });
  } catch (error) {
    // Disque plein, par exemple : l'arrêt doit aboutir quand même, mais se savoir.
    log('error', 'server.save_failed', describeError(error));
  }

  const exit = (): never => {
    db.close();
    process.exit(0);
  };
  void io.close();
  http.close(exit);
  // Si une connexion traîne, on ne laisse pas le déploiement s'éterniser.
  setTimeout(exit, SHUTDOWN_TIMEOUT_MS).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

/*
 * Le filet de sécurité : une table qui tombe ne fait pas tomber les autres.
 *
 * Un seul processus sert toutes les parties. Par défaut, la moindre exception
 * échappée d'un rappel asynchrone — un minuteur de tour, une notification
 * poussée, une écriture disque — arrête Node, et *toutes* les tables en cours
 * perdent leur connexion d'un coup. Les chemins sensibles ont chacun leur
 * `try`/`catch` ; ceci rattrape ce qu'on n'a pas prévu, journalise, et laisse
 * le serveur debout. Un état incohérent sur une table vaut mieux qu'une soirée
 * interrompue pour tout le monde.
 */
process.on('uncaughtException', (error) => {
  metrics.count('exceptions');
  log('error', 'exception.uncaught', describeError(error));
});
process.on('unhandledRejection', (reason) => {
  metrics.count('exceptions');
  log('error', 'exception.unhandled_rejection', describeError(reason));
});

/*
 * Écrire au journal ne doit jamais être une panne de plus. Sortie standard
 * fermée, chaque ligne lève une erreur, que le filet journalise, ce qui en lève
 * une autre : le processus tournait sur lui-même sans plus servir personne.
 */
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
