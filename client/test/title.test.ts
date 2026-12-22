import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTitle } from '../src/hooks/useTitle';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Le nom de l'onglet.
 *
 * Il restait « ZapZap » partout : ni l'historique du navigateur, ni la liste des
 * onglets, ni un lecteur d'écran ne disaient où l'on était — ni que c'était son
 * tour, quand la partie attend dans un autre onglet.
 */

beforeEach(() => void vi.stubGlobal('document', { title: 'ZapZap' }));
afterEach(() => void vi.unstubAllGlobals());

const screen = (name: string | null) => mount((props: { name: string | null }) => void useTitle(props.name), { name });

describe('le titre de la page', () => {
  it('nomme l’écran, puis l’application', () => {
    const table = screen('Table KRTL');
    expect(document.title).toBe('Table KRTL — ZapZap');
    table.update({ name: 'À vous de jouer' });
    expect(document.title).toBe('À vous de jouer — ZapZap');
  });

  it('à l’accueil, c’est l’application seule', () => {
    screen('Règles').unmount();
    screen('');
    expect(document.title).toBe('ZapZap');
  });

  it('ne change pas pour une feuille ouverte par-dessus la table', () => {
    screen('À vous de jouer');
    screen(null);
    expect(document.title).toBe('À vous de jouer — ZapZap');
  });
});
