import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardFromId, cardId, DEFAULT_VARIANTS, type Card } from '@zapzap/shared';
import { CardFace } from '../src/components/CardFace';
import { HandFan } from '../src/components/HandFan';
import { LOCALES, setLocale, t } from '../src/i18n';
import { useNarrator } from '../src/store/narrator';
import { find, mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * La main, sans la voir et sans la souris.
 *
 * La valeur ou le refus d'une sélection s'écrivait sous l'éventail, en silence :
 * on n'apprenait qu'au refus du serveur que deux cartes n'allaient pas ensemble.
 */

const hand = ['S4', 'H4', 'D9', 'C12'].map(cardFromId);
const props = {
  hand,
  selected: [] as string[],
  onToggle: () => {},
  interactive: true,
  variants: DEFAULT_VARIANTS,
  width: 390,
  cardMax: 90,
};
const said = () => useNarrator.getState().lines.map((line) => line.text);

const cards = (output: unknown) => find(output, (node) => node.type === CardFace);
const tabbable = (output: unknown) =>
  cards(output)
    .filter((node) => node.props.tabIndex === 0)
    .map((node) => cardId(node.props.card as Card));

beforeEach(() => {
  vi.useFakeTimers();
  useNarrator.setState({ lines: [] });
});
afterEach(() => void vi.useRealTimers());

describe('la sélection, à l’oreille', () => {
  it('dit ce que valent deux cartes qui vont ensemble', () => {
    const fan = mount(HandFan, props);
    fan.update({ selected: ['S4', 'H4'] });
    vi.advanceTimersByTime(1_000);
    expect(said()).toEqual(['Ensemble — 8 points lâchés']);
  });

  it('dit pourquoi deux cartes ne vont pas ensemble', () => {
    const fan = mount(HandFan, props);
    fan.update({ selected: ['S4', 'D9'] });
    vi.advanceTimersByTime(1_000);
    expect(said()).toEqual(['Deux cartes ne font une paire que si elles ont le même rang.']);
  });

  it('attend que la sélection se pose, et ne répète pas une carte seule', () => {
    const fan = mount(HandFan, props);
    fan.update({ selected: ['S4'] });
    vi.advanceTimersByTime(1_000);
    expect(said()).toEqual([]);
    fan.update({ selected: ['S4', 'D9'] });
    vi.advanceTimersByTime(200);
    fan.update({ selected: ['S4', 'H4'] });
    vi.advanceTimersByTime(1_000);
    expect(said()).toEqual(['Ensemble — 8 points lâchés']);
  });
});

describe('la phrase d’aide', () => {
  afterEach(() => setLocale('fr', false));

  it('ne fait pas remonter la table quand elle passe sur deux lignes', () => {
    // Sous 390 px, elle partage la rangée du tri, dont la hauteur ne varie pas.
    for (const [width, shared] of [[320, true], [384, true], [390, false]] as const) {
      const fan = mount(HandFan, { ...props, width, selected: ['S4', 'D9'] });
      const row = find(fan.output(), (node) => /\bh-9 w-full\b/.test(String(node.props.className)))[0];
      const inside = find(row.props.children, (node) => 'handTotal' in node.props);
      expect(inside, `${width} px`).toHaveLength(shared ? 1 : 0);
    }
  });

  it.each(LOCALES)('%s : tient sur une ligne à partir de 390 px', async (locale) => {
    await setLocale(locale, false);
    // Mesuré : soixante signes tiennent dans les 366 px qui lui restent.
    const { choose, whyJoker, whyFour, whyPair, whySuit, whyAce, whyGap } = t().hand;
    for (const text of [choose, whyJoker, whyFour, whyPair, whySuit, whyAce, whyGap]) {
      expect(text.length, text).toBeLessThanOrEqual(60);
    }
  });
});

describe('la main, au clavier', () => {
  /** L'éventail tel que le navigateur le donne : des boutons, dans l'ordre affiché. */
  function press(fan: { output: () => unknown }, key: string, from: string) {
    const group = find(fan.output(), (node) => 'onKeyDown' in node.props)[0];
    const buttons = cards(fan.output()).map((node) => {
      const id = cardId(node.props.card as Card);
      const button = { dataset: { card: id }, focus: () => focus(button) };
      return button;
    });
    const focus = (target: unknown) =>
      (group.props.onFocus as (event: object) => void)({ target: { closest: () => target } });
    const event = {
      key,
      preventDefault: vi.fn(),
      target: { closest: () => buttons.find((b) => b.dataset.card === from) },
      currentTarget: { querySelectorAll: () => buttons },
    };
    (group.props.onKeyDown as (event: object) => void)(event);
    return event;
  }

  it('n’a qu’un arrêt de tabulation : la première carte, puis celle où l’on est', () => {
    const fan = mount(HandFan, props);
    const order = cards(fan.output()).map((node) => cardId(node.props.card as Card));
    expect(tabbable(fan.output())).toEqual([order[0]]);
    press(fan, 'ArrowRight', order[0]);
    expect(tabbable(fan.output())).toEqual([order[1]]);
    press(fan, 'End', order[1]);
    expect(tabbable(fan.output())).toEqual([order[3]]);
    press(fan, 'ArrowRight', order[3]);
    expect(tabbable(fan.output())).toEqual([order[3]]);
    press(fan, 'Home', order[3]);
    press(fan, 'ArrowLeft', order[0]);
    expect(tabbable(fan.output())).toEqual([order[0]]);
  });

  it('laisse passer les autres touches', () => {
    const fan = mount(HandFan, props);
    expect(press(fan, 'Tab', 'S4').preventDefault).not.toHaveBeenCalled();
  });

  it('retrouve un arrêt quand la carte quitte la main', () => {
    const fan = mount(HandFan, props);
    const order = cards(fan.output()).map((node) => cardId(node.props.card as Card));
    press(fan, 'End', order[0]);
    fan.update({ hand: hand.filter((card) => cardId(card) !== order[3]) });
    expect(tabbable(fan.output())).toEqual([order[0]]);
  });
});

describe('une carte choisie', () => {
  it('laisse le contour au focus : on voit où l’on est, même dessus', () => {
    const face = mount(CardFace, { card: hand[0], width: 60, selected: true, onClick: () => {} });
    const style = (face.output() as { props: { style: Record<string, unknown> } }).props.style;
    expect(style.outline).toBeUndefined();
    expect(style.boxShadow).toContain('--color-volt-400');
  });
});
