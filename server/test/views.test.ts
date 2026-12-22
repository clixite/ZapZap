import { describe, expect, it } from 'vitest';
import {
  applyAction,
  botMove,
  cardId,
  createGame,
  type Card,
  type GameAction,
  type GameState,
  type GameView,
  type ZapVariants,
} from '@zapzap/shared';
import { viewFor } from '../src/sockets/views';

/**
 * Ce qui sort du serveur, au champ près.
 *
 * TypeScript ne garde pas cette porte : recopier l'état avec `...reste` laisse
 * passer un champ de trop sans une erreur, puisqu'un objet a le droit d'en avoir
 * plus que son type n'en annonce. C'est ainsi que le journal de manche est resté
 * dans chaque vue alors que `RoundView` l'excluait. On compare donc la liste
 * **exacte** : ajouter un champ à l'état ne le publie pas, il faut venir
 * l'écrire ici — et se demander si un adversaire a le droit de le lire.
 */

const VIEW_KEYS = [
  'code',
  'createdAt',
  'expelsAt',
  'hostId',
  'maxPlayers',
  'pace',
  'phase',
  'players',
  'round',
  'roundIndex',
  'turnDeadline',
  'variants',
  'visibility',
  'you',
];

const ROUND_KEYS = [
  'canZap',
  'currentSeat',
  'dealChoices',
  'dealerSeat',
  'discardPileCount',
  'drawOptions',
  'handCounts',
  'handSize',
  'lastDiscard',
  'legalCombos',
  'myHand',
  'pendingDiscard',
  'revealedHands',
  'roundIndex',
  'roundScores',
  'stockCount',
  'turnStep',
  'turnsPlayed',
  'zapCall',
];

const IDS = ['u_a', 'u_b', 'u_c', 'u_d'];

/** Tous les états d'une partie entière, jouée par les robots jusqu'à son terme. */
function* wholeGame(seed: string, variants: Partial<ZapVariants> = {}): Generator<GameState> {
  let state = createGame('ABCD', seed, 1, { id: IDS[0], pseudo: 'A', avatar: '⚡', photo: null });
  const act = (action: GameAction) => {
    const result = applyAction(state, action);
    if (!result.ok) throw new Error(result.error);
    state = result.state;
  };
  for (const id of IDS.slice(1)) act({ type: 'ADD_PLAYER', player: { id, pseudo: id, avatar: '⚡', photo: null } });
  act({ type: 'SET_VARIANTS', playerId: IDS[0], variants: { ...state.variants, jokers: true, ...variants } });
  yield state;
  act({ type: 'START_GAME', playerId: IDS[0] });

  for (let guard = 0; state.phase !== 'game-over'; guard++) {
    if (guard > 20_000) throw new Error('la partie ne finit pas');
    yield state;
    if (state.phase === 'round-scoring') {
      act({ type: 'NEXT_ROUND', playerId: IDS[0] });
      continue;
    }
    const seat = state.phase === 'dealing' ? state.round!.dealerSeat : state.round!.currentSeat;
    const playerId = state.players.find((p) => p.seat === seat)!.id;
    const move = botMove(state, playerId, { announce: true })!;
    if (move.kind === 'deal') act({ type: 'DEAL', playerId, handSize: move.handSize });
    else if (move.kind === 'zap') act({ type: 'CALL_ZAP', playerId });
    else if (move.kind === 'discard') act({ type: 'DISCARD', playerId, cardIds: move.cardIds });
    else act({ type: 'DRAW', playerId, from: move.from });
  }
  yield state;
}

/** Toutes les cartes qu'un joueur peut lire dans ce qu'on lui envoie, où qu'elles soient. */
function cardsIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) cardsIn(item, found);
  else if (value && typeof value === 'object') {
    if ('suit' in value && 'rank' in value) found.add(cardId(value as Card));
    else for (const item of Object.values(value)) cardsIn(item, found);
  }
  return found;
}

