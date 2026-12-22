import type { ReactElement } from 'react';
import { createStore, type StateCreator } from 'zustand/vanilla';
import * as mini from './miniReact';

/**
 * Un écran entier, sans navigateur : ce qu'on y lit, ce qu'on y touche.
 *
 * `miniReact` rend un composant et s'arrête à ses enfants. Un écran, lui, tient
 * ses boutons dans une dizaine de composants. On les rend tous, chacun avec sa
 * mémoire, et l'on désigne ce qu'on touche par le nom qu'un lecteur d'écran lui
 * donnerait. Ni mise en page ni focus ici : c'est le travail de `scripts/e2e.mjs`.
 *
 * Usage, en tête du fichier de test :
 *   vi.mock('react', () => import('./miniReact'));
 *   vi.mock('zustand', async () => (await import('./screen')).stores);
 *   vi.mock('react-router-dom', async () => (await import('./screen')).router);
 */

/** `zustand` sans le vrai React : le même magasin, branché sur le nôtre. */
export const stores = {
  create: <T>(init?: StateCreator<T>) => {
    const build = (state: StateCreator<T>) => {
      const api = createStore<T>()(state);
      const use = (select: (state: T) => unknown = (state) => state) =>
        mini.useSyncExternalStore(api.subscribe, () => select(api.getState()));
      return Object.assign(use, api);
    };
    return init ? build(init) : build;
  },
};

/** Où l'on est, et partout où l'écran a voulu nous emmener. */
export const place = { params: {} as Record<string, string>, search: '', visited: [] as string[] };
const navigate = (to: string | number) => void place.visited.push(String(to));

export const router = {
  useNavigate: () => navigate,
  useParams: () => place.params,
  useSearchParams: () => [new URLSearchParams(place.search)],
  useLocation: () => ({ pathname: '/', search: place.search, state: null }),
  Link: ({ to, ...props }: { to: string }) => mini.createElement('a', { ...props, href: to }),
};

type Props = Record<string, unknown>;
type Component = (props: Props) => unknown;
const isElement = (node: unknown): node is ReactElement<Props> => mini.isValidElement(node);

const opened = new Set<() => void>();
/** À jouer après chaque test : un écran resté ouvert réagirait au suivant. */
export const closeScreens = () => opened.forEach((close) => close());

