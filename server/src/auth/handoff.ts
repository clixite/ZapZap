import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { Db } from '../db/db';
import type { UsersRepo } from '../db/users.repo';
import { RateLimiter } from '../rateLimit';
import { requireUser } from './bearer';
import { heldUntil, stillHeld } from './hold';
import { hashToken } from './magicLink';
import { signToken } from './tokens';

/**
 * Rendre son compte à un navigateur dont le stockage est vide.
 *
 * Chez Apple, cela arrive de deux façons sans que le joueur ait rien effacé :
 *
 *  - Safari vide le stockage d'un site après sept jours d'usage sans visite
 *    (webkit.org/blog/10218) ;
 *  - l'application posée sur l'écran d'accueil a le sien, neuf. Seuls les
 *    cookies y sont copiés, une fois, depuis iOS 17.2 (webkit.org/blog/14787).
 *
 * Un cookie posé par le serveur échappe au premier et passe dans la seconde. Le
 * même sert donc aux deux : en tenir un autre, bref, pour l'installation
 * n'apporterait rien, puisqu'iOS les copie tous.
 *
 * Il n'ouvre que la route ci-dessous, et aucune autre ne le regarde. Il s'en va
 * avec les données de site : qui les efface repart de zéro.
 */

const DAY_MS = 24 * 60 * 60_000;
/** Le plus long que Chrome accorde, et le plafond auquel WebKit s'est dit favorable. */
export const HANDOFF_TTL_MS = 400 * DAY_MS;
/** La base n'apprend pas chaque visite : une fois par semaine suffit à ne jamais s'éteindre. */
const RENEW_AFTER_MS = 7 * DAY_MS;
/** Un par navigateur du joueur ; au-delà, le moins récemment vu s'en va. */
const MAX_PER_ACCOUNT = 10;
const TICKET = /^[\w-]{43}$/;

interface HandoffRow {
  user_id: string;
  expires_at: number;
  held_until: number | null;
}

/**
 * `__Host-` interdit à un autre site du même domaine d'en poser un à notre
 * place. Le navigateur l'exige en HTTPS, que le développement local n'a pas.
 */
const cookieName = (req: Request): string => (req.secure ? '__Host-zapzap-handoff' : 'zapzap-handoff');

function presentedTicket(req: Request): string | null {
  const name = `${cookieName(req)}=`;
  const ticket = (req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name))
    ?.slice(name.length);
  return ticket && TICKET.test(ticket) ? ticket : null;
}

/**
 * `Lax` et le chemin entier : la copie se fait à l'installation, par le système,
 * et c'est la forme de cookie dont on l'a vue marcher.
 */
const cookieOptions = (req: Request) => ({ httpOnly: true, secure: req.secure, sameSite: 'lax' as const, path: '/' });

/** Le compte vient d'être supprimé ici : ce navigateur l'oublie. */
export function clearHandoff(req: Request, res: Response): void {
  res.clearCookie(cookieName(req), cookieOptions(req));
}

