import { afterEach, describe, expect, it, vi } from 'vitest';
import { PushToggle } from '../src/components/PushToggle';
import { find, mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/**
 * Les notifications sur iPhone.
 *
 * Dans un onglet Safari, `PushManager` n'existe pas : le réglage disparaissait
 * sans un mot, et le joueur n'apprenait jamais qu'une icône sur l'écran
 * d'accueil suffit à les obtenir.
 */

const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

function on(userAgent: string, { installed = false, push = false } = {}) {
  vi.stubGlobal('navigator', { userAgent, platform: 'iPhone', standalone: installed, ...(push && { serviceWorker: {} }) });
  const Notification = { permission: 'default' };
  vi.stubGlobal('window', { matchMedia: () => ({ matches: installed }), ...(push && { PushManager: {}, Notification }) });
  vi.stubGlobal('Notification', Notification);
  return mount(PushToggle, {});
}
const button = (screen: ReturnType<typeof on>) => find(screen.output(), (node) => 'data-push-toggle' in node.props)[0];

afterEach(() => void vi.unstubAllGlobals());

describe('activer les notifications dans Safari sur iPhone', () => {
  it('le réglage est là, et n’explique rien tant qu’on ne le touche pas', () => {
    const screen = on(SAFARI);
    expect(button(screen)).toBeDefined();
    expect(screen.text()).not.toContain('écran d’accueil');
  });

  it('le toucher montre le geste exact, dans l’ordre', () => {
    const screen = on(SAFARI);
    (button(screen).props.onClick as () => void)();
    const steps = find(screen.output(), (node) => node.type === 'li').map((step) => JSON.stringify(step));
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain('Partager');
    expect(steps[1]).toContain('Sur l’écran d’accueil');
    expect(steps[2]).toContain('icône');
  });

  it.each([
    ['ouvert depuis l’icône, sans notifications possibles', SAFARI, { installed: true }],
    ['dans Chrome', SAFARI.replace('Version/26.0', 'CriOS/140.0'), {}],
    ['dans le navigateur d’une messagerie', SAFARI.replace(' Safari/604.1', ''), {}],
    ['sur un iPhone trop ancien pour les notifications', SAFARI.replace('Version/26.0', 'Version/16.3'), {}],
  ])('ne promet rien %s', (_, userAgent, options) => {
    expect(on(userAgent, options).output()).toBeNull();
  });

  it('ouvert depuis l’icône, le bouton demande l’autorisation comme partout', () => {
    const screen = on(SAFARI, { installed: true, push: true });
    expect(button(screen)).toBeDefined();
    expect(find(screen.output(), (node) => node.type === 'li')).toHaveLength(0);
  });
});
