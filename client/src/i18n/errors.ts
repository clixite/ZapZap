import type { ErrorCode, RoomClosedCode } from '@zapzap/shared';
import { dayAndTime } from './dayAndTime';
import { locale, t, type Messages } from './index';

/** Un code du protocole, ou l'un de ceux que le client fabrique lui-même. */
export type ErrorKey = ErrorCode | keyof Messages['errors'];

/**
 * La phrase d'une erreur, dans la langue du joueur.
 *
 * Le seul chemin d'un code vers l'écran. Le serveur est parfois plus récent que
 * ce client — un onglet resté ouvert, un service worker en retard : un code
 * inconnu donne une phrase générique, jamais un vide ni le code brut.
 *
 * L'affectation à `Record` est un garde-fou de compilation : ajouter un code au
 * protocole sans le traduire ne compile pas. Un seul se dit avec une date, celle
 * que le serveur joint au refus.
 */
export function errorText(code: ErrorKey, until?: number): string {
  const { errors, session } = t();
  if (code === 'OPEN_TABLES_PAUSED' && until) return session.openTablesPaused(dayAndTime(until, locale()));
  const known: Record<Exclude<ErrorCode, 'OPEN_TABLES_PAUSED'>, string> = errors;
  return Object.hasOwn(known, code) ? known[code as keyof typeof known] : session.unknownError;
}

/**
 * Pourquoi l'on n'est plus à cette table.
 *
 * Un serveur qui n'envoie pas de code n'a qu'une raison d'écrire : l'hôte a
 * retiré ce joueur.
 */
export function roomClosedText(code: RoomClosedCode | undefined, until?: number): string {
  const { session, errors } = t();
  if (code === 'PAUSED') return errorText('OPEN_TABLES_PAUSED', until);
  if (code === 'EXPELLED') return errors.EXPELLED;
  return code === 'CLOSED' ? session.closed : session.removed;
}
