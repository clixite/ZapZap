import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeScreens, openScreen } from './screen';

vi.mock('react', () => import('./miniReact'));

const { Button, buttonClass } = await import('../src/components/Button');

const TONES = ['primary', 'secondary', 'outline', 'danger', 'ask', 'quiet'] as const;
const SIZES = ['sm', 'md', 'lg', 'tile'] as const;

const shown = (props: Record<string, unknown>) =>
  openScreen(() => createElement(Button, { tone: 'primary', ...props } as never, 'Jouer')).button('Jouer');

describe('un bouton', () => {
  afterEach(closeScreens);

  it('se touche partout d’un pouce : 44 px au moins', () => {
    for (const tone of TONES) {
      for (const size of SIZES) {
        const [, floor] = /(?:^| )min-h-(\d+)/.exec(buttonClass({ tone, size })) ?? [];
        // L'unité de Tailwind vaut 4 px.
        expect(Number(floor) * 4, `${tone}, ${size}`).toBeGreaterThanOrEqual(44);
      }
    }
  });

  it('n’envoie pas le formulaire qui l’entoure sans qu’on le lui demande', () => {
    expect(shown({}).type).toBe('button');
    expect(shown({ type: 'submit' }).type).toBe('submit');
  });

  it('éteint, le dit au navigateur', () => {
    const off = shown({ disabled: true });
    expect(off.disabled).toBe(true);
    expect(off['aria-busy']).toBeUndefined();
  });

  /*
   * `disabled` fait lâcher le focus : au clavier, on repartait du haut de la page
   * à chaque envoi. Occupé, le bouton reste donc en place et retient le geste.
   */
  it('occupé, retient le geste sans lâcher le focus', () => {
    const onClick = vi.fn();
    const busy = shown({ busy: true, type: 'submit', onClick });
    expect(busy.disabled).toBeFalsy();
    expect(busy['aria-disabled']).toBe(true);
    expect(busy['aria-busy']).toBe(true);

    // La touche Entrée dans un champ passe par ce même clic : c'est lui qu'il faut retenir.
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
    (busy.onClick as (event: object) => void)(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('occupé, garde sa largeur : ni son texte ni sa forme ne changent', () => {
    const rest = shown({});
    const busy = shown({ busy: true });
    expect(busy.className).toBe(rest.className);
    expect(busy.children).toEqual(rest.children);
  });

  it('au repos, agit', () => {
    const onClick = vi.fn();
    (shown({ onClick }).onClick as (event: object) => void)({});
    expect(onClick).toHaveBeenCalledOnce();
  });
});
