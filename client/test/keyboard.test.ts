import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VARIANTS } from '@zapzap/shared';
import { fakeBrowser } from './browser';
import { find, mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Tenir au clavier ce que l'écran promet.
 *
 * Une feuille qui s'ouvre, des boutons radio, une liste, un menu : le lecteur
 * d'écran annonce à chacun un usage. Les nôtres ne répondaient qu'à Tab et au
 * doigt.
 */

beforeEach(() => {
  vi.resetModules();
  fakeBrowser();
});
afterEach(() => void vi.unstubAllGlobals());

describe('le tutoriel', () => {
  it('s’ouvre sur « Suivant », et non sur le bouton qui le ferme', async () => {
    const { FirstTimeTutorial } = await import('../src/components/FirstTimeTutorial');
    const sheet = mount(FirstTimeTutorial, { variants: DEFAULT_VARIANTS, onClose: () => {} });
    const first = find(sheet.output(), (node) => 'data-autofocus' in node.props);
    expect(first.map((node) => node.props.children)).toEqual(['Suivant']);
  });
});
