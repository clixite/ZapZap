import { createRequire } from 'node:module';

/**
 * Juste assez de React pour faire vivre un composant sans navigateur.
 *
 * Les défauts qu'on garde ici tiennent au **cycle de vie** : un effet nettoyé
 * trop tôt, une minuterie qui ne survit pas à l'événement suivant. Une fonction
 * pure ne peut pas les montrer, et la suite de tests n'embarque pas de DOM. On
 * remplace donc les hooks par une version qui suit les mêmes règles — nettoyer
 * quand une dépendance change, puis rejouer — et on regarde ce que le composant
 * rend.
 *
 * Usage : `vi.mock('react', () => import('./miniReact'))`, puis `mount`. Pour un
 * écran entier, composants imbriqués compris : `screen.ts`.
 */
// Le vrai React par `require` : l'importer d'ici reviendrait au bouchon lui-même.
const real = createRequire(import.meta.url)('react') as typeof import('react');
export const { createElement, isValidElement, memo, lazy, forwardRef, Suspense, Fragment } = real;

type Cleanup = (() => void) | void;
export interface Cell {
  value?: unknown;
  deps?: readonly unknown[];
  cleanup?: Cleanup;
  run?: () => Cleanup;
}

let cells: Cell[] = [];
let index = 0;
let rerender: () => void = () => {};

const next = (): Cell => (cells[index++] ??= {});
const changed = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean =>
  !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));

export function useState<T>(initial: T | (() => T)): [T, (next: T | ((current: T) => T)) => void] {
  const cell = next();
  if (!('value' in cell)) cell.value = initial instanceof Function ? initial() : initial;
  const mine = rerender;
  return [
    cell.value as T,
    (value) => {
      const computed = value instanceof Function ? value(cell.value as T) : value;
      if (Object.is(computed, cell.value)) return;
      cell.value = computed;
      mine();
    },
  ];
}

export function useRef<T>(initial: T): { current: T } {
  const cell = next();
  cell.value ??= { current: initial };
  return cell.value as { current: T };
}

export function useMemo<T>(make: () => T, deps: readonly unknown[]): T {
  const cell = next();
  if (changed(cell.deps, deps)) {
    cell.value = make();
    cell.deps = deps;
  }
  return cell.value as T;
}

export const useCallback = <T>(fn: T, deps: readonly unknown[]): T => useMemo(() => fn, deps);

export function useEffect(run: () => Cleanup, deps?: readonly unknown[]): void {
  const cell = next();
  if (!changed(cell.deps, deps)) return;
  cell.deps = deps;
  cell.run = run;
}
export const useLayoutEffect = useEffect;

export function useImperativeHandle<T>(ref: { current: T | null } | null | undefined, make: () => T, deps?: readonly unknown[]): void {
  useEffect(() => {
    if (!ref) return;
    ref.current = make();
    return () => void (ref.current = null);
  }, deps);
}

export function useSyncExternalStore<T>(subscribe: (changed: () => void) => () => void, snapshot: () => T): T {
  const [, redraw] = useState({});
  const shown = snapshot();
  useEffect(() => subscribe(() => void (Object.is(snapshot(), shown) || redraw({}))), [shown]);
  return shown;
}

/** Rend un composant avec sa mémoire à lui, puis rend la main à celui qui l'entoure. */
export function renderWith<P>(own: Cell[], redraw: () => void, component: (props: P) => unknown, props: P): unknown {
  const outer = [cells, index, rerender] as const;
  [cells, index, rerender] = [own, 0, redraw];
  try {
    return component(props);
  } finally {
    [cells, index, rerender] = outer;
  }
}

/** Joue les effets que le dernier rendu a laissés en attente. */
export function runEffects(own: Cell[]): void {
  for (const cell of own) {
    if (!cell.run) continue;
    const run = cell.run;
    cell.run = undefined;
    cell.cleanup?.();
    cell.cleanup = run();
  }
}

export function mount<P>(component: (props: P) => unknown, props: P) {
  const own: Cell[] = [];
  let current = props;
  let output: unknown;
  let rendering = false;
  let again = false;
  const render = () => {
    // Un état changé pendant le rendu le recommence, comme React : avant les
    // effets, et pas indéfiniment.
    if (rendering) return void (again = true);
    rendering = true;
    let passes = 0;
    do {
      again = false;
      if (++passes > 25) throw new Error('Trop de rendus d’affilée');
      output = renderWith(own, render, component, current);
    } while (again);
    rendering = false;
    runEffects(own);
  };
  render();
  return {
    output: () => output,
    /** Tout le texte affiché, dans l'ordre du document. */
    text: () => textOf(output),
    update: (patch: Partial<P>) => {
      current = { ...current, ...patch };
      render();
    },
    unmount: () => own.forEach((cell) => cell.cleanup?.()),
  };
}

export type Node = { type: unknown; key: string | null; props: Record<string, unknown> };

/** Les éléments rendus qui répondent à `match`, dans l'ordre du document. */
export function find(node: unknown, match: (node: Node) => boolean): Node[] {
  if (Array.isArray(node)) return node.flatMap((child) => find(child, match));
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const own = node as Node;
  return [...(match(own) ? [own] : []), ...find(own.props.children, match)];
}

export function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (real.isValidElement<{ children?: unknown }>(node)) return textOf(node.props.children);
  return '';
}
