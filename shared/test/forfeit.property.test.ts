import { describe, expect, it } from 'vitest';
import { cardId } from '../src/cards';
import { readRoundMemory } from '../src/memory';
import type { Card, RoundEvent } from '../src/types';
import { playGame, sampleGames } from './parties';

/**
 * Quelqu'un quitte la table en pleine manche.
 *
 * Sa main est enterrée sans être montrée. Des cartes qu'on l'avait vu ramasser,
 * la table sait qu'elles sont tombées avec lui ; des autres, elle ne sait rien,
 * et rien ne doit le lui dire.
 */
const ids = (cards: readonly Card[]) => cards.map(cardId);
const text = (cards: Iterable<string>) => [...cards].sort().join(' ');

const withDepartures = () => sampleGames(15, 'départs', { forfeit: 0.012 });

describe('un départ en cours de manche', () => {
  it('ne laisse aucune carte au partant, et enterre celles qu’on lui connaissait', () => {
    let seenLeaving = 0;
    let duringOwnTurn = 0;
    let afterPosing = 0;
    for (const options of withDepartures()) {
      /** Ce que la table connaît de chacun, tenu sans passer par le journal. */
      let known = new Map<string, Set<string>>();
      /** Enterrées avec un partant sans avoir été vues : le journal les ignore. */
      let unseen = new Set<string>();

      for (const { before, action, after } of playGame(options)) {
        const of = (id: string) => known.get(id) ?? known.set(id, new Set()).get(id)!;
        if (action.type === 'DEAL') [known, unseen] = [new Map(), new Set()];
        if (action.type === 'DISCARD') action.cardIds.forEach((id) => of(action.playerId).delete(id));
        if (action.type === 'DRAW' && action.from.source === 'discard') of(action.playerId).add(action.from.cardId);
        if (action.type === 'FORFEIT' && before.phase === 'playing') {
          const round = before.round!;
          const visible = of(action.playerId);
          ids(round.hands[action.playerId]).forEach((id) => visible.has(id) || unseen.add(id));
          seenLeaving += visible.size;
          known.delete(action.playerId);
          if (before.players.find((p) => p.id === action.playerId)!.seat === round.currentSeat) duringOwnTurn++;
          if (round.pendingDiscard?.playerId === action.playerId) afterPosing++;
        }
        if (after.phase !== 'playing') continue;

        const round = after.round!;
        if (action.type === 'DRAW' && round.log.at(-2)?.type === 'reshuffle') unseen.clear();
        const memory = readRoundMemory(round.log);
        expect(text(ids(memory.dead))).toBe(text(ids(round.discardPile).filter((id) => !unseen.has(id))));
        const held = Object.entries(memory.held).map(([id, cards]) => `${id}: ${text(ids(cards))}`);
        const expected = [...known].filter(([, cards]) => cards.size > 0).map(([id, cards]) => `${id}: ${text(cards)}`);
        expect(held.sort()).toEqual(expected.sort());
      }
    }
    // Les trois cas où la mémoire se trompait doivent avoir été traversés.
    expect(seenLeaving).toBeGreaterThan(5);
    expect(duringOwnTurn).toBeGreaterThan(5);
    expect(afterPosing).toBeGreaterThan(2);
  });

  it('se lit dans le journal sans un mot de ses cartes', () => {
    let left = 0;
    for (const options of withDepartures()) {
      for (const { before, action, after } of playGame(options)) {
        if (action.type !== 'FORFEIT' || before.phase !== 'playing' || after.phase !== 'playing') continue;
        left++;
        const { currentSeat, log } = before.round!;
        const seat = before.players.find((p) => p.id === action.playerId)!.seat;
        expect(after.round!.log.slice(log.length)).toEqual([
          { type: 'forfeit', playerId: action.playerId, endedTurn: seat === currentSeat },
        ]);
      }
    }
    expect(left).toBeGreaterThan(5);
  });
});

describe('une manche enregistrée avant que les départs soient notés', () => {
  it('se relit, sans rien annoncer d’enterré qui ne le soit pas', () => {
    let departures = 0;
    for (const options of withDepartures()) {
      for (const { after } of playGame(options)) {
        if (after.phase !== 'playing') continue;
        const { log, discardPile } = after.round!;
        const old = log.filter((event: RoundEvent) => event.type !== 'forfeit');
        // Après un remélange, un journal qui tait un départ ne permet plus de trancher.
        if (old.length === log.length || log.some((event) => event.type === 'reshuffle')) continue;
        departures++;
        const buried = new Set(ids(discardPile));
        expect(ids(readRoundMemory(old).dead).filter((id) => !buried.has(id))).toEqual([]);
      }
    }
    expect(departures).toBeGreaterThan(50);
  });
});
