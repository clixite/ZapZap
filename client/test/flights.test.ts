import {
  applyAction,
  botMove,
  cardFromId,
  cardId,
  createGame,
  type GameAction,
  type GameState,
  type GameView,
  type TransientEvent,
} from '@zapzap/shared';
import { describe, expect, it } from 'vitest';
import { viewFor } from '../../server/src/sockets/views';
import { flightOf, flightsBetween, sameRound, type Flight } from '../src/components/flights';
import { applyPending } from '../src/store/optimistic';

/**
 * Une carte ne change pas de place sans qu'on la voie partir — et aucune carte
 * tirée du talon par un autre ne se laisse voir.
 */

const IDS = ['u_a', 'u_b', 'u_c'];
interface Step { before: GameState; action: GameAction; after: GameState }

/** Une partie entière jouée par les robots, coup par coup. */
function play(seed: string): Step[] {
  let state = createGame('ABCD', seed, 1, { id: IDS[0], pseudo: 'A', avatar: '⚡', photo: null });
  const steps: Step[] = [];
  const act = (action: GameAction) => {
    const result = applyAction(state, action);
    if (!result.ok) throw new Error(result.error);
    steps.push({ before: state, action, after: result.state });
    state = result.state;
  };
  for (const id of IDS.slice(1)) act({ type: 'ADD_PLAYER', player: { id, pseudo: id, avatar: '⚡', photo: null } });
  act({ type: 'START_GAME', playerId: IDS[0] });
  while (state.phase !== 'game-over') {
    if (steps.length > 5000) throw new Error('la partie ne finit pas');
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
  return steps;
}

const wire = (state: GameState, id: string) => JSON.parse(JSON.stringify(viewFor(state, id))) as GameView;
/** Ce que le serveur annonce d'une pioche : la carte seulement si elle était sur la défausse. */
const drawEvent = (step: Step): TransientEvent | null => {
  if (step.action.type !== 'DRAW') return null;
  const { playerId, from } = step.action;
  return from.source === 'stock'
    ? { type: 'drew-stock', playerId }
    : { type: 'drew-discard', playerId, card: cardFromId(from.cardId) };
};
const steps = play('vol');
const visible = (view: GameView) =>
  new Set(
    [view.round!.myHand, view.round!.lastDiscard?.combo.cards ?? [], view.round!.pendingDiscard?.combo.cards ?? []]
      .flat()
      .map(cardId),
  );

describe('le trajet des cartes, sur une partie entière', () => {
  it('fait partir chaque carte de l’endroit où on l’a vue, et l’amène où elle est', () => {
    let seen = 0;
    for (const { before, after } of steps) {
      for (const id of IDS) {
        const [a, b] = [wire(before, id), wire(after, id)];
        const flights = flightsBetween(a, b);
        if (!sameRound(a, b)) {
          expect(flights).toEqual([]);
          continue;
        }
        const [was, is] = [visible(a), visible(b)];
        for (const { card, from, to } of flights) {
          // Une origine inconnue n'est permise que pour une carte jamais vue.
          expect(was.has(card!)).toBe(from !== 'stock' && !from.startsWith('seat:'));
          expect(is.has(card!)).toBe(to !== null);
        }
        const moved = new Set(flights.map((f) => f.card));
        for (const card of is) if (!was.has(card)) expect(moved.has(card)).toBe(true);
        seen += flights.length;
      }
    }
    expect(seen).toBeGreaterThan(100);
  });

  it('ne donne que le dos d’une carte tirée du talon par un autre', () => {
    let backs = 0;
    for (const step of steps) {
      const event = drawEvent(step);
      if (!event || step.action.type !== 'DRAW') continue;
      const actor = step.action.playerId;
      const hidden = step.after.round!.hands[actor].map(cardId);
      for (const id of IDS.filter((x) => x !== actor)) {
        const [a, b] = [wire(step.before, id), wire(step.after, id)];
        const all: (Flight | null)[] = [flightOf(event, id), ...flightsBetween(a, b)];
        if (event.type === 'drew-stock') {
          expect(all[0]).toEqual({ card: null, from: 'stock', to: `seat:${actor}` });
          expect(all.filter((f) => f?.card && hidden.includes(f.card))).toEqual([]);
          backs++;
        } else {
          expect(all[0]).toEqual({ card: expect.any(String), from: 'pile', to: `seat:${actor}` });
          expect(visible(a).has(all[0]!.card!)).toBe(true);
        }
      }
      // Moi, je vois ma carte arriver dans ma main : l'événement n'a rien à ajouter.
      expect(flightOf(event, actor)).toBeNull();
    }
    expect(backs).toBeGreaterThan(20);
  });
});

describe('mes coups, avant la réponse du serveur', () => {
  const mine = (type: GameAction['type'], source?: string) => {
    const step = steps.find(
      ({ before, action }) =>
        action.type === type &&
        'playerId' in action &&
        (source === undefined || (action.type === 'DRAW' && action.from.source === source)) &&
        before.round!.lastDiscard !== null,
    )!;
    const id = (step.action as { playerId: string }).playerId;
    return { step, before: wire(step.before, id), after: wire(step.after, id) };
  };

  it('part au toucher, et ne repart pas quand le serveur confirme', () => {
    const { step, before, after } = mine('DISCARD');
    const { cardIds } = step.action as { cardIds: string[] };
    const shown = applyPending(before, { kind: 'discard', cardIds });
    expect(flightsBetween(before, shown)).toEqual(cardIds.map((card) => ({ card, from: 'hand', to: `pose:${before.you}` })));
    expect(flightsBetween(shown, after)).toEqual([]);
    // Refusé : la carte revient d'où elle est partie, au lieu de réapparaître.
    expect(flightsBetween(shown, before).map((f) => [f.from, f.to])).toEqual(cardIds.map(() => [`pose:${before.you}`, 'hand']));
  });

  it('prend sur la défausse la carte touchée, sans la montrer à deux endroits', () => {
    const { step, before, after } = mine('DRAW', 'discard');
    const taken = (step.action as { from: { cardId: string } }).from.cardId;
    const shown = applyPending(before, { kind: 'draw', from: 'discard', cardId: taken });
    expect(flightsBetween(before, shown)).toEqual([{ card: taken, from: 'pile', to: 'hand' }]);
    expect(flightsBetween(shown, after).some((f) => f.card === taken)).toBe(false);
  });
});
