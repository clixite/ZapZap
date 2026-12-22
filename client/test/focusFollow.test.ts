import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFocusFollow, type Stage } from '../src/hooks/useFocusFollow';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Le focus suit la partie.
 *
 * Le bouton qu'on vient d'utiliser s'éteint ou disparaît à chaque coup : le
 * navigateur rendait alors le focus à la page, et il fallait retraverser le
 * menu, les cartes passées et le tri à chaque pose et à chaque pioche.
 */

const element = (name: string, disabled = false) => {
  const self = {
    name,
    disabled,
    isConnected: true,
    tabIndex: 0,
    focus: () => {
      if (!self.disabled) doc.activeElement = self;
    },
  };
  return self;
};
type Fake = ReturnType<typeof element>;

let doc: { body: Fake; activeElement: Fake; querySelector: (selector: string) => Fake | null };
let screen: { result: Fake; title: Fake; card: Fake; stock: Fake; hand: Fake; modal: Fake | null };

function follow(stage: Stage, ready = true) {
  return mount((props: { stage: Stage; ready: boolean }) => void useFocusFollow(props.stage, props.ready), {
    stage,
    ready,
  });
}

beforeEach(() => {
  screen = { result: element('résultat'), title: element('titre'), card: element('carte'), stock: element('pioche'), hand: element('main'), modal: null };
  const body = element('page');
  doc = {
    body,
    activeElement: body,
    querySelector: (selector) => {
      if (selector.includes('aria-modal')) return screen.modal;
      if (selector.includes('h1')) return screen.result;
      if (selector.includes('h2')) return screen.title;
      if (selector.includes('data-card')) return screen.card;
      if (selector.includes('data-stock')) return screen.stock;
      return selector.includes('data-hand') ? screen.hand : null;
    },
  };
  vi.stubGlobal('document', doc);
});
afterEach(() => void vi.unstubAllGlobals());

describe('le focus, d’un coup à l’autre', () => {
  it('va de la carte à la pioche, attend dans la main, puis revient à la carte', () => {
    const table = follow('discard');
    expect(doc.activeElement.name).toBe('carte');
    // « Défausser » vient de s'éteindre sous le doigt.
    doc.activeElement = element('défausser', true);
    table.update({ stage: 'draw' });
    expect(doc.activeElement.name).toBe('pioche');
    screen.stock.disabled = true;
    table.update({ stage: 'watch' });
    expect(doc.activeElement.name).toBe('main');
    table.update({ stage: 'discard' });
    expect(doc.activeElement.name).toBe('carte');
  });

  it('va au résultat quand la partie est finie', () => {
    follow('end');
    expect(doc.activeElement.name).toBe('résultat');
  });

  it('va au titre du décompte et de la donne', () => {
    const table = follow('watch');
    table.update({ stage: 'recap' });
    expect(doc.activeElement.name).toBe('titre');
    doc.activeElement = doc.body;
    table.update({ stage: 'deal' });
    expect(doc.activeElement.name).toBe('titre');
  });

  it('ne prend jamais le focus à qui s’en sert', () => {
    const table = follow('watch');
    const menu = element('menu');
    doc.activeElement = menu;
    table.update({ stage: 'discard' });
    table.update({ stage: 'draw' });
    expect(doc.activeElement).toBe(menu);
  });

  it('attend la réponse du serveur plutôt que de viser un bouton éteint', () => {
    const table = follow('discard');
    doc.activeElement = doc.body;
    table.update({ stage: 'draw', ready: false });
    expect(doc.activeElement).toBe(doc.body);
    table.update({ ready: true });
    expect(doc.activeElement.name).toBe('pioche');
  });

  it('laisse une fenêtre ouverte tranquille', () => {
    screen.modal = element('fenêtre');
    follow('discard');
    expect(doc.activeElement).toBe(doc.body);
  });
});
