import { describe, expect, it } from 'vitest';
import { cardFromId, type Card, type Combo, type GameView, type RoundView } from '@zapzap/shared';
import { applyPending, displayedHandValue } from '../src/store/optimistic';

/**
 * Le coup montré avant d'être confirmé.
 *
 * Deux exigences : ce que l'écran affiche ressemble à ce que le serveur va
 * répondre, et la vue du serveur n'est jamais touchée — c'est à elle qu'on
 * revient si le coup est refusé.
 */

const S1: Card = { suit: 'S', rank: 1 };
const H7: Card = { suit: 'H', rank: 7 };
const D7: Card = { suit: 'D', rank: 7 };
const C9: Card = { suit: 'C', rank: 9 };

function viewWith(round: Partial<RoundView>): GameView {
  return {
    code: 'ABCD',
    you: 'moi',
    phase: 'playing',
    round: {
      myHand: [S1, H7, D7],
      handCounts: { moi: 3, lui: 5 },
      stockCount: 20,
      turnStep: 'discard',
      pendingDiscard: null,
      lastDiscard: { playerId: 'lui', combo: { kind: 'single', cards: [C9] } },
      legalCombos: [{ kind: 'set', cards: [H7, D7] }],
      drawOptions: null,
      canZap: true,
      ...round,
    },
  } as unknown as GameView;
}

/** Applique le coup sur une vue figée : l'écrire ferait lever une exception. */
function show(view: GameView, pending: Parameters<typeof applyPending>[1]): RoundView {
  const freeze = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  };
  freeze(view);
  return applyPending(view, pending).round!;
}

describe('rien en vol', () => {
  it('rend la vue du serveur telle quelle', () => {
    const view = viewWith({});
    expect(applyPending(view, null)).toBe(view);
  });

  it('et ne s’invente pas de manche au salon', () => {
    const lobby = { ...viewWith({}), round: null };
    expect(applyPending(lobby, { kind: 'zap' })).toBe(lobby);
  });
});

describe('une pose', () => {
  const round = show(viewWith({}), { kind: 'discard', cardIds: ['H7', 'D7'] });

  it('quitte la main et arrive au centre, sous mon nom', () => {
    expect(round.myHand).toEqual([S1]);
    expect(round.pendingDiscard).toMatchObject({ playerId: 'moi', combo: { cards: [H7, D7] } });
  });

  it('se montre déjà dans l’ordre où le serveur la rangera', () => {
    // La main est par enseigne, la suite par rang : sans quoi elle se rebattrait à la réponse.
    const [H2, H3, D1, D4] = ['H2', 'H3', 'D1', 'D4'].map(cardFromId);
    const run: Combo = { kind: 'run', cards: [D1, H2, H3, D4] };
    const view = viewWith({ myHand: [H2, H3, D1, D4, C9], legalCombos: [{ kind: 'single', cards: [H2] }, run] });
    const { pendingDiscard, myHand } = show(view, { kind: 'discard', cardIds: ['H2', 'D4', 'H3', 'D1'] });
    expect(pendingDiscard!.combo).toEqual(run);
    expect(myHand).toEqual([C9]);
  });

  it('se compte aussi là où l’on compte les mains, et là seulement', () => {
    expect(round.handCounts).toEqual({ moi: 1, lui: 5 });
    expect(displayedHandValue(applyPending(viewWith({}), { kind: 'discard', cardIds: ['H7', 'D7'] }))).toBe(1);
  });

  it('passe à la pioche : plus rien à poser ni à annoncer', () => {
    expect(round).toMatchObject({ turnStep: 'draw', legalCombos: null, canZap: false });
  });
});

describe('une pioche', () => {
  const step: Partial<RoundView> = {
    turnStep: 'draw',
    legalCombos: null,
    canZap: false,
    drawOptions: [{ cardId: 'C9', card: C9 }],
  };

  it('au talon, compte une carte de plus sans prétendre la connaître', () => {
    const round = show(viewWith(step), { kind: 'draw', from: 'stock' });
    expect(round.myHand).toEqual([S1, H7, D7]);
    expect(round.handCounts.moi).toBe(4);
    expect(round.stockCount).toBe(19);
  });

  it('dans la défausse, montre la carte prise et laisse le talon', () => {
    const round = show(viewWith(step), { kind: 'draw', from: 'discard', cardId: 'C9' });
    expect(round.myHand).toContainEqual(C9);
    expect(round.handCounts.moi).toBe(4);
    expect(round.stockCount).toBe(20);
  });

  it('ne laisse pas piocher deux fois', () => {
    for (const from of ['stock', 'discard'] as const) {
      expect(show(viewWith(step), { kind: 'draw', from, cardId: 'C9' }).drawOptions).toBeNull();
    }
  });

  it('un talon annoncé vide ne descend pas sous zéro', () => {
    expect(show(viewWith({ ...step, stockCount: 0 }), { kind: 'draw', from: 'stock' }).stockCount).toBe(0);
  });
});

describe('une annonce', () => {
  it('éteint le bouton sans rien présumer du résultat', () => {
    const view = viewWith({});
    const round = show(view, { kind: 'zap' });
    expect(round).toMatchObject({ canZap: false, legalCombos: null });
    expect(round.myHand).toEqual(view.round!.myHand);
  });
});
