import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from '../src/components/Button';
import { InviteButtons } from '../src/components/InviteButtons';
import { inviteUrl, readCode } from '../src/invite';
import { find, mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

describe('le code saisi à l’accueil', () => {
  it('garde quatre lettres, quoi qu’on tape autour', () => {
    expect(readCode('krtl')).toBe('KRTL');
    expect(readCode('k-r t l')).toBe('KRTL');
    expect(readCode('KR7L')).toBe('KRL');
    expect(readCode('KRTLX')).toBe('KRTL');
  });

  it('retrouve le code dans ce qu’on colle depuis une messagerie', () => {
    expect(readCode('https://exemple.test/j/krtl')).toBe('KRTL');
    expect(readCode('https://exemple.test/j/KRTL?l=nl')).toBe('KRTL');
    expect(readCode('Rejoins ma partie de ZapZap ⚡ Code KRTL — https://exemple.test/j/KRTL')).toBe('KRTL');
    expect(readCode('Code KRTL')).toBe('KRTL');
  });
});

describe('le lien envoyé', () => {
  it('dit la langue de l’aperçu, sauf en français où elle va de soi', () => {
    expect(inviteUrl('https://jeu.example', 'KRTL', 'fr')).toBe('https://jeu.example/j/KRTL');
    expect(inviteUrl('https://jeu.example', 'KRTL', 'nl')).toBe('https://jeu.example/j/KRTL?l=nl');
  });

  it('se recolle dans le champ de code', () => {
    expect(readCode(inviteUrl('https://jeu.example', 'KRTL', 'nl'))).toBe('KRTL');
  });
});

/**
 * « Copier le lien » dans le navigateur d'une messagerie : le presse-papiers y
 * est souvent refusé. Le bouton ne faisait alors rien et n'en disait rien.
 */
describe('copier le lien', () => {
  const press = async (writeText?: () => Promise<void>) => {
    vi.stubGlobal('location', { origin: 'https://jeu.example' });
    vi.stubGlobal('navigator', { userAgent: 'iPhone', clipboard: writeText && { writeText } });
    const buttons = mount(InviteButtons, { code: 'KRTL' });
    const [copy] = find(buttons.output(), (node) => node.type === Button);
    (copy.props.onClick as () => void)();
    await new Promise((resolve) => setTimeout(resolve));
    return find(buttons.output(), (node) => node.type === 'input').map((node) => node.props.value);
  };
  afterEach(() => void vi.unstubAllGlobals());

  it('refusé, le lien s’affiche pour être copié à la main', async () => {
    expect(await press(() => Promise.reject(new Error('refusé')))).toEqual(['https://jeu.example/j/KRTL']);
    expect(await press()).toEqual(['https://jeu.example/j/KRTL']);
  });

  it('accepté, rien de plus à l’écran', async () => {
    expect(await press(() => Promise.resolve())).toEqual([]);
  });
});
