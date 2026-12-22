import type { Request, Response } from 'express';
import type { PublicUser } from '@zapzap/shared';
import type { UsersRepo } from '../db/users.repo';
import { readToken } from './tokens';

/**
 * Qui présente ce jeton.
 *
 * La signature ne suffit pas : le compte a pu disparaître, ou le joueur
 * déconnecter ses autres appareils. Tout ce qui agit en son nom passe par ici,
 * ou par `openedBy` pour la connexion temps réel.
 */

export function bearerToken(req: Request): string {
  const header = req.header('authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

/** Le joueur, ou `null` : pour les routes où il est facultatif. */
export function bearerUser(req: Request, users: UsersRepo): PublicUser | null {
  const opened = users.openedBy(readToken(bearerToken(req)));
  return opened === 'signed-out' ? null : opened;
}

/**
 * Le joueur, ou `null` et le refus est déjà parti.
 *
 * `signedOut` dit à l'appareil pourquoi il perd le compte. Les clients d'avant
 * ne lisent que le code, inchangé, et repartent de l'inscription.
 */
export function requireUser(req: Request, res: Response, users: UsersRepo): PublicUser | null {
  const opened = users.openedBy(readToken(bearerToken(req)));
  if (opened !== null && opened !== 'signed-out') return opened;
  res.status(401).json({ error: 'INVALID_TOKEN', ...(opened === 'signed-out' && { signedOut: true }) });
  return null;
}
