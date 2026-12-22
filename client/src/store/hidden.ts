import { create } from 'zustand';
import { forgetHistory } from '../api';
import { request, type Reply } from '../socket';

/**
 * Ceux que ce compte a masqués, du plus ancien au plus récent.
 *
 * La liste vit sur le serveur, avec le compte : elle suit un changement de
 * téléphone. Elle arrive à chaque connexion, avant toute vue de partie.
 */
export const useHidden = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));

export const hiddenReceived = ({ ids }: { ids: string[] }): void => useHidden.setState({ ids: new Set(ids) });

/** Masquer quelqu'un avec qui l'on est à table. */
export const hidePlayer = (code: string, playerId: string): Promise<Reply> =>
  change('player:hide', { code, playerId }, (ids) => [...ids, playerId]);

/** Le démasquer, d'où que l'on soit. */
export const unhidePlayer = (playerId: string): Promise<Reply> =>
  change('player:unhide', { playerId }, (ids) => ids.filter((id) => id !== playerId));

async function change(
  event: 'player:hide' | 'player:unhide',
  payload: object,
  next: (ids: string[]) => string[],
): Promise<Reply> {
  const reply = await request(event, payload);
  if (reply.ok) {
    hiddenReceived({ ids: next([...useHidden.getState().ids]) });
    // Gardé sur l'appareil, l'historique porterait encore les noms d'avant.
    forgetHistory();
  }
  return reply;
}
