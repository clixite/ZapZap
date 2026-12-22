import type { ErrorCode, RoomClosedCode } from '@zapzap/shared';
import { t, type Messages } from './index';

/** Un code du protocole, ou l'un de ceux que le client fabrique lui-même. */
export type ErrorKey = ErrorCode | keyof Messages['errors'];

/**
 * La phrase d'une erreur, dans la langue du joueur.
 *
 * Le seul chemin d'un code vers l'écran. Le serveur est parfois plus récent que
 * ce client — un onglet resté ouvert, un service worker en retard : un code
 * inconnu donne une phrase générique, jamais un vide ni le code brut.
 *
 * L'affectation à `Record<ErrorCode, string>` est un garde-fou de compilation :
 * ajouter un code au protocole sans le traduire ne compile pas.
 */
export function errorText(code: ErrorKey): string {
  const { errors, session } = t();
  const known: Record<ErrorCode, string> = errors;
  return Object.hasOwn(known, code) ? known[code as ErrorCode] : session.unknownError;
}

/**
 * Pourquoi l'on n'est plus à cette table.
 *
 * Un serveur qui n'envoie pas de code n'a qu'une raison d'écrire : l'hôte a
 * retiré ce joueur.
 */
export function roomClosedText(code: RoomClosedCode | undefined): string {
  const { session, errors } = t();
  if (code === 'EXPELLED') return errors.EXPELLED;
  return code === 'CLOSED' ? session.closed : session.removed;
}