describe('la vue d’un joueur', () => {
  it('porte exactement les champs prévus, à chaque instant d’une partie', () => {
    const phases = new Set<string>();
    for (const state of wholeGame('champs')) {
      phases.add(state.phase);
      for (const id of IDS) {
        const view = JSON.parse(JSON.stringify(viewFor(state, id))) as GameView;
        expect(Object.keys(view).sort()).toEqual(VIEW_KEYS);
        if (view.round) expect(Object.keys(view.round).sort()).toEqual(ROUND_KEYS);
      }
    }
    expect([...phases].sort()).toEqual(['dealing', 'game-over', 'lobby', 'playing', 'round-scoring']);
  });

  it('donne l’heure du serveur avec une échéance, et seulement avec elle', () => {
    const [state] = wholeGame('heure');
    const timed = JSON.parse(JSON.stringify(viewFor(state, IDS[0], Date.now() + 45_000))) as GameView;
    expect(Object.keys(timed).sort()).toEqual([...VIEW_KEYS, 'serverTime'].sort());
    expect(Math.abs(timed.serverTime! - Date.now())).toBeLessThan(1_000);
  });

  it('ne montre jamais une carte que le joueur n’a pas le droit de connaître', () => {
    for (const state of wholeGame('triche')) {
      const { round } = state;
      if (!round || state.phase === 'round-scoring' || state.phase === 'game-over') continue;
      for (const id of IDS) {
        const wire = JSON.stringify(viewFor(state, id));
        expect(wire).not.toContain(state.seed);
        const allowed = cardsIn([round.hands[id] ?? [], round.lastDiscard, round.pendingDiscard]);
        const seen = cardsIn(JSON.parse(wire) as GameView);
        expect([...seen].filter((card) => !allowed.has(card))).toEqual([]);
      }
    }
  });

  it('annonce les cartes prenables dans la défausse, exactement celles que le moteur accepte', () => {
    for (const pickMiddle of [true, false]) {
      let middle = 0;
      for (const state of wholeGame('prenables', { sameSuitRuns: false, minRun: 2, pickMiddle })) {
        const { round } = state;
        if (state.phase !== 'playing' || round!.turnStep !== 'draw') continue;
        const { lastDiscard, pendingDiscard, currentSeat } = round!;
        const playerId = state.players.find((p) => p.seat === currentSeat)!.id;
        const accepted = [lastDiscard, pendingDiscard]
          .flatMap((pose) => pose?.combo.cards ?? [])
          .map(cardId)
          .filter((id) => applyAction(state, { type: 'DRAW', playerId, from: { source: 'discard', cardId: id } }).ok);
        const offered = viewFor(state, playerId).round!.drawOptions!.map((option) => option.cardId);
        expect([...offered].sort()).toEqual(accepted.sort());
        if (lastDiscard?.combo.kind === 'run') middle += Math.max(0, offered.length - 2);
        for (const id of IDS) if (id !== playerId) expect(viewFor(state, id).round!.drawOptions).toBeNull();
      }
      if (pickMiddle) expect(middle).toBeGreaterThan(0);
      else expect(middle).toBe(0);
    }
  });

  it('montre les cartes prenables d’une suite à ses deux bouts, toutes enseignes mêlées', () => {
    let mixed = 0;
    for (const state of wholeGame('bouts', { sameSuitRuns: false, minRun: 2 })) {
      const seat = state.round?.currentSeat;
      const { round } = viewFor(state, state.players.find((p) => p.seat === seat)?.id ?? IDS[0]);
      if (!round?.drawOptions || round.lastDiscard?.combo.kind !== 'run') continue;
      const shown = round.lastDiscard.combo.cards;
      if (new Set(shown.map((card) => card.suit)).size > 1) mixed++;
      expect(round.drawOptions.map((option) => option.card)).toEqual([shown[0], shown.at(-1)]);
    }
    expect(mixed).toBeGreaterThan(10);
  });
});
