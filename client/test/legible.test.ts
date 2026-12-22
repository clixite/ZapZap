import type { Card } from '@zapzap/shared';
import { describe, expect, it, vi } from 'vitest';
import { find, mount, type Node } from './miniReact';

vi.mock('react', () => import('./miniReact'));

const { CardFace, MiniCards } = await import('../src/components/CardFace');

const TEN = { suit: 'C', rank: 10 } as Card;
/** La taille de chaque signe de l'index : le rang, puis l'enseigne. */
const indexOf = (width: number) => {
  const face = mount(CardFace, { card: TEN, width }).output();
  const [index] = find(face, (node) => 'data-index' in node.props);
  const size = (node: Node) => (node.props.style as { fontSize: number }).fontSize;
  return [size(index), size(find(index.props.children, (node) => node.type === 'span')[0])];
};

/*
 * Au décompte à quatre et dans les cartes passées, le rang tombait à huit
 * pixels : c'est pourtant là qu'on vient lire ce que chacun tenait.
 */
describe('le rang et l’enseigne d’une carte se lisent, si petite soit-elle', () => {
  it.each([26, 28, 34, 40, 52, 62, 90, 132])('%i px de large', (width) => {
    for (const size of indexOf(width)) expect(size).toBeGreaterThanOrEqual(12);
  });

  it('une grande carte garde son dessin', () => {
    expect(indexOf(100)).toEqual([30, 19]);
  });

  it('en tout petit aussi', () => {
    const { output } = mount(MiniCards, { cards: [TEN] });
    expect((output() as { props: { style: { fontSize: number } } }).props.style.fontSize).toBeGreaterThanOrEqual(12);
  });
});