export function openScreen(screen: Component | (() => unknown), props: Props = {}) {
  /** La mémoire de chaque composant affiché, par sa place dans l'écran. */
  const memories = new Map<string, mini.Cell[]>();
  let drawn: unknown;
  let drawing = false;
  let again = false;

  const expand = (node: unknown, path: string, alive: Set<string>): unknown => {
    if (Array.isArray(node)) {
      return node.map((child, i) => expand(child, `${path}/${isElement(child) ? (child.key ?? i) : i}`, alive));
    }
    if (!isElement(node)) return node;
    // Un composant mémorisé se rend comme un autre, un composant qui transmet sa
    // référence aussi ; un écran chargé à la demande, pas du tout.
    const special = node.type as { type?: Component; render?: Component };
    const type = special.type ?? special.render ?? node.type;
    if (typeof type !== 'function') {
      if (typeof type === 'object') return null;
      return { ...node, props: { ...node.props, children: expand(node.props.children, path, alive) } };
    }
    const id = `${path}<${type.name}>`;
    if (!memories.has(id)) memories.set(id, []);
    const output = mini.renderWith(memories.get(id)!, draw, type as Component, node.props);
    const children = expand(output, id, alive);
    // Après ses enfants : c'est l'ordre dans lequel React joue les effets.
    alive.add(id);
    return children;
  };

  const forget = (id: string) => {
    for (const cell of memories.get(id)!) cell.cleanup?.();
    memories.delete(id);
  };

  function draw(): void {
    if (drawing) return void (again = true);
    let alive: Set<string>;
    let passes = 0;
    drawing = true;
    do {
      again = false;
      if (++passes > 25) throw new Error('Trop de rendus d’affilée');
      alive = new Set();
      drawn = expand(mini.createElement(screen as never, props), '', alive);
    } while (again);
    drawing = false;
    for (const id of [...memories.keys()]) if (!alive.has(id)) forget(id);
    for (const id of alive) if (memories.has(id)) mini.runEffects(memories.get(id)!);
  }
  draw();
  const close = () => {
    opened.delete(close);
    [...memories.keys()].forEach(forget);
  };
  opened.add(close);

  const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();
  const nameOf = (node: mini.Node) => tidy(String(node.props['aria-label'] ?? mini.textOf(node)));
  const all = (type: string) => mini.find(drawn, (node) => node.type === type);
  const mine = (root: unknown, type: string) => mini.find(root, (node) => node.type === 'input' && node.props.type === type);

  const named = (type: string, name: string | RegExp): mini.Node => {
    const found = all(type).filter((node) => (typeof name === 'string' ? nameOf(node) === name : name.test(nameOf(node))));
    if (found.length !== 1) {
      throw new Error(`${found.length} « ${name} » au lieu d’un seul, parmi : ${all(type).map(nameOf).join(' | ')}`);
    }
    return found[0];
  };

  return {
    text: () => tidy(mini.textOf(drawn)),
    /** Le nom de chaque bouton, dans l'ordre. */
    buttons: () => all('button').map(nameOf),
    link: (name: string | RegExp) => named('a', name).props.href,
    button: (name: string | RegExp) => named('button', name).props,
    field: (name: string) => named('input', name).props,
    /** Ce que chaque zone vivante porte, et si elle est dans la feuille ouverte ou derrière. */
    voices: () => {
      const live = (root: unknown) =>
        mini
          .find(root, ({ props }) => 'aria-live' in props || props.role === 'status' || props.role === 'alert')
          .map((node) => tidy(mini.textOf(node)))
          .filter(Boolean);
      const sheets = mini.find(drawn, ({ props }) => props['aria-modal'] === 'true');
      const inside = sheets.flatMap(live);
      return { inside, all: live(drawn) };
    },
    alerts: () => mini.find(drawn, (node) => node.props.role === 'alert').map((node) => tidy(mini.textOf(node))),
    /** Le texte de chaque ligne de la première liste. */
    rows: () => all('li').map((node) => tidy(mini.textOf(node))),
    /** Touche un bouton. Éteint, il ne reçoit rien, comme dans un navigateur : c'est une erreur du test. */
    press: async (name: string | RegExp) => {
      const { props } = named('button', name);
      const { disabled, onClick } = props as { disabled?: boolean; onClick: () => void };
      if (disabled || props['aria-disabled']) throw new Error(`« ${name} » est éteint`);
      onClick();
      await settle();
    },
    /** Valide le formulaire affiché, comme la touche Entrée. */
    submit: async () => {
      const [form] = all('form');
      (form.props.onSubmit as (event: object) => void)({ preventDefault: () => {} });
      await settle();
    },
    /** Les réponses proposées à une question. */
    group: (label: string) => {
      const [group] = mini.find(drawn, ({ props }) => props.role === 'radiogroup' && props['aria-label'] === label);
      return mini.find(group, ({ props }) => props.role === 'radio').map((node) => ({
        name: nameOf(node),
        checked: node.props['aria-checked'] as boolean,
        press: node.props.onClick as () => void,
      }));
    },
    /** La case dont l'étiquette porte ce texte ; `null` si l'écran ne la propose pas. */
    box: (name: string): { checked: boolean; press: () => void } | null => {
      const [label] = all('label').filter((node) => nameOf(node) === name);
      const [input] = mine(label, 'checkbox');
      if (!input) return null;
      const { checked, onChange } = input.props as { checked: boolean; onChange: (event: object) => void };
      return { checked, press: () => onChange({ target: { checked: !checked } }) };
    },
    fill: (name: string, value: string) =>
      (named('input', name).props.onChange as (event: object) => void)({ target: { value } }),
    close,
  };
}

/** Laisse arriver les réponses déjà parties. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
