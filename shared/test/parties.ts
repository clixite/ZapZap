import { botMove } from '../src/bot';
import { cardId, handValue, hashSeed, mulberry32 } from '../src/cards';
import { findCombos, pickableFrom } from '../src/combos';
import { activePlayers, applyAction, createGame, type GameAction } from '../src/engine';
import { DEAL_CHOICES, DEFAULT_VARIANTS, comboOptions, dealFits, type ZapVariants } from '../src/rules';
import type { GameState } from '../src/types';

/**
 * Des parties entières, jouées par le vrai moteur.
 *
 * Un état ou un journal écrit à la main ne contient que ce que son auteur avait
 * en tête : c'est ainsi qu'un défaut du moteur a traversé des tests qui
 * passaient tous. Ici, chaque état vérifié est sorti de `applyAction`.
 */
export interface Step {
  before: GameState;
  action: GameAction;
  after: GameState;
}

export interface PartieOptions {
  seed: string;
  players: number;
  variants?: Partial<ZapVariants>;
  /** Part des coups joués par le robot ; le reste est tiré parmi les coups légaux. */
  bot?: number;
  /** Probabilité qu'un joueur quitte la table à un moment donné. */
  forfeit?: number;
  /** Appliqué à l'état entre deux coups, par exemple un passage par la base. */
  between?: (state: GameState) => GameState;
}

export function ok(state: GameState, action: GameAction): GameState {
  const res = applyAction(state, action);
  if (!res.ok) throw new Error(`Action ${action.type} refusée : ${res.error}`);
  return res.state;
}

export function* playGame(options: PartieOptions): Generator<Step> {
  const { seed, players, variants = {}, bot = 0.5, forfeit = 0, between = (s) => s } = options;
  // Le hasard des décisions, distinct de celui du battage.
  const rand = mulberry32(hashSeed(`décisions:${seed}`));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];

  let state = createGame('TEST', seed, 0, { id: 'p0', pseudo: 'p0', avatar: '⚡' });
  for (let i = 1; i < players; i++) {
    state = ok(state, { type: 'ADD_PLAYER', player: { id: `p${i}`, pseudo: `p${i}`, avatar: '⚡' } });
  }
  state = ok(state, { type: 'SET_VARIANTS', playerId: 'p0', variants: { ...DEFAULT_VARIANTS, ...variants } });
  state = ok(state, { type: 'START_GAME', playerId: 'p0' });

  const decide = (): GameAction => {
    if (state.phase === 'round-scoring') return { type: 'NEXT_ROUND', playerId: state.hostId };
    const round = state.round!;
    const seat = state.phase === 'dealing' ? round.dealerSeat : round.currentSeat;
    const { id } = state.players.find((p) => p.seat === seat)!;
    if (forfeit > 0 && rand() < forfeit) return { type: 'FORFEIT', playerId: pick(activePlayers(state)).id };

    if (rand() < bot) {
      const move = botMove(state, id)!;
      if (move.kind === 'deal') return { type: 'DEAL', playerId: id, handSize: move.handSize };
      if (move.kind === 'zap') return { type: 'CALL_ZAP', playerId: id };
      if (move.kind === 'discard') return { type: 'DISCARD', playerId: id, cardIds: move.cardIds };
      return { type: 'DRAW', playerId: id, from: move.from };
    }

    if (state.phase === 'dealing') {
      const deckSize = state.variants.jokers ? 54 : 52;
      const sizes = DEAL_CHOICES.filter((n) => dealFits(activePlayers(state).length, n, deckSize));
      return { type: 'DEAL', playerId: id, handSize: pick(sizes) };
    }
    const hand = round.hands[id];
    if (round.turnStep === 'discard') {
      if (handValue(hand) <= state.variants.zapThreshold && rand() < 0.4) return { type: 'CALL_ZAP', playerId: id };
      const combo = pick(findCombos(hand, comboOptions(state.variants)));
      return { type: 'DISCARD', playerId: id, cardIds: combo.cards.map(cardId) };
    }
    const takeable = round.lastDiscard ? pickableFrom(round.lastDiscard.combo, comboOptions(state.variants)) : [];
    const blind = round.stock.length + round.discardPile.length > 0;
    if (takeable.length > 0 && (!blind || rand() < 0.5)) {
      return { type: 'DRAW', playerId: id, from: { source: 'discard', cardId: cardId(pick(takeable)) } };
    }
    return { type: 'DRAW', playerId: id, from: { source: 'stock' } };
  };

  for (let n = 0; state.phase !== 'game-over'; n++) {
    if (n > 60_000) throw new Error(`Partie ${seed} non terminée`);
    const before = between(state);
    state = before;
    const action = decide();
    state = ok(before, action);
    yield { before, action, after: state };
  }
}

/** Un échantillon qui croise les tailles de table et tous les réglages du jeu. */
export function sampleGames(count: number, prefix: string, extra: Partial<PartieOptions> = {}): PartieOptions[] {
  return Array.from({ length: count }, (_, i) => ({
    seed: `${prefix}-${i}`,
    players: 2 + (i % 5),
    variants: {
      zapThreshold: i % 2 === 0 ? 5 : 7,
      minRun: i % 3 === 0 ? 2 : 3,
      sameSuitRuns: i % 4 < 2,
      rebound: i % 7 !== 0,
      jokers: i % 3 === 1,
      // Une moitié des parties avec, quel que soit le réglage des suites.
      pickMiddle: i % 8 < 4,
    },
    ...extra,
  }));
}