export function handoffRoutes(db: Db, users: UsersRepo): Router {
  const router = Router();
  const visits = new RateLimiter(20, 1 / 30);
  const claims = new RateLimiter(120, 2);

  const find = (ticket: string) =>
    db
      .prepare('SELECT user_id, expires_at, held_until FROM handoffs WHERE ticket_hash = ? AND expires_at > ?')
      .get(hashToken(ticket), Date.now()) as HandoffRow | undefined;

  const setCookie = (req: Request, res: Response, ticket: string) =>
    res.cookie(cookieName(req), ticket, { ...cookieOptions(req), maxAge: HANDOFF_TTL_MS });

  /** Écrire le billet, neuf ou prolongé, et le poser. */
  function keep(req: Request, res: Response, userId: string, ticket: string, held: number | undefined): void {
    db.transaction(() => {
      db.prepare(
        `INSERT INTO handoffs (ticket_hash, user_id, expires_at, held_until) VALUES (?, ?, ?, ?)
         ON CONFLICT (ticket_hash) DO UPDATE SET expires_at = excluded.expires_at, held_until = excluded.held_until`,
      ).run(hashToken(ticket), userId, Date.now() + HANDOFF_TTL_MS, held ?? null);
      db.prepare(
        `DELETE FROM handoffs WHERE user_id = @userId AND ticket_hash NOT IN
           (SELECT ticket_hash FROM handoffs WHERE user_id = @userId ORDER BY expires_at DESC, rowid DESC LIMIT ${MAX_PER_ACCOUNT})`,
      ).run({ userId });
    })();
    setCookie(req, res, ticket);
  }

  const newTicket = () => crypto.randomBytes(32).toString('base64url');

  /**
   * À chaque visite, compte en main : que ce navigateur sache le retrouver.
   *
   * Le même billet dure tant que le compte ne change pas. En changer à chaque
   * prolongation ferait perdre le compte à qui une réponse n'arrive pas.
   */
  router.post('/auth/handoff', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    const ticket = presentedTicket(req);
    const row = ticket ? find(ticket) : undefined;
    const same = row?.user_id === userId;
    // Le billet dit toujours ce que dit le jeton : sinon l'un effacerait l'attente de l'autre.
    const held = heldUntil(req);
    if (same && stillHeld(row.held_until) === held && row.expires_at - Date.now() > HANDOFF_TTL_MS - RENEW_AFTER_MS) {
      // Reposé à chaque visite : Safari écourte à sept jours celui d'une réponse
      // venue d'une autre adresse que la page (IPv4 puis IPv6, par exemple).
      setCookie(req, res, ticket!);
    } else {
      if (!visits.allow(userId)) {
        res.status(429).json({ error: 'RATE_LIMITED' });
        return;
      }
      // Un autre compte s'est installé ici : le billet du précédent ne vaut plus rien.
      if (ticket && !same) db.prepare('DELETE FROM handoffs WHERE ticket_hash = ?').run(hashToken(ticket));
      keep(req, res, userId, ticket && same ? ticket : newTicket(), held);
    }
    res.status(204).end();
  });

  /**
   * Stockage vide : à qui est ce navigateur ?
   *
   * L'en-tête est exigé parce qu'un autre site ne peut pas le poser : ni un lien
   * ni un formulaire n'en envoient, et un script devrait d'abord en demander la
   * permission, que personne ne lui donne.
   *
   * L'application installée reçoit son propre billet. Partagé avec Safari, un
   * changement de compte chez l'une aurait révoqué celui de l'autre.
   */
  router.post('/auth/handoff/claim', (req, res) => {
    const device = req.header('x-zapzap-device');
    if (!device) {
      res.status(400).json({ error: 'INVALID_PAYLOAD' });
      return;
    }
    const ticket = presentedTicket(req);
    const row = ticket ? find(ticket) : undefined;
    const user = row ? users.get(row.user_id) : null;
    if (!ticket || !user) {
      // Le cookie inconnu reste en place. Si la base est absente ou vide le temps
      // d'un incident, il rendra le compte une fois celle-ci restaurée ; d'ici là
      // il n'ouvre rien, et le premier compte installé ici le remplace.
      // Sauf le mot « déconnecté », quand le joueur l'a voulu ainsi depuis un autre appareil.
      const signedOut =
        ticket !== null &&
        db.prepare('SELECT 1 FROM signed_out_tickets WHERE ticket_hash = ?').get(hashToken(ticket)) !== undefined;
      res.status(404).json({ error: 'NO_HANDOFF', ...(signedOut && { signedOut: true }) });
      return;
    }
    // Compté par compte, et seulement quand il y en a un : un billet ne se devine
    // pas, et compter les refus par adresse ferait attendre l'inscription à toute
    // une école.
    if (!claims.allow(user.id)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    const held = stillHeld(row!.held_until);
    keep(req, res, user.id, device === 'browser' ? ticket : newTicket(), held);
    res.json({ token: signToken(user.id, users.tokensSince(user.id), { heldUntil: held }), user });
  });

  return router;
}
