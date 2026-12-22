import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useModal } from '../src/hooks/useModal';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Le focus appartient au joueur, pas à la table.
 *
 * Menu ouvert, chaque coup d'un robot ramenait le focus sur « Fermer le menu » :
 * au clavier, on croyait ouvrir les règles et on refermait le menu.
 */

let moves: string[] = [];
const element = (name: string, extra: object = {}) => {
  const self = {
    isConnected: true,
    offsetWidth: 10,
    offsetHeight: 10,
    ...extra,
    focus: () => {
      moves.push(name);
      doc.activeElement = self;
    },
  };
  return self;
};
const doc = {
  activeElement: null as unknown,
  keydown: new Set<(event: unknown) => void>(),
  addEventListener: (_type: string, run: (event: unknown) => void) => void doc.keydown.add(run),
  removeEventListener: (_type: string, run: (event: unknown) => void) => void doc.keydown.delete(run),
};
const press = (key: string, shiftKey = false) => {
  const event = { key, shiftKey, preventDefault: vi.fn() };
  doc.keydown.forEach((run) => run(event));
  return event;
};

/** Un panneau comme les nôtres : la zone de fond d'abord, puis les vrais boutons. */
function open(preferred: ReturnType<typeof element> | null = null) {
  const buttons = [element('fond'), element('règles'), element('quitter')];
  const panel: ReturnType<typeof element> = element('panneau', {
    querySelectorAll: () => buttons,
    querySelector: () => preferred,
    contains: (node: unknown) => node === panel || buttons.includes(node as never),
  });
  const Panel = ({ onClose }: { onClose: () => void }) => {
    const ref = useModal<HTMLElement>(onClose) as { current: unknown };
    ref.current ??= panel;
    return null;
  };
  return { view: mount(Panel, { onClose: vi.fn() as () => void }), buttons };
}

beforeEach(() => {
  moves = [];
  doc.keydown.clear();
  doc.activeElement = element('déclencheur');
  vi.stubGlobal('document', doc);
});
afterEach(() => void vi.unstubAllGlobals());

describe('une fenêtre modale', () => {
  it('ne déplace plus le focus quand la table se redessine', () => {
    const { view, buttons } = open();
    buttons[1].focus();
    moves = [];
    for (let i = 0; i < 4; i++) view.update({ onClose: () => {} });
    expect(moves).toEqual([]);
    expect(doc.activeElement).toBe(buttons[1]);
  });

  it('n’ouvre ni sur la zone de fond, ni sur un bouton qui ferme', () => {
    open();
    expect(moves).toEqual(['panneau']);
  });

  it('ouvre sur l’action que le panneau désigne', () => {
    open(element('suivant'));
    expect(moves).toEqual(['suivant']);
  });

  it('ferme par Échap avec la dernière fonction reçue, et rend le focus', () => {
    const { view } = open();
    const latest = vi.fn();
    view.update({ onClose: latest });
    press('Escape');
    expect(latest).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(moves.at(-1)).toBe('déclencheur');
  });

  it('garde la tabulation dans le panneau, des deux côtés', () => {
    const { buttons } = open();
    press('Tab', true);
    expect(doc.activeElement).toBe(buttons[2]);
    press('Tab');
    expect(doc.activeElement).toBe(buttons[0]);
  });

  it('laisse le clavier à la dernière ouverte, quand deux se superposent', () => {
    const below = open();
    const above = open();
    const [first, second] = [vi.fn(), vi.fn()];
    below.view.update({ onClose: first });
    above.view.update({ onClose: second });

    above.buttons[0].focus();
    moves = [];
    press('Tab');
    expect(moves).toEqual([]);
    press('Escape');
    expect([first, second].map((close) => close.mock.calls.length)).toEqual([0, 1]);

    above.view.unmount();
    press('Escape');
    expect(first).toHaveBeenCalledTimes(1);
  });
});
