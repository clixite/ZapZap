import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { isBotId } from '@zapzap/shared';
import { magicLinkRoutes } from './auth/magicLink';
import { createApp } from './app';
import { config } from './config';
import { startDailyBackups } from './db/backup';
import { openDatabase } from './db/db';
import { UsersRepo } from './db/users.repo';
import { raiseConcern } from './health';
import { describeError, log } from './log';
import { createMailer } from './mail/mailer';
import { metrics, observeSockets } from './metrics';
import { PushService } from './push/push';
import type { Room } from './rooms/Room';
import { RoomManager } from './rooms/RoomManager';
import { registerHandlers } from './sockets/handlers';
import { refuseMissingDatabase, warnIfSecretChanged } from './startup';
import { buildId } from './version';

/** Une ligne de compteurs au journal toutes les cinq minutes : l'historique qu'on relit après coup. */
const REPORT_EVERY_MS = 5 * 60_000;
/** Doit rester sous le `stop_grace_period` de docker-compose.yml, qui tue sans prévenir. */
const SHUTDOWN_TIMEOUT_MS = 5_000;

refuseMissingDatabase();
const db = openDatabase();
warnIfSecretChanged(db);
const users = new UsersRepo(db);
// Accesseur paresseux : l'application naît avant le gestionnaire de tables.
let rooms: RoomManager | null = null;
const push = new PushService(db);
const app = createApp(db, () => rooms, push);
app.use('/api', magicLinkRoutes(db, users, createMailer(config)));
const http = createServer(app);

/**
 * Fin de partie : chaque humain repart avec sa ligne d'historique et ses
 * statistiques. Les robots ne comptent pas — personne ne consulte le palmarès
 * de Volt.
 */
function recordGameOver(room: Room): void {
  metrics.count('gamesFinished');
  const state = room.state;
  const playedAt = Date.now();
  const ranked = [...state.players].sort(
    (a, b) => (a.finishRank ?? 99) - (b.finishRank ?? 99) || a.totalScore - b.totalScore,
  );
  const standings = ranked.map((p) => ({ pseudo: p.pseudo, avatar: p.avatar, score: p.totalScore }));

  for (const player of state.players) {
    if (isBotId(player.id) || !users.get(player.id)) continue;
    const rank = player.finishRank ?? ranked.findIndex((p) => p.id === player.id) + 1;
    const zaps = room.zapStats[player.id] ?? { called: 0, won: 0 };
    users.recordGameResult(player.id, rank === 1, zaps.called, zaps.won, room.bestRounds[player.id] ?? 0);
    users.addHistoryEntry(player.id, {
      code: state.code,
      playedAt,
      playersCount: state.players.length,
      myScore: player.totalScore,
      myRank: rank,
      won: rank === 1,
      standings,
    });
  }
}
const io = new Server(http, {
  // Le client est servi par le même processus : aucune origine tierce à
  // autoriser. En développement, Vite fait proxy, donc même origine également.
  cors: { origin: false },
  // Un téléphone qui passe du wifi à la 4G doit pouvoir reprendre sa session
  // plutôt que d'en ouvrir une nouvelle et de perdre sa place à table.
  connectionStateRecovery: { maxDisconnectionDuration: 120_000 },
  /*
   * Les vues de partie se compressent très bien — ce sont des objets JSON
   * répétitifs — et Socket.IO ne compresse rien par défaut. Le seuil évite de
   * payer le coût du dégonflage sur les petits messages, où il ne rapporte rien.
   */
  perMessageDeflate: { threshold: 1024 },
});

/**
 * « C'est à toi » — le message qui fait vivre le mode asynchrone.
 *
 * Court et sans détail de jeu : une notification s'affiche sur un écran
 * verrouillé, parfois devant quelqu'un d'autre. Le code de la table suffit à
 * savoir laquelle rouvrir, la main du joueur ne regarde personne.
 */
function notifyAwaited(room: Room, playerId: string): void {
  const opponents = room.state.players.filter((p) => p.id !== playerId).length;
  void push
    .notify(playerId, {
      title: 'ZapZap — c’est à vous',
      body: `Table ${room.code}, ${opponents} adversaire${opponents > 1 ? 's' : ''} vous attend${opponents > 1 ? 'ent' : ''}.`,
      url: `/table/${room.code}`,
    })
    .catch(() => {
      // Le service de push est injoignable : rien à faire de plus ici, les
      // abonnements morts sont nettoyés dans `notify`.
    });
}

rooms = new RoomManager(io, db, {}, recordGameOver, notifyAwaited);
observeSockets(io);
registerHandlers({ io, rooms, users });
metrics.gauge('rooms', () => rooms?.size ?? 0);
metrics.gauge('connections', () => io.engine.clientsCount);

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
http.listen(config.port, () => {
  http.off('error', listenFailed);
  log('info', 'server.started', { port: config.port, url: config.publicUrl, version: buildId, rooms: rooms?.size ?? 0 });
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
  io.close();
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
