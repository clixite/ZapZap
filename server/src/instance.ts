import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import Database from 'better-sqlite3';
import type { RequestHandler } from 'express';
import type { ServerOptions } from 'socket.io';
import { config } from './config';
import type { Db } from './db/db';
import { log } from './log';

/**
 * Ce qui sépare une préproduction de la vraie, quand les deux tournent sur la
 * même machine avec la même image.
 *
 * Tout est éteint sans `INSTANCE` ni `ACCESS_PASSWORD`, et le fichier Compose de
 * production ne transmet ni l'une ni l'autre.
 */

const INSTANCE_KEY = 'instance';

/** L'instance à qui appartient cette base ; `null` pour la production, qui ne porte pas de marque. */
function ownerOf(path: string): string | null {
  try {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(INSTANCE_KEY) as { value: string } | undefined;
      return row?.value ?? null;
    } finally {
      db.close();
    }
  } catch {
    // Base ancienne ou abîmée : sans marque. L'ouverture dira ce qu'elle a.
    return null;
  }
}

/**
 * On ne démarre jamais sur la base d'une autre instance.
 *
 * Une préproduction ouverte sur la base des joueurs leur enverrait de vraies
 * notifications, jouerait leurs parties et transformerait leurs données avec une
 * version à l'essai. Les scripts de deploy/ s'en gardent déjà ; ceci vaut aussi
 * pour un volume monté à la main, ou une sauvegarde restaurée au mauvais endroit.
 *
 * À appeler avant d'écrire quoi que ce soit dans la base.
 */
export function refuseForeignDatabase(path = config.dbPath): void {
  if (config.instance && !config.accessPassword) {
    log('error', 'instance.open', { hint: `arrêt volontaire : « ${config.instance} » n’a pas de mot de passe (ACCESS_PASSWORD)` });
    process.exit(1);
  }
  // Absente ou vide : elle reste à créer, et sera marquée à notre nom.
  if (path === ':memory:' || !existsSync(path) || statSync(path).size === 0) return;
  const owner = ownerOf(path);
  if (owner === config.instance) return;
  log('error', 'database.foreign', {
    path,
    instance: config.instance ?? 'production',
    owner: owner ?? 'production',
    hint: 'arrêt volontaire, la base est intacte : ce volume, ou cette sauvegarde, appartient à une autre instance',
  });
  process.exit(1);
}

/** Marque une base neuve ; la production n'écrit rien. */
export function claimDatabase(db: Db): void {
  if (!config.instance) return;
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(INSTANCE_KEY, config.instance);
}

const COOKIE = 'zapzap_acces';
const COOKIE_DAYS = 365;
/**
 * Servis sans mot de passe : la surveillance, les compteurs, qui ont leur propre
 * garde, et le manifeste, que les navigateurs demandent sans cookie. Sans lui, on
 * ne pourrait pas essayer l'application installée.
 */
const OPEN = /^\/(api\/health(\/live)?|api\/metrics|manifest\.webmanifest|icons\/[\w-]+\.png)$/;

export interface AccessGate {
  http: RequestHandler;
  /** Le même contrôle pour la connexion temps réel, qui ne passe pas par Express. */
  sockets: Pick<ServerOptions, 'allowRequest'>;
}

/**
 * La porte : un mot de passe, demandé une fois par le navigateur lui-même.
 *
 * Pourquoi pas le proxy : le jeu présente son jeton dans `Authorization`, l'en-tête
 * même où voyage ce mot de passe. L'un chasse l'autre, chaque appel serait refusé,
 * et un refus fait oublier son compte à l'appareil. Ici, le mot de passe ne sert
 * qu'à obtenir un cookie, qui laisse ensuite l'en-tête au jeu.
 */
export function createAccessGate(password: string, secret = config.jwtSecret): AccessGate {
  const pass = createHmac('sha256', secret).update(`zapzap:acces:${password}`).digest('hex');
  const same = (a: string, b: string) =>
    timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

  const allows = (req: IncomingMessage): boolean => {
    const given = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]+)`).exec(req.headers.cookie ?? '')?.[1];
    return given !== undefined && same(given, pass);
  };

  const http: RequestHandler = (req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (OPEN.test(req.path) || allows(req)) return next();

    const [scheme, value = ''] = (req.headers.authorization ?? '').split(' ');
    if (scheme === 'Basic') {
      // « nom:mot de passe » : le nom ne compte pas.
      const given = Buffer.from(value, 'base64').toString();
      if (same(given.slice(given.indexOf(':') + 1), password)) {
        res.cookie(COOKIE, pass, {
          httpOnly: true,
          sameSite: 'lax',
          secure: req.secure,
          maxAge: COOKIE_DAYS * 24 * 60 * 60_000,
        });
        return next();
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    // Jamais 401 à qui présente un jeton de joueur : il l'oublierait.
    if (scheme === 'Bearer') return res.status(403).json({ error: 'ACCESS_RESERVED' });
    res.setHeader('WWW-Authenticate', 'Basic realm="ZapZap", charset="UTF-8"');
    return res.status(401).json({ error: 'ACCESS_RESERVED' });
  };
  return { http, sockets: { allowRequest: (req, done) => done(null, allows(req)) } };
}

export const accessGate: AccessGate | null = config.accessPassword ? createAccessGate(config.accessPassword) : null;
