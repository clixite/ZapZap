import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Db } from '../db/db';
import type { UsersRepo } from '../db/users.repo';
import { RateLimiter } from '../rateLimit';
import { bearerToken } from './bearer';
import { requireSettledUser } from './hold';
import { readToken, signToken } from './tokens';

/**
 * « Déconnecter les autres appareils. »
 *
 * Un jeton vaut un an et rien ne le retirait. Le compte retient donc une date :
 * les jetons d'avant ne l'ouvrent plus, sauf un, celui de l'appareil présent.
 *
 * **En deux temps**, parce que la réponse peut se perdre et qu'un invité n'a pas
 * d'autre clé. L'appareil demande un jeton numéroté et le range ; puis il s'en
 * sert pour fermer les autres. À aucun moment sa clé ne dépend d'une réponse
 * qu'il n'a pas reçue. Un jeton neuf, et non le sien : le sien a pu être copié,
 * par une sauvegarde de téléphone par exemple.
 *
 * **Ce que ça ne règle pas** : passé l'attente de hold.ts, tous les appareils d'un
 * compte se valent, et qui appuie en premier le garde. Seule l'adresse e-mail,
 * quand il y en a une, permet au joueur de revenir ensuite.
 */
export function deviceRoutes(
  db: Db,
  users: UsersRepo,
  closeTabs: (userId: string, except?: string) => void,
): Router {
  const router = Router();
  const presses = new RateLimiter(10, 1 / 30);

  router.post('/auth/devices/token', (req, res) => {
    const user = requireSettledUser(req, res, users);
    if (!user) return;
    if (!presses.allow(user.id)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    res.json({ token: signToken(user.id, users.tokensSince(user.id), { id: randomUUID() }) });
  });

  /** Tout ce qui ouvre le compte, ou parle en son nom, disparaît d'un coup. */
  const signOutOthers = db.transaction((userId: string, keptToken: string) => {
    users.keepOnly(userId, keptToken);
    // Retenus à part : leur navigateur demandera pourquoi il n'a plus son compte.
    db.prepare(
      `INSERT OR REPLACE INTO signed_out_tickets (ticket_hash, user_id, expires_at)
       SELECT ticket_hash, user_id, expires_at FROM handoffs WHERE user_id = ?`,
    ).run(userId);
    db.prepare('DELETE FROM handoffs WHERE user_id = ?').run(userId);
    // Servis compris : l'appareil qui les a ouverts peut les rejouer quelques minutes.
    db.prepare('DELETE FROM account_codes WHERE user_id = ?').run(userId);
    users.dropLinks(userId);
    // L'appareil présent se réabonne de lui-même avec son nouveau jeton.
    db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(userId);
  });

  router.post('/auth/devices/sign-out-others', (req, res) => {
    const user = requireSettledUser(req, res, users);
    if (!user) return;
    const kept = readToken(bearerToken(req))?.jti;
    if (!kept) {
      res.status(400).json({ error: 'INVALID_PAYLOAD' });
      return;
    }
    signOutOthers(user.id, kept);
    // L'onglet qui demande garde sa connexion : il est peut-être en pleine partie.
    const { socket } = (req.body ?? {}) as { socket?: unknown };
    closeTabs(user.id, typeof socket === 'string' ? socket : undefined);
    res.json({ ok: true });
  });

  return router;
}
