import type { Compose, PushService } from '../push/push';
import { turnMessage } from '../push/messages';
import type { Room } from './Room';

/**
 * « C'est à toi » — le message qui fait vivre le mode asynchrone.
 *
 * Court et sans détail de jeu : une notification s'affiche sur un écran
 * verrouillé, parfois devant quelqu'un d'autre. Le code de la table suffit à
 * savoir laquelle rouvrir, la main du joueur ne regarde personne.
 */
export async function notifyTurn(
  push: Pick<PushService, 'notify'>,
  { state: { code, players } }: Pick<Room, 'state'>,
  playerId: string,
  awaiting: (playerId: string) => Compose | null,
): Promise<void> {
  await push.notify(
    playerId,
    (locale) => turnMessage(locale, code, players.length - 1),
    () => awaiting(playerId),
  );
}
