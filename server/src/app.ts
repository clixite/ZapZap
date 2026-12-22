import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express, { type ErrorRequestHandler, type Express } from 'express';
import { z } from 'zod';
import type { ActiveGame, ExpulsionNotice, PublicUser } from '@zapzap/shared';
import { accountCodeRoutes } from './auth/accountCode';
import { bearerToken, requireUser } from './auth/bearer';
import { deviceRoutes } from './auth/devices';
import { clearHandoff, handoffRoutes } from './auth/handoff';
import { requireSettledUser } from './auth/hold';
import { newUserId, renewedToken, signToken } from './auth/tokens';
import type { Db } from './db/db';
import { hashFromName, jpegFromDataUrl } from './db/photos';
import { UsersRepo } from './db/users.repo';
import { deleteAccount } from './deleteAccount';
import { healthRoutes } from './health';
import { inviteRoutes, type InvitePort } from './invitePreview';
import { accessGate } from './instance';
import { describeError, log } from './log';
import { countHttp, metrics } from './metrics';
import { profileSchema } from './profile';
import type { PushService } from './push/push';
import { GuestQuota, PhotoQuota, RateLimiter } from './rateLimit';
import { securityHeaders } from './security';
import { serveClient } from './staticFiles';

/** Ce que l'API attend du gestionnaire de tables. */
export interface RoomsPort extends InvitePort {
  gamesOf(userId: string, hidden?: ReadonlySet<string>): ActiveGame[];
  expulsionsOf(userId: string, hidden?: ReadonlySet<string>): ExpulsionNotice[];
  profileChanged(user: Pick<PublicUser, 'id' | 'pseudo' | 'avatar' | 'photo'>): void;
  forgetPlayer(userId: string): void;
  closeTabs(userId: string, except?: string): void;
}

const subscriptionSchema = z.object({
  subscription: z.object({
    endpoint: z.string().url().max(1024),
    keys: z.object({ p256dh: z.string().max(256), auth: z.string().max(256) }),
  }),
  locale: z.string().max(8).optional(),
});

/**
 * Changements de profil : vingt d'un coup, puis un toutes les trois secondes.
 *
 * Chacun est rediffusé à toutes les tables du joueur. Personne n'essaie vingt
 * photos d'affilée ; une boucle, si, et c'est la tablée qui la recevrait.
 */
const profileLimiter = new RateLimiter(20, 1 / 3);

/** Ses données : trois fois de suite, puis une par minute. Les réunir relit toutes les parties en cours. */
const dataLimiter = new RateLimiter(3, 1 / 60);

/**
 * Ce qu'aucune route n'a rattrapé, à poser après la dernière.
 *
 * Sans lui, Express recopie l'erreur entière sur la sortie : pour un corps
 * illisible, des bouts de ce corps.
 */
export const requestFailed: ErrorRequestHandler = (error: { status?: number; type?: string }, _req, res, _next) => {
  const status = error.status && error.status >= 400 ? error.status : 500;
  if (status < 500) log('warn', 'http.refused', { status, reason: error.type });
  else {
    metrics.count('exceptions');
    log('error', 'http.failed', describeError(error));
  }
  if (res.headersSent) res.destroy();
  else res.status(status).json({ error: status < 500 ? 'INVALID_PAYLOAD' : 'INTERNAL' });
};

/**
 * L'API.
 *
 * Tout ce qui concerne une partie en cours passe par les WebSockets, où l'état
 * est poussé plutôt que demandé. Restent ici l'identité, l'historique — et la
 * liste des parties en cours, en REST délibérément : en asynchrone on joue
 * depuis plusieurs appareils, c'est le serveur qui fait autorité sur « qui
 * m'attend », pas la mémoire d'un onglet.
 *
 * `getRooms` est un accesseur paresseux : le gestionnaire de tables naît après
 * l'application (il a besoin du serveur HTTP, qui a besoin d'elle).
 */
