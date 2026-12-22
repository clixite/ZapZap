import { z } from 'zod';
import { orderedCombo, type GameState } from '@zapzap/shared';

/**
 * Le format des parties enregistrées.
 *
 * Une partie asynchrone vit des jours : elle est souvent relue par une version
 * du serveur plus récente que celle qui l'a écrite. Le numéro dit laquelle — à
 * augmenter quand `GameState` change de forme, en ajoutant ici de quoi relire
 * le précédent.
 *
 *  1. sans numéro : la photo de chaque joueur est l'image elle-même ;
 *  2. la photo est une adresse. Le gestionnaire la reprend du compte dans les
 *     deux cas, il n'y a donc rien à convertir.
 *
 * Il est posé à côté des champs de l'état et non autour : une version
 * antérieure, si l'on doit y revenir, relit la partie sans rien remarquer.
 */
const VERSION = 2;

/**
 * Ce sans quoi une table ne peut ni reprendre ni s'afficher — et rien de plus.
 *
 * Le schéma vérifie, il ne transforme pas : un champ ajouté depuis, ou retiré,
 * ne doit pas coûter leur partie à des joueurs.
 */
const cards = z.array(z.unknown());
const shape = z
  .object({
    code: z.string(),
    hostId: z.string(),
    phase: z.enum(['lobby', 'dealing', 'playing', 'round-scoring', 'game-over']),
    players: z.array(z.object({ id: z.string(), pseudo: z.string(), seat: z.number(), totalScore: z.number() })),
    variants: z.object({ zapThreshold: z.number(), minRun: z.number() }),
    round: z
      .object({
        dealerSeat: z.number(),
        currentSeat: z.number(),
        turnStep: z.enum(['discard', 'draw']),
        hands: z.record(z.string(), cards),
        stock: cards,
        discardPile: cards,
        log: cards,
      })
      .nullable(),
  })
  .refine((state) => state.round !== null || state.phase === 'lobby' || state.phase === 'game-over', {
    path: ['round'],
    message: 'partie en cours sans manche',
  });

export function encodeState(state: GameState): string {
  return JSON.stringify({ version: VERSION, ...state });
}

/** Relit une partie enregistrée. Lève, en disant pourquoi, si elle n'est pas lisible. */
export function decodeState(text: string): GameState {
  const { version = 1, ...state } = JSON.parse(text) as GameState & { version?: number };
  if (version > VERSION) throw new Error(`format ${version}, ce serveur ne lit que jusqu’au ${VERSION}`);
  const checked = shape.safeParse(state);
  if (!checked.success) {
    const [issue] = checked.error.issues;
    throw new Error(`${issue.path.join('.')} : ${issue.message}`);
  }
  // Une suite « toutes couleurs » s'enregistrait par enseigne : on la remet par
  // rang. La forme est la même, le numéro aussi : une version antérieure lit les deux.
  for (const slot of [state.round?.lastDiscard, state.round?.pendingDiscard]) {
    if (slot) slot.combo = orderedCombo(slot.combo);
  }
  return state;
}
