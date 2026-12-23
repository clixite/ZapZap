import { cardFromId, type DiscardSlot, type DrawOption } from '@zapzap/shared';
import { isValidElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TableCentre } from '../src/components/TableCentre';
import { computeLayout, poseRect, type Rect } from '../src/components/tableLayout';
import fr from '../src/i18n/locales/fr';
import { find, mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * « Pourquoi la carte du milieu est bloquée ? »
 *
 * Le propriétaire du jeu a posé la question devant sa propre partie. Toucher le
 * milieu d'une suite ne produisait rien : la règle n'était écrite nulle part au
 * moment où on s'y cognait.
 */

const run: DiscardSlot = { playerId: 'lea', combo: { kind: 'run', cards: ['D3', 'D4', 'D5'].map(cardFromId) } };
const ends = ['D3', 'D5'].map((cardId) => ({ cardId })) as unknown as DrawOption[];

const props = () => ({
  layout: computeLayout(390, 460, 3),
  stockCount: 20,
  discardPileCount: 4,
  lastDiscard: run,
  author: null,
  drawOptions: ends as DrawOption[] | null,
  onDrawStock: vi.fn(),
  onDrawDiscard: vi.fn(),
  busy: false,
  openRuns: false,
});

/** L'élément qui dessine une carte donnée de la défausse. */
function cardAt(node: unknown, id: string): ReactElement<{ onTouch: () => void }> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = cardAt(child, id);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ card?: { suit: string; rank: number }; children?: unknown }>(node)) return null;
  const { card, children } = node.props;
  if (card && `${card.suit}${card.rank}` === id) return node as never;
  return cardAt(children, id);
}
const touch = (view: { output: () => unknown }, id: string) => cardAt(view.output(), id)?.props.onTouch?.();
const shown = (view: { output: () => unknown }) => JSON.stringify(view.output()).includes(fr.felt.onlyEnds);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('tête ou queue', () => {
  it('explique la règle à qui touche le milieu, et ne pioche pas', () => {
    const p = props();
    const table = mount(TableCentre, p);
    expect(shown(table)).toBe(false);
    touch(table, 'D4');
    expect(p.onDrawDiscard).not.toHaveBeenCalled();
    expect(shown(table)).toBe(true);
  });

  it('retire la phrase au bout de quelques secondes', () => {
    const table = mount(TableCentre, props());
    touch(table, 'D4');
    vi.advanceTimersByTime(6_000);
    expect(shown(table)).toBe(false);
  });

  it('laisse prendre les deux bouts', () => {
    const p = props();
    const table = mount(TableCentre, p);
    touch(table, 'D3');
    touch(table, 'D5');
    expect(p.onDrawDiscard.mock.calls).toEqual([['D3'], ['D5']]);
  });

  it('n’explique rien quand ce n’est pas à nous de piocher', () => {
    const table = mount(TableCentre, { ...props(), drawOptions: null });
    expect(shown(table)).toBe(false);
  });
});

/*
 * L'hôte a ouvert toute la suite.
 *
 * Le serveur annonce alors chaque carte comme prenable. Encore faut-il que le
 * doigt puisse la viser : piocher ne se reprend pas, et une carte ramassée à la
 * place d'une autre se voit de toute la table.
 */
describe('une suite entièrement ouverte', () => {
  const cards = ['D3', 'D4', 'D5', 'D6', 'D7'];
  const open = (width: number, ids = cards) => ({
    ...props(),
    layout: computeLayout(width, 460, 3),
    lastDiscard: { playerId: 'lea', combo: { kind: 'run', cards: ids.map(cardFromId) } } as DiscardSlot,
    drawOptions: ids.map((cardId) => ({ cardId })) as unknown as DrawOption[] | null,
    openRuns: true,
  });
  /** La suite dépliée en grand, si elle l'est. */
  const spread = (node: unknown): { onTake: (id: string) => void; onClose: () => void } | null => {
    if (Array.isArray(node)) return node.map(spread).find(Boolean) ?? null;
    if (!isValidElement<{ onTake?: unknown; children?: unknown }>(node)) return null;
    return node.props.onTake ? (node.props as never) : spread(node.props.children);
  };

  it('se prend d’un toucher là où chaque carte laisse la place d’un doigt', () => {
    const p = open(390, ['D3', 'D4', 'D5']);
    const table = mount(TableCentre, p);
    touch(table, 'D4');
    expect(p.onDrawDiscard.mock.calls).toEqual([['D4']]);
    expect(spread(table.output())).toBeNull();
  });

  it('se déplie d’abord quand les cartes sont trop serrées, et n’en prend aucune au passage', () => {
    const p = open(320);
    const table = mount(TableCentre, p);
    touch(table, 'D5');
    expect(p.onDrawDiscard).not.toHaveBeenCalled();
    const picker = spread(table.output())!;
    // Le second appui d'un double appui tombe sur une carte qu'on n'a pas choisie.
    picker.onTake('D6');
    expect(p.onDrawDiscard).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    spread(table.output())!.onTake('D6');
    expect(p.onDrawDiscard.mock.calls).toEqual([['D6']]);
    expect(spread(table.output())).toBeNull();
  });

  it('se replie sans rien prendre, et disparaît avec le tour', () => {
    const p = open(320);
    const table = mount(TableCentre, p);
    touch(table, 'D5');
    spread(table.output())!.onClose();
    expect(spread(table.output())).not.toBeNull();
    vi.advanceTimersByTime(500);
    spread(table.output())!.onClose();
    expect(spread(table.output())).toBeNull();
    touch(table, 'D5');
    table.update({ drawOptions: null });
    expect(spread(table.output())).toBeNull();
    // Au tour suivant, la nouvelle suite ne se déplie pas toute seule.
    table.update({ drawOptions: p.drawOptions });
    expect(spread(table.output())).toBeNull();
    expect(p.onDrawDiscard).not.toHaveBeenCalled();
  });

  it('n’explique plus jamais pourquoi le milieu serait bloqué', () => {
    for (const width of [320, 390, 1024]) {
      const table = mount(TableCentre, open(width));
      for (const id of cards) touch(table, id);
      expect(shown(table)).toBe(false);
    }
  });
});

/* À l'étroit, la pose d'un adversaire tombait en travers du mot « Pioche ». */
it('l’étiquette d’un tas s’efface sous la pose qui la couvrirait, elle seule', () => {
  const layout = computeLayout(390, 450, 5);
  const hidden = (pose: Rect | null, at = layout) => {
    const labels = find(mount(TableCentre, { ...props(), layout: at, pose }).output(), (node) => 'covered' in node.props);
    return labels.map((node) => node.props.covered);
  };
  expect(hidden(null)).toEqual([false, false]);
  expect(hidden(poseRect(layout, 0, 5))).toEqual([true, false]);
  expect(hidden(poseRect(layout, 4, 2))).toEqual([false, true]);
  const roomy = computeLayout(390, 498, 5);
  expect(hidden(poseRect(roomy, 0, 5), roomy)).toEqual([false, false]);
});
