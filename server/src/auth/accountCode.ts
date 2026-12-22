import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { ActiveGame, PublicUser } from '@zapzap/shared';
import { config } from '../config';
import type { Db } from '../db/db';
import type { UsersRepo } from '../db/users.repo';
import { log } from '../log';
import { addressKey, RateLimiter } from '../rateLimit';
import { requireUser } from './bearer';
import { HOLD_MS } from './hold';
import { LINK_RETRY_MS, proofHash } from './magicLink';
import { signToken } from './tokens';

/**
 * Le code à recopier : ouvrir son compte sur un autre appareil, sans e-mail.
 *
 * L'appareil où l'on joue l'affiche, l'autre le reçoit. Huit signes, dix
 * minutes, un seul usage, un seul code vivant par compte.
 *
 * **Ce qui l'empêche d'être deviné.** Un compteur commun à tout le monde serait
 * une arme : il suffirait de se tromper exprès pour fermer la porte à tous. Le
 * code compte donc ses propres échecs. Ses quatre premiers signes le désignent,
 * les quatre autres le prouvent, et dix fins fausses sur le même début le tuent,
 * **de quelque adresse qu'elles viennent**. Il y a 27⁴ = 531 441 fins : au plus
 * une chance sur 53 000 de tomber juste, même avec un nombre d'adresses illimité.
 * Pour en arriver là, il faut d'abord trouver le début, un essai sur 531 441.
 * Tuer ainsi le code de quelqu'un demanderait cinq millions d'essais en dix
 * minutes, et il lui suffirait d'en afficher un autre.
 *
 * La limite par adresse, elle, arrête ce qui vient d'un seul endroit : quarante
 * essais en dix minutes, sur 2,8 × 10¹¹ codes.
 */

/** Ni 0 O, ni 1 I L, et un seul de chaque paire qui se confond : 8 B, 5 S, 2 Z, V U. */
export const ALPHABET = '23456789ACDEFGHJKMNPQRTVWXY';
export const CODE_LENGTH = 8;
export const PREFIX_LENGTH = 4;
export const CODE_TTL_MS = 10 * 60_000;
/** Dix fins fausses : bien plus qu'une étourderie, bien moins qu'une recherche. */
export const MAX_TRIES = 10;
/** D'un coup, puis un toutes les trente secondes. Un code juste ne compte pas. */
export const ADDRESS_BURST = 20;

/** Le signe tapé pour son voisin. L'alphabet n'en a qu'un des deux : on sait lequel était voulu. */
const LOOKALIKES: Record<string, string> = { B: '8', S: '5', Z: '2', U: 'V', O: 'Q', 0: 'Q' };
const CODE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);

function normalize(typed: unknown): string | null {
  if (typeof typed !== 'string' || typed.length > 40) return null;
  const code = typed
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[BSZUO0]/g, (sign) => LOOKALIKES[sign]!);
  return CODE.test(code) ? code : null;
}

/**
 * Avec le secret du serveur : huit signes se retrouvent en quelques secondes à
 * partir d'une simple empreinte.
 */
const hashCode = (code: string): string =>
  crypto.createHmac('sha256', config.jwtSecret).update(`code:${code}`).digest('hex');

interface CodeRow {
  id: string;
  user_id: string;
  code_hash: string;
  tries: number;
  expires_at: number;
  used_at: number | null;
  proof_hash: string | null;
}

