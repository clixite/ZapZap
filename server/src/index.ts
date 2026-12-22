import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { isBotId } from '@zapzap/shared';
import { magicLinkRoutes } from './auth/magicLink';
import { createApp } from './app';
import { config } from './config';
import { openDatabase } from './db/db';
import { GuestPurge } from './db/guestPurge';
import { UsersRepo } from './db/users.repo';
import { createMailer } from './mail/mailer';
import { stillAwaited } from './push/awaited';
import { turnMessage } from './push/messages';
import { PushService } from './push/push';
import type { Room } from './rooms/Room';
import { RoomManager } from './rooms/RoomManager';
import { registerHandlers } from './sockets/handlers';

const db = openDatabase();
const users = new UsersRepo(db);
// Accesseur paresseux : l'application naît avant le gestionnaire de tables.
let rooms: RoomManager | null = null;
const push = new PushService(db);
const app = createApp(db, () => rooms, push);
app.use('/api', magicLinkRoutes(db, users, createMailer(config)));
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

/**
 * Fin de partie : chaque humain repart avec sa ligne d'historique et ses
 * statistiques. Les robots ne comptent pas — personne ne consulte le palmarès
 * de Volt.
 */
function recordGameOver(room: Room): void {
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
});

/**
 * « C'est à toi » — le message qui fait vivre le mode asynchrone.
 *
 * Court et sans détail de jeu : une notification s'affiche sur un écran
 * verrouillé, parfois devant quelqu'un d'autre. Le code de la table suffit à
 * savoir laquelle rouvrir, la main du joueur ne regarde personne.
 */
function notifyAwaited(room: Room, playerId: string): void {
  const opponents = room.state.players.length - 1;
  void push
    .notify(
      playerId,
      (locale) => turnMessage(locale, room.code, opponents),
      () => stillAwaited(rooms, playerId),
    )
    .catch((error) => console.error('[push] notification impossible :', error));
}

rooms = new RoomManager(io, db, {}, recordGameOver, notifyAwaited);
registerHandlers({ io, rooms, users });
// Ouvrir l'application, c'est voir la liste de ses parties : plus rien à rappeler.
io.on('connection', (socket) => push.cancelReminder(socket.data.userId as string));

const guestPurge = new GuestPurge(db, (userId) => rooms?.findRoomOf(userId) !== undefined, config.guestRetentionDays);
guestPurge.start();

http.listen({ port: config.port, backlog: LISTEN_BACKLOG }, () => {
  console.log(`ZapZap écoute sur le port ${config.port} — ${config.publicUrl}`);
});

function shutdown(signal: string): void {
  console.log(`${signal} reçu, arrêt.`);
  rooms?.stop();
  push.stop();
  guestPurge.stop();
  void io.close();
  http.close(() => {
    db.close();
    process.exit(0);
  });
  // Si une connexion traîne, on ne laisse pas le déploiement s'éterniser.
  setTimeout(() => process.exit(0), 5_000).unref();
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
  console.error('Exception non rattrapée — le serveur continue.', error);
});
process.on('unhandledRejection', (reason) => {
  console.error('Promesse rejetée sans traitement — le serveur continue.', reason);
});
