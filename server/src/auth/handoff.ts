import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import type { PublicUser } from '@zapzap/shared';
import type { Db } from '../db/db';
import type { UsersRepo } from '../db/users.repo';
import { addressKey, RateLimiter } from '../rateLimit';
import { bearerUserId, hashToken, LINK_RETRY_MS, proofHash } from './magicLink';
import { signToken } from './tokens';

/**
 * Le compte passe de Safari à l'application posée sur l'écran d'accueil.
 *
 * Les deux ne partagent aucun stockage : le jeton reste dans Safari, et
 * l'application s'ouvrait sur « choisissez un nom ». Depuis iOS 17.2 (macOS 14
 * pour le Dock), une seule chose est copiée, une fois, à l'installation : les
 * cookies. Voir webkit.org/blog/14787.
 *
 * Safari en garde donc un tout prêt, qui n'ouvre rien d'autre que ceci :
 * l'application installée, sans compte, l'échange contre son jeton. La page ne
 * peut pas le lire, il n'est dans aucune adresse, et un lien ne peut ni le poser
 * ni le faire servir.
 *
 * Ce n'est pas le jeton lui-même : copié, il vaudrait un an.
 */

/**
 * Un jour, renouvelé à mi-vie à chaque retour dans Safari.
 *
 * On ne sait pas quand le joueur installe, et il peut n'ouvrir l'icône que le
 * soir : il lui reste toujours au moins douze heures.
 */
export const HANDOFF_TTL_MS = 24 * 60 * 60_000;
/** Un par appareil du joueur ; au-delà, les plus anciens s'en vont. */
const MAX_PER_ACCOUNT = 5;
const TICKET = /^[\w-]{43}$/;

interface HandoffRow {
  user_id: string;
  expires_at: number;
  used_at: number | null;
  proof_hash: string | null;
}

/**
 * `__Host-` interdit à un autre site du même domaine d'en poser un à notre
 * place. Le navigateur l'exige en HTTPS, que le développement local n'a pas.
 */
const cookieName = (req: Request): string => (req.secure ? '__Host-zapzap-handoff' : 'zapzap-handoff');

function presentedHash(req: Request): string | null {
  const name = `${cookieName(req)}=`;
  const ticket = (req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name))
    ?.slice(name.length);
  return ticket && TICKET.test(ticket) ? hashToken(ticket) : null;
}

/**
 * `Lax` et le chemin entier : la copie se fait à l'installation, par le système,
 * et c'est la forme de cookie dont on l'a vue marcher. `Strict` n'ajouterait
 * rien, l'échange étant un POST.
 */
const cookieOptions = (req: Request) => ({ httpOnly: true, secure: req.secure, sameSite: 'lax' as const, path: '/' });

export function handoffRoutes(db: Db, users: UsersRepo): Router {
  const router = Router();
  const offers = new RateLimiter(20, 1 / 30);
  const claims = new RateLimiter(60, 1);
  const find = (hash: string) =>
    db.prepare('SELECT user_id, expires_at, used_at, proof_hash FROM handoffs WHERE ticket_hash = ?').get(hash) as
      | HandoffRow
      | undefined;

  const replace = db.transaction((userId: string, before: string | null, ticket: string, now: number): void => {
    // Déjà servi, on le laisse s'éteindre : l'application peut encore le représenter.
    if (before) db.prepare('DELETE FROM handoffs WHERE ticket_hash = ? AND used_at IS NULL').run(before);
    db.prepare('INSERT INTO handoffs (ticket_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
      hashToken(ticket),
      userId,
      now + HANDOFF_TTL_MS,
    );
    db.prepare(
      `DELETE FROM handoffs WHERE user_id = @userId AND ticket_hash NOT IN
         (SELECT ticket_hash FROM handoffs WHERE user_id = @userId ORDER BY expires_at DESC, rowid DESC LIMIT ${MAX_PER_ACCOUNT})`,
    ).run({ userId });
  });

  /** Depuis Safari, compte en main : préparer l'installation, au cas où. */
  router.post('/auth/handoff', (req, res) => {
    const userId = bearerUserId(req);
    if (!userId || !users.get(userId)) {
      res.status(401).json({ error: 'INVALID_TOKEN' });
      return;
    }
    const now = Date.now();
    const before = presentedHash(req);
    const row = before ? find(before) : undefined;
    const ready = row?.user_id === userId && row.used_at === null && row.expires_at - now > HANDOFF_TTL_MS / 2;
    if (!ready) {
      if (!offers.allow(userId)) {
        res.status(429).json({ error: 'RATE_LIMITED' });
        return;
      }
      const ticket = crypto.randomBytes(32).toString('base64url');
      replace(userId, before, ticket, now);
      res.cookie(cookieName(req), ticket, { ...cookieOptions(req), maxAge: HANDOFF_TTL_MS });
    }
    res.status(204).end();
  });

  /** L'usage unique, et la même reprise que pour un lien de connexion (voir magicLink.ts). */
  function redeem(hash: string, proof: string | null): PublicUser | null {
    const row = find(hash);
    const now = Date.now();
    if (!row || row.expires_at < now) return null;
    if (row.used_at === null) {
      db.prepare('UPDATE handoffs SET used_at = ?, expires_at = ?, proof_hash = ? WHERE ticket_hash = ?').run(
        now,
        now + LINK_RETRY_MS,
        proof,
        hash,
      );
    } else if (proof === null || proof !== row.proof_hash) return null;
    return users.get(row.user_id);
  }

  /** Depuis l'application installée, sans compte : retrouver celui de Safari. */
  router.post('/auth/handoff/claim', (req, res) => {
    if (!claims.allow(addressKey(req.ip))) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    const hash = presentedHash(req);
    const user = hash && redeem(hash, proofHash(req));
    if (!user) {
      // Au refus seulement : une réponse coupée après ses en-têtes emporterait
      // sinon de quoi redemander.
      if (hash) res.clearCookie(cookieName(req), cookieOptions(req));
      res.status(404).json({ error: 'NO_HANDOFF' });
      return;
    }
    res.json({ token: signToken(user.id), user });
  });

  return router;
}
