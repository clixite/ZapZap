import { deadlineMessage } from '../push/messages';
import type { PushService } from '../push/push';
import type { Room } from './Room';

/**
 * Prévient celui qu'on attend qu'il va être exclu, sur chacun de ses appareils.
 *
 * Vrai quand c'est réglé : le message est parti, ou il n'y a aucun appareil à
 * joindre. Faux si un autre appel vient de sonner ou si l'envoi a échoué — la
 * table redemandera au balayage suivant. C'est pourquoi on ne confie pas de
 * rappel au service de push : il n'en garde qu'un par joueur, en mémoire, et
 * celui-ci ne doit se perdre ni pour une autre table ni au redémarrage.
 */
export async function warnExpulsion(
  push: Pick<PushService, 'notify' | 'hasSubscription'>,
  { code }: Pick<Room, 'code'>,
  playerId: string,
  leftMs: number,
): Promise<boolean> {
  const sent = await push.notify(playerId, (locale) => deadlineMessage(locale, code, leftMs));
  return sent > 0 || !push.hasSubscription(playerId);
}
