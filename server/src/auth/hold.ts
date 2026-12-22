import type { Request, Response } from 'express';
import type { PublicUser } from '@zapzap/shared';
import type { UsersRepo } from '../db/users.repo';
import { bearerToken, requireUser } from './bearer';
import { readToken } from './tokens';

/**
 * L'appareil entré par un code recopié attend trois jours avant de pouvoir
 * couper les autres du compte.
 *
 * « Donne-moi le code de ton profil » se demande très bien autour d'une table. Il
 * suffisait ensuite d'appuyer le premier sur « Déconnecter les autres », de
 * rattacher sa propre adresse ou de supprimer le compte pour le prendre à son
 * joueur, sans recours. L'attente lui laisse le temps de voir l'avis et de fermer
 * lui-même cet appareil. Elle ne gêne guère un joueur honnête : un code vit dix
 * minutes, l'appareil qui l'a affiché était donc en main à l'instant.
 *
 * **La date voyage avec la clé**, dans le jeton signé et dans le billet de
 * reprise. Tout ce qui délivre un jeton à partir d'un autre la recopie ; un code
 * en repose toujours une neuve. Un jeton sans date n'attend rien : ceux d'avant,
 * et ceux qu'ouvre un lien envoyé par e-mail, qui prouve l'adresse.
 *
 * **Elle ne fait qu'expirer.** Rien ne vérifie qu'il reste un appareil capable
 * d'agir tout de suite : l'ancien téléphone a pu être réinitialisé dans l'heure, et
 * le serveur ne peut pas le savoir. Tous les appareils restants sont alors entrés
 * par un code, et chacun retrouve ces gestes à sa propre date. Trois jours sans
 * pouvoir supprimer son compte valent mieux qu'une exception, dont un voleur se
 * servirait : c'est exactement ce qu'il dirait.
 */
export const HOLD_MS = 3 * 24 * 60 * 60_000;

/** La date, tant qu'elle n'est pas passée. En millisecondes, comme dans la base. */
export const stillHeld = (until: number | null | undefined): number | undefined =>
  until && until > Date.now() ? until : undefined;

export const heldUntil = (req: Request): number | undefined => stillHeld(readToken(bearerToken(req))?.heldUntil);

/** Le refus dit jusqu'à quand : l'écran l'affiche au lieu du bouton. */
export function refuseHeld(res: Response, until: number): void {
  res.status(403).json({ error: 'CODE_DEVICE', until });
}

/** Comme `requireUser`, pour les gestes qui coupent les autres appareils du compte, ou en emportent une copie. */
export function requireSettledUser(req: Request, res: Response, users: UsersRepo): PublicUser | null {
  const user = requireUser(req, res, users);
  const until = user && heldUntil(req);
  if (!until) return user;
  refuseHeld(res, until);
  return null;
}
