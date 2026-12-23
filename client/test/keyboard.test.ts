import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AVATARS, DEFAULT_VARIANTS } from '@zapzap/shared';
import { fakeBrowser } from './browser';
import { find, mount, type Node } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Tenir au clavier ce que l'écran promet.
 *
 * Une feuille qui s'ouvre, des boutons radio, une liste, un menu : le lecteur
 * d'écran annonce à chacun un usage. Les nôtres ne répondaient qu'à Tab et au
 * doigt.
 */

const named = (role: string) => (node: Node) => node.props.role === role;
const stops = (output: unknown, role: string) => find(output, named(role)).filter((node) => node.props.tabIndex === 0);

/** Presse une touche sur l'élément que Tab atteint, et rend celui qui prend le focus. */
function press(output: unknown, role: string, key: string): Node | null {
  const items = find(output, named(role));
  let focused: Node | null = null;
  const buttons = items.map((node) => ({
    focus: () => void (focused = node),
    click: () => (node.props.onClick as () => void)(),
  }));
  const at = items.findIndex((node) => node.props.tabIndex === 0);
  const group = find(output, (node) => 'onKeyDown' in node.props)[0];
  (group.props.onKeyDown as (event: object) => void)({
    key,
    preventDefault: () => {},
    target: { closest: () => buttons[at] },
    currentTarget: { querySelectorAll: () => buttons },
  });
  return focused;
}
const escape = () => document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));

beforeEach(() => void fakeBrowser());
afterEach(() => void vi.unstubAllGlobals());

describe('le tutoriel', () => {
  it('s’ouvre sur « Suivant », et non sur le bouton qui le ferme', async () => {
    const { FirstTimeTutorial } = await import('../src/components/FirstTimeTutorial');
    const sheet = mount(FirstTimeTutorial, { variants: DEFAULT_VARIANTS, onClose: () => {} });
    const first = find(sheet.output(), (node) => 'data-autofocus' in node.props);
    expect(first.map((node) => node.props.children)).toEqual(['Suivant']);
  });

  it('fait entendre chaque étape : le focus reste sur « Suivant »', async () => {
    const { FirstTimeTutorial } = await import('../src/components/FirstTimeTutorial');
    const { BottomSheet } = await import('../src/components/BottomSheet');
    const sheet = mount(FirstTimeTutorial, { variants: DEFAULT_VARIANTS, onClose: () => {} });
    const step = () => find(sheet.output(), (node) => 'aria-live' in node.props)[0];
    // À l'ouverture, la feuille se décrit par sa première étape.
    const dialog = mount(BottomSheet, (sheet.output() as { props: Parameters<typeof BottomSheet>[0] }).props);
    expect((dialog.output() as Node).props['aria-describedby']).toBe(step().props.id);
    const before = find(step(), (node) => node.type === 'h2')[0].props.children;
    (find(sheet.output(), (node) => 'data-autofocus' in node.props)[0].props.onClick as () => void)();
    expect(find(step(), (node) => node.type === 'h2')[0].props.children).not.toBe(before);
  });
});

describe('un choix parmi plusieurs', () => {
  it('se fait aux flèches, avec un seul arrêt de tabulation', async () => {
    const { AvatarPicker } = await import('../src/components/AvatarPicker');
    const onChange = vi.fn((avatar: string) => picker.update({ avatar }));
    const picker = mount(AvatarPicker, { avatar: AVATARS[0] as string, label: 'Avatar', nameOf: (a: string) => a, onChange });
    expect(stops(picker.output(), 'radio').map((node) => node.key)).toEqual([AVATARS[0]]);

    expect(press(picker.output(), 'radio', 'ArrowRight')?.key).toBe(AVATARS[1]);
    expect(onChange).toHaveBeenLastCalledWith(AVATARS[1]);
    expect(stops(picker.output(), 'radio').map((node) => node.key)).toEqual([AVATARS[1]]);
    // Au bout, on revient au début, comme les radios du navigateur.
    press(picker.output(), 'radio', 'End');
    expect(press(picker.output(), 'radio', 'ArrowRight')?.key).toBe(AVATARS[0]);
  });

  it('garde un arrêt quand l’avatar du compte n’est plus proposé', async () => {
    const { AvatarPicker } = await import('../src/components/AvatarPicker');
    const picker = mount(AvatarPicker, { avatar: '🫖', label: 'Avatar', nameOf: (a: string) => a, onChange: () => {} });
    expect(stops(picker.output(), 'radio')).toHaveLength(1);
  });

  it('vaut aussi pour les dos de carte', async () => {
    const { CardBackPicker } = await import('../src/components/CardBackPicker');
    const { CARD_BACKS } = await import('../src/store/theme');
    const picker = mount(CardBackPicker, {});
    press(picker.output(), 'radio', 'ArrowRight');
    picker.update({});
    expect(stops(picker.output(), 'radio').map((node) => node.props['data-cardback'])).toEqual([CARD_BACKS[1]]);
  });
});

describe('les langues', () => {
  it('se parcourent aux flèches sans changer la langue au passage', async () => {
    const { LocalePicker } = await import('../src/components/LocalePicker');
    const { LOCALES } = await import('../src/i18n');
    const picker = mount(LocalePicker, { variant: 'inline' as const });
    const chosen = () => find(picker.output(), (node) => node.props['aria-selected'] === true);
    expect(stops(picker.output(), 'option')).toEqual(chosen());
    const next = press(picker.output(), 'option', 'ArrowDown');
    expect(next?.props['data-locale']).toBe(LOCALES[LOCALES.indexOf('fr') + 1]);
    picker.update({});
    expect(chosen().map((node) => node.props['data-locale'])).toEqual(['fr']);
  });
});

describe('les réactions', () => {
  it('sont un groupe de boutons, qu’Échap referme', async () => {
    const { Reactions } = await import('../src/components/Reactions');
    const onClose = vi.fn();
    const panel = mount(Reactions, { onSend: vi.fn(), onClose });
    expect(find(panel.output(), (node) => /menu/.test(String(node.props.role)))).toEqual([]);
    expect(find(panel.output(), named('group'))[0].props['aria-label']).toBe('Réactions');
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    panel.unmount();
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('les cartes déjà passées', () => {
  it('défilent au clavier, dans une zone qui dit son nom', async () => {
    const { PassedCards } = await import('../src/components/PassedCards');
    const view = { phase: 'playing', players: [], round: null } as never;
    const sheet = mount(PassedCards, { view, onClose: () => {} });
    const scroller = find(sheet.output(), (node) => /overflow-y-auto/.test(String(node.props.className)))[0];
    expect(scroller.props).toMatchObject({ tabIndex: 0, role: 'region', 'aria-label': 'Cartes déjà passées' });
  });
});