export function createApp(
  db: Db,
  getRooms: () => RoomsPort | null = () => null,
  push: PushService | null = null,
): Express {
  const app = express();
  const users = new UsersRepo(db);
  const guestQuota = new GuestQuota();
  const quotaJournal = new RateLimiter(1, 1 / 60);
  const photoQuota = new PhotoQuota();

  app.use(securityHeaders());
  if (accessGate) app.use(accessGate.http);

  /*
   * Compression : le bundle, les traductions, les polices, l'API.
   *
   * Rien n'était compressé. Le paquet principal pesait 296 Ko en clair pour
   * 95 Ko une fois dégonflé, et les treize catalogues de traduction 127 Ko pour
   * une quarantaine — sur un premier lancement en 4G, c'est une seconde et
   * demie rendue au joueur pour une ligne de code.
   */
  app.use(countHttp);
  app.use(compression());
  app.use(express.json({ limit: '256kb' }));
  app.disable('x-powered-by');
  // Derrière Traefik, l'adresse du client est dans X-Forwarded-For : sans ce
  // réglage, tout le monde partagerait l'IP du proxy — et son seau de jetons.
  app.set('trust proxy', 1);

  // Des réponses propres à un joueur et à un instant : rien à conserver. Une
  // route qui sert autre chose — une image — pose son propre en-tête après.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use('/api', healthRoutes(db));
  app.use('/api', handoffRoutes(db, users));
  app.use('/api', accountCodeRoutes(db, users, (userId) => getRooms()?.gamesOf(userId) ?? []));
  app.use('/api', deviceRoutes(db, users, (userId, except) => getRooms()?.closeTabs(userId, except)));

  /**
   * Un compte en cinq secondes.
   *
   * Pas de mot de passe, pas d'e-mail : demander une inscription pour une
   * partie de cartes entre amis, c'est perdre la moitié de la table avant le
   * premier coup.
   */
  app.post('/api/guest', (req, res) => {
    // La demande d'abord : un pseudo refusé ne crée rien, il ne coûte rien.
    const parsed = profileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_PAYLOAD' });
      return;
    }
    const blockedBy = guestQuota.blockedBy(req.ip);
    if (blockedBy) {
      // Le plafond commun ne se touche pas en temps normal : que cela se voie.
      if (blockedBy === 'plafond' && quotaJournal.allow('plafond')) {
        log('error', 'guests.quota_reached');
      }
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    const id = newUserId();
    const user = users.create(id, parsed.data.pseudo, parsed.data.avatar);
    res.json({ token: signToken(id), user });
  });

  /*
   * Notifications : la clé publique, l'abonnement, le désabonnement.
   *
   * La clé publique n'est pas un secret — le navigateur en a besoin pour
   * fabriquer un abonnement, et elle n'autorise personne à écrire à sa place.
   * Le service est optionnel : sans lui, la route répond « pas de clé » et le
   * client se contente de ne rien proposer, plutôt que de tomber en erreur.
   */
  app.get('/api/push/key', (_req, res) => {
    if (!push) {
      res.status(503).json({ error: 'PUSH_UNAVAILABLE' });
      return;
    }
    res.json({ key: push.publicKey() });
  });

  app.post('/api/push/subscribe', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    if (!push) {
      res.status(503).json({ error: 'PUSH_UNAVAILABLE' });
      return;
    }
    const parsed = subscriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_PAYLOAD' });
      return;
    }
    if (!push.subscribe(userId, parsed.data.subscription, parsed.data.locale ?? 'fr')) {
      res.status(400).json({ error: 'INVALID_PAYLOAD' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/push/unsubscribe', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    if (!push) {
      res.status(503).json({ error: 'PUSH_UNAVAILABLE' });
      return;
    }
    const endpoint = (req.body as { endpoint?: unknown })?.endpoint;
    if (typeof endpoint !== 'string') {
      res.status(400).json({ error: 'INVALID_PAYLOAD' });
      return;
    }
    push.unsubscribe(userId, endpoint);
    res.json({ ok: true });
  });

  /**
   * Qui suis-je — avec les statistiques, pour l'écran d'historique.
   *
   * Ce 401 est le seul signal qui fait oublier son jeton à un appareil : il ne
   * doit sortir d'ici que pour un verdict, jamais pour une panne. Il couvre
   * aussi le jeton valide dont le compte n'existe plus — supprimé depuis un
   * autre appareil. C'est voulu : sans lui, cet appareil attendrait sans fin un
   * compte qui ne reviendra pas, au lieu de pouvoir en créer un autre.
   *
   * C'est aussi ici que le jeton se prolonge : l'application passe par cette
   * route à chaque ouverture. Un ancien client ignore simplement le champ.
   */
  app.get('/api/me', (req, res) => {
    const user = requireUser(req, res, users);
    if (!user) return;
    const token = renewedToken(bearerToken(req), users.tokensSince(user.id));
    if (token) res.set('cache-control', 'no-store');
    res.json({ user, stats: users.getStats(user.id), ...(token ? { token } : {}) });
  });

  /**
   * Mes parties en cours, celle qui m'attend d'abord.
   *
   * En asynchrone on peut avoir cinq tables ouvertes sur plusieurs jours : il
   * faut pouvoir les lister et voir d'un coup d'œil laquelle attend après nous.
   */
  app.get('/api/me/games', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    const rooms = getRooms();
    const hidden = users.moderation.hiddenBy(userId);
    res.json({ games: rooms?.gamesOf(userId, hidden) ?? [], expulsions: rooms?.expulsionsOf(userId, hidden) ?? [] });
  });

  /**
   * Ceux que j'ai masqués, avec leur nom : c'est le seul endroit où il se lit
   * encore, et il le faut pour choisir qui démasquer.
   */
  app.get('/api/me/hidden', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    res.json({ hidden: users.moderation.hiddenPlayers(userId) });
  });

  /** Mes parties passées, les plus récentes d'abord. */
  app.get('/api/me/history', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    res.json({ history: users.getHistory(userId) });
  });

  /**
   * Le classement entre joueurs qui se connaissent.
   *
   * Aucune liste d'amis à tenir : ceux avec qui l'on a fini des parties *sont*
   * les adversaires réguliers, et c'est la seule comparaison qui ait un sens —
   * un classement mondial dans un jeu qu'on joue à six autour d'une table ne
   * dit rien à personne.
   */
  app.get('/api/me/leaderboard', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    res.json({ leaderboard: users.getLeaderboard(userId) });
  });

  /**
   * Tout ce qu'on garde de lui, à emporter. En lignes : c'est quelqu'un qui le lira.
   *
   * Un appareil entré par un code attend trois jours, voir hold.ts : une copie
   * emportée ne se reprend pas.
   */
  app.get('/api/me/data', (req, res) => {
    const userId = requireSettledUser(req, res, users)?.id;
    if (!userId) return;
    if (!dataLimiter.allow(userId)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    res.type('json').send(JSON.stringify(users.dossier(userId), null, 2));
  });

  /** Mise à jour du profil : pseudo et avatar. */
  app.patch('/api/me', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    if (!profileLimiter.allow(userId)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    const parsed = profileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_PAYLOAD' });
      return;
    }
    users.updateProfile(userId, parsed.data.pseudo, parsed.data.avatar);
    const user = users.get(userId)!;
    getRooms()?.profileChanged(user);
    res.json({ user });
  });

  /**
   * Photo de profil : un JPEG en data URL, réduit côté client à 96 px.
   *
   * Seule son adresse repart dans les vues. Les tables du joueur sont prévenues
   * aussitôt : l'ancienne adresse cesse de répondre, et une table qui la
   * garderait afficherait un trou à la place du visage.
   */
  app.put('/api/me/photo', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    // Le compte d'abord : ce qu'il a en trop ne prend rien à ses voisins.
    if (!profileLimiter.allow(userId) || !photoQuota.mayUpload(req.ip)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    const photo = (req.body as { photo?: unknown } | undefined)?.photo;
    const jpeg = jpegFromDataUrl(photo);
    if (photo !== null && !jpeg) {
      res.status(400).json({ error: 'INVALID_PAYLOAD' });
      return;
    }
    users.updatePhoto(userId, jpeg);
    const user = users.get(userId)!;
    getRooms()?.profileChanged(user);
    res.json({ user });
  });

  /**
   * L'image elle-même. Sans jeton : c'est un `<img>` qui la demande.
   *
   * Immuable parce que l'adresse est l'empreinte du contenu, et `private` pour
   * qu'aucun cache partagé ne la garde : une photo retirée doit cesser d'être
   * servie, et nous ne pourrions pas la lui faire oublier. Pour la même raison,
   * les navigateurs qui l'ont vue ne la gardent qu'une semaine. Un refus de
   * débit, lui, ne se garde pas (voir `/api` plus haut) : l'image reviendra.
   */
  app.get('/api/photo/:name', (req, res) => {
    if (!photoQuota.mayDownload(req.ip)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    const hash = hashFromName(req.params.name);
    const jpeg = hash && users.getPhoto(hash);
    if (!jpeg) {
      res.status(404).set('Cache-Control', 'no-store').json({ error: 'NOT_FOUND' });
      return;
    }
    res
      .set({ 'Cache-Control': 'private, max-age=604800, immutable', 'X-Content-Type-Options': 'nosniff' })
      .type('jpg')
      .send(jpeg);
  });

  /**
   * Suppression du compte — droit élémentaire, et exigence des magasins
   * d'applications. Rien n'en reste, y compris chez les autres : leurs parties
   * gardent son siège et ses points, sous un nom neutre.
   *
   * Seule attente, trois jours, sur un appareil entré par un code : voir hold.ts.
   */
  app.delete('/api/me', (req, res) => {
    const user = requireSettledUser(req, res, users);
    if (!user) return;
    deleteAccount(users, getRooms(), user.id);
    clearHandoff(req, res);
    res.json({ ok: true });
  });

  app.use(inviteRoutes(getRooms));

  /*
   * Le client compilé, s'il est là.
   *
   * En développement c'est Vite qui sert le client et fait proxy vers ici ; en
   * production le même processus sert l'API, les WebSockets et les fichiers.
   * Une pièce de moins à déployer.
   */
  const clientDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (existsSync(clientDist)) serveClient(app, clientDist);

  return app;
}