export function accountCodeRoutes(
  db: Db,
  users: UsersRepo,
  gamesOf: (userId: string) => Pick<ActiveGame, 'phase'>[],
): Router {
  const router = Router();
  const shows = new RateLimiter(10, 1 / 60);
  const tries = new RateLimiter(ADDRESS_BURST, 1 / 30);

  const byPrefix = (code: string) =>
    db
      .prepare('SELECT * FROM account_codes WHERE prefix = ? AND expires_at > ?')
      .get(code.slice(0, PREFIX_LENGTH), Date.now()) as CodeRow | undefined;

  /** Un début déjà en service désignerait deux codes à la fois. */
  function drawCode(): string {
    for (let attempt = 0; attempt < 200; attempt++) {
      const code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
      if (!byPrefix(code)) return code;
    }
    throw new Error('Impossible de tirer un code libre');
  }

  /** « Afficher un code » : le précédent s'éteint. Ceux qui ont servi restent, pour le dire. */
  router.post('/auth/code', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    if (!shows.allow(userId)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    db.prepare('DELETE FROM account_codes WHERE user_id = ? AND used_at IS NULL').run(userId);
    const code = drawCode();
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO account_codes (id, user_id, prefix, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)').run(
      id,
      userId,
      code.slice(0, PREFIX_LENGTH),
      hashCode(code),
      Date.now() + CODE_TTL_MS,
    );
    res.json({ id, code });
  });

  /**
   * Ce code a-t-il servi ?
   *
   * `id` n'est connu que de l'appareil qui l'a affiché. Celui qui s'est fait
   * donner le code ne peut donc ni lire cette réponse à sa place, ni l'effacer.
   */
  router.get('/auth/code/:id', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    const row = db.prepare('SELECT * FROM account_codes WHERE id = ? AND user_id = ?').get(req.params.id, userId) as
      | CodeRow
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'NO_CODE' });
      return;
    }
    const live = row.expires_at > Date.now() && row.tries < MAX_TRIES;
    res.json({ state: row.used_at !== null ? 'used' : live ? 'live' : 'gone' });
  });

  /**
   * Le code présenté, s'il ouvre quelque chose ; sinon la réponse est partie.
   *
   * Faux, périmé, déjà servi ou illisible : la même, pour ne rien apprendre à
   * qui cherche.
   */
  function present(req: Request, res: Response): { row: CodeRow; user: PublicUser } | null {
    const address = addressKey(req.ip);
    if (!tries.allow(address)) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return null;
    }
    const code = normalize((req.body as { code?: unknown } | undefined)?.code);
    const row = code ? byPrefix(code) : undefined;
    if (code && row && row.tries < MAX_TRIES) {
      if (row.code_hash !== hashCode(code)) {
        db.prepare('UPDATE account_codes SET tries = tries + 1 WHERE id = ?').run(row.id);
        // Personne ne se trompe dix fois de fin : quelqu'un cherche.
        if (row.tries + 1 === MAX_TRIES) log('warn', 'code.exhausted');
      } else if (row.used_at === null || (row.proof_hash !== null && row.proof_hash === proofHash(req))) {
        const user = users.get(row.user_id);
        if (user) {
          tries.giveBack(address);
          return { row, user };
        }
      }
    }
    res.status(400).json({ error: 'CODE_REFUSED' });
    return null;
  }

  /** Avant de remplacer un compte : à qui est ce code, et ce que l'on quitte. Ne consomme rien. */
  router.post('/auth/code/peek', (req, res) => {
    const userId = requireUser(req, res, users)?.id;
    if (!userId) return;
    const found = present(req, res);
    if (!found) return;
    const { id, pseudo } = found.user;
    res.json({
      opens: { id, pseudo, games: users.getStats(id).gamesPlayed },
      here: {
        games: users.getStats(userId).gamesPlayed,
        playing: gamesOf(userId).some((game) => game.phase !== 'lobby'),
      },
    });
  });

  router.post('/auth/code/open', (req, res) => {
    const found = present(req, res);
    if (!found) return;
    // Servi une première fois à l'instant : la réponse redemandée porte la même date.
    const now = found.row.used_at ?? Date.now();
    if (found.row.used_at === null) {
      // La réponse peut se perdre : le même appareil a quelques minutes pour redemander.
      db.prepare('UPDATE account_codes SET used_at = ?, expires_at = ?, proof_hash = ? WHERE id = ?').run(
        now,
        now + LINK_RETRY_MS,
        proofHash(req),
        found.row.id,
      );
    }
    res.json({ token: signToken(found.user.id, users.tokensSince(found.user.id), { heldUntil: now + HOLD_MS }), user: found.user });
  });

  return router;
}
