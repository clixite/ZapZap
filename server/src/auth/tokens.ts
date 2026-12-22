import { createSecretKey, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config';

export interface TokenPayload {
  sub: string;
  /** Délivré le, en secondes. */
  iat?: number;
  exp?: number;
  /** Numéro, pour le reconnaître entre tous : voir devices.ts. */
  jti?: string;
  /** Entré par un code : ce que cet appareil ne peut pas encore faire. En millisecondes, voir hold.ts. */
  heldUntil?: number;
}

/**
 * Identité du joueur.
 *
 * Pas de mot de passe, pas d'inscription : un pseudo, un avatar, et c'est
 * parti. L'identité tient dans un jeton signé conservé sur l'appareil — ce qui
 * suffit à retrouver sa partie après un rafraîchissement ou une coupure, sans
 * rien demander à personne.
 *
 * Le jeton est long parce qu'un joueur qui revient trois semaines plus tard ne
 * doit pas retrouver une table qui ne le reconnaît plus.
 */
const TOKEN_TTL = '365d';

/**
 * L'algorithme, imposé à la signature comme à la vérification.
 *
 * Sans lui, c'est l'en-tête du jeton — donc celui qui le présente — qui choisit
 * comment il sera vérifié.
 */
const ALGORITHM = 'HS256';

/**
 * Le secret, préparé une fois.
 *
 * Donné en texte, `jsonwebtoken` essaie à chaque appel de le lire comme une clé
 * publique, échoue, puis se rabat sur ceci : l'essentiel du coût d'un jeton, payé
 * par chaque joueur quand tous reviennent ensemble après un redémarrage.
 */
const secret = createSecretKey(Buffer.from(config.jwtSecret));

export function newUserId(): string {
  return `u_${randomUUID()}`;
}

/**
 * `after` : la date avant laquelle ce compte n'accepte plus de jeton. La date
 * tient à la seconde ; un jeton délivré dans celle où les autres ont été retirés
 * porte donc la suivante.
 */
export function signToken(
  userId: string,
  after = 0,
  { id, heldUntil }: { id?: string; heldUntil?: number } = {},
): string {
  const iat = Math.max(Math.floor(Date.now() / 1000), after + 1);
  const claims: TokenPayload = { sub: userId, iat, ...(id && { jti: id }), ...(heldUntil && { heldUntil }) };
  return jwt.sign(claims, secret, {
    algorithm: ALGORITHM,
    expiresIn: TOKEN_TTL,
  });
}

/**
 * Ce que dit un jeton bien signé — pas encore qu'il ouvre le compte : le joueur a
 * pu déconnecter cet appareil, et seul `UsersRepo.openedBy` le sait.
 */
export function readToken(token: string): TokenPayload | null {
  try {
    const payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
    return typeof payload === 'object' && typeof payload.sub === 'string' ? { ...payload, sub: payload.sub } : null;
  } catch {
    return null;
  }
}

/**
 * Un jeton neuf quand celui-ci a passé la moitié de sa durée, sinon `null`.
 *
 * L'échéance courait depuis la création du compte : un joueur quotidien perdait
 * tout au bout d'un an, le jour anniversaire. Avec la moitié de la durée pour
 * seuil, il suffit d'ouvrir le jeu une fois tous les six mois pour ne jamais
 * l'atteindre — et l'on ne signe pas un jeton à chaque ouverture.
 *
 * L'ancien reste valable jusqu'à sa propre échéance : un autre onglet, ou la
 * réponse perdue d'un réseau qui lâche, ne doit coûter son compte à personne.
 */
export function renewedToken(token: string, after = 0): string | null {
  const claims = readToken(token);
  if (!claims?.iat || !claims.exp) return null;
  const halfway = claims.iat + (claims.exp - claims.iat) / 2;
  return Date.now() / 1000 > halfway ? signToken(claims.sub, after, { heldUntil: claims.heldUntil }) : null;
}
