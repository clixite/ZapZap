import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { DEFAULT_AVATAR, type PublicUser } from '@zapzap/shared';
import { config } from '../config';
import type { Db } from '../db/db';
import type { UsersRepo } from '../db/users.repo';
import { describeError, log } from '../log';
import type { Mailer } from '../mail/mailer';
import { neutralPseudo } from '../profile';
import { bearerUser } from './bearer';
import { heldUntil, refuseHeld } from './hold';
import { newUserId, signToken } from './tokens';

/**
 * Le lien magique : un compte sans mot de passe qu'on retrouve sur tout appareil.
 *
 * Le geste : le joueur donne son e-mail, reçoit un lien, le clique — de
 * n'importe où. Trois cas au clic, dans cet ordre :
 *
 *  1. un compte porte déjà cet e-mail → on s'y connecte ;
 *  2. la demande venait d'un invité connecté → **promotion** : le compte gagne
 *     l'e-mail et garde tout — pseudo, avatar, statistiques, historique ;
 *  3. sinon → nouveau compte rattaché à l'e-mail.
 *
 * Côté serveur, seul le condensat du jeton est stocké, l'usage est unique et
 * l'échéance courte : un lien magique est un geste, pas un mot de passe.
 *
 * Une exception à l'usage unique : la réponse peut se perdre en route, et le
 * joueur resterait devant un lien « expiré » sans avoir retrouvé son compte.
 * L'appareil qui ouvre le lien présente donc une preuve, tirée au hasard pour ce
 * lien-là ; avec elle, et elle seule, il peut le rouvrir pendant quelques minutes.
 */

const LINK_TTL_MS = 15 * 60_000;
/** Après le premier usage : de quoi sortir d'un tunnel, pas davantage. */
export const LINK_RETRY_MS = 5 * 60_000;
/** Trop courte, une preuve se devinerait : on fait comme s'il n'y en avait pas. */
const PROOF = /^[\w-]{43,128}$/;
/** Liens actifs simultanés par adresse : au-delà, quelqu'un s'amuse. */
const MAX_ACTIVE_LINKS = 3;

const emailSchema = z.object({ email: z.string().trim().toLowerCase().email() });

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

interface LinkRow {
  token_hash: string;
  user_id: string | null;
  email: string;
  expires_at: number;
  used_at: number | null;
  proof_hash: string | null;
}

/** L'empreinte de la preuve présentée, ou `null` — toujours, pour un ancien client. */
export function proofHash(req: Request): string | null {
  const proof = req.header('x-zapzap-device') ?? '';
  return PROOF.test(proof) ? hashToken(proof) : null;
}

export function magicLinkRoutes(db: Db, users: UsersRepo, mailer: Mailer): Router {
  const router = Router();

  /**
   * Le premier usage : le lien est consommé et le compte existe, ou rien des deux.
   *
   * `expires_at` devient la fin du délai de reprise, que le ménage horaire
   * respecte donc de lui-même.
   */
  const consume = db.transaction((link: LinkRow, proof: string | null, pseudo: string): PublicUser | null => {
    const now = Date.now();
    db.prepare('UPDATE magic_links SET used_at = ?, expires_at = ?, proof_hash = ? WHERE token_hash = ?').run(
      now,
      now + LINK_RETRY_MS,
      proof,
      link.token_hash,
    );
    // 1. Un compte porte déjà cet e-mail : connexion.
    const known = users.getByEmail(link.email);
    if (known) return known;
    const requester = link.user_id ? users.get(link.user_id) : null;
    if (requester?.isGuest) {
      // 2. Promotion de l'invité : identité, pseudo et statistiques conservés.
      users.attachEmail(requester.id, link.email);
      return users.get(requester.id);
    }
    // 3. Nouveau compte. Rien de l'adresse dans son nom : toute la table le lit.
    return users.createWithEmail(newUserId(), pseudo, DEFAULT_AVATAR, link.email);
  });

  /**
   * L'envoi d'e-mails est-il configuré ?
   *
   * Le client demande avant de proposer quoi que ce soit : offrir un champ
   * e-mail qui répondra « service indisponible » après coup, c'est faire perdre
   * son temps au joueur et donner l'impression d'une panne. Mieux vaut ne rien
   * offrir et dire pourquoi.
   */
  router.get('/auth/mail-status', (_req, res) => {
    res.json({ enabled: mailer.enabled, provider: mailer.provider });
  });

  router.post('/auth/magic-link', async (req, res) => {
    if (!mailer.enabled) {
      res
        .status(503)
        .json({ error: 'MAIL_DISABLED', message: 'L’envoi d’e-mails n’est pas configuré sur ce serveur.' });
      return;
    }
    const parsed = emailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_PAYLOAD', message: 'Adresse e-mail invalide.' });
      return;
    }
    const { email } = parsed.data;
    // Si la demande vient d'un invité connecté, c'est lui qu'on promouvra : son
    // appareil doit en avoir le droit, voir hold.ts. Un compte qui a déjà une
    // adresse n'en change pas ; la prouver rouvre le sien, ou un autre.
    const requester = bearerUser(req, users);
    const held = heldUntil(req);
    if (requester?.isGuest && held) {
      refuseHeld(res, held);
      return;
    }

    const active = db
      .prepare('SELECT COUNT(*) AS n FROM magic_links WHERE email = ? AND expires_at > ? AND used_at IS NULL')
      .get(email, Date.now()) as { n: number };
    if (active.n >= MAX_ACTIVE_LINKS) {
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Trop de demandes. Réessayez dans quelques minutes.' });
      return;
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    db.prepare('INSERT INTO magic_links (token_hash, user_id, email, expires_at) VALUES (?, ?, ?, ?)').run(
      tokenHash,
      requester?.id ?? null,
      email,
      Date.now() + LINK_TTL_MS,
    );

    const url = `${config.publicUrl.replace(/\/$/, '')}/verify?t=${token}`;
    try {
      await mailer.sendMagicLink(email, url);
    } catch (error) {
      // Le motif cite souvent le destinataire : describeError le masque.
      log('error', 'mail.failed', describeError(error));
      // Le lien n'est jamais parti : le laisser en base le ferait compter dans
      // le quota pendant quinze minutes et bloquerait les tentatives suivantes
      // alors que le joueur n'a rien reçu.
      db.prepare('DELETE FROM magic_links WHERE token_hash = ?').run(tokenHash);
      res.status(502).json({ error: 'MAIL_FAILED', message: 'L’e-mail n’a pas pu partir. Réessayez plus tard.' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/auth/verify', (req, res) => {
    const token = String(req.query.t ?? '');
    if (!token) {
      res.status(400).json({ error: 'INVALID_PAYLOAD', message: 'Lien invalide.' });
      return;
    }
    const proof = proofHash(req);
    const row = db.prepare('SELECT * FROM magic_links WHERE token_hash = ?').get(hashToken(token)) as LinkRow | undefined;
    let user: PublicUser | null = null;
    if (row && row.expires_at >= Date.now()) {
      if (row.used_at === null) user = consume(row, proof, neutralPseudo(req));
      // Déjà servi : au même appareil, le compte que ce lien a ouvert — il porte
      // l'adresse depuis. Supprimé entre-temps, il ne se recrée pas.
      else if (proof !== null && proof === row.proof_hash) user = users.getByEmail(row.email);
    }
    if (!user) {
      res.status(400).json({ error: 'LINK_EXPIRED', message: 'Lien invalide ou expiré.' });
      return;
    }
    res.json({ token: signToken(user.id, users.tokensSince(user.id)), user });
  });

  return router;
}
