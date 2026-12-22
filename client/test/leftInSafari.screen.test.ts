import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignIn } from '../src/components/SignIn';
import { fakeBrowser } from './browser';
import { closeScreens, openScreen, settle } from './screen';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);

/**
 * La reprise n'a rien donné, et l'application installée propose un nouveau
 * compte. Celui de Safari existe toujours : il faut le dire avant.
 */

const iphone = (version: string) =>
  `Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148`;

async function signUp(userAgent: string, installed: boolean): Promise<string> {
  fakeBrowser();
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { userAgent, vendor: 'Apple Computer, Inc.', platform: 'iPhone', standalone: installed });
  const screen = openScreen(() => SignIn({ onSubmit: async () => {} }));
  await settle();
  return screen.text();
}

afterEach(() => {
  closeScreens();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('l’inscription, dans l’application posée sur l’écran d’accueil', () => {
  it.each(['17_2', '17_2_1', '18_6', '26_0'])('iOS %s : le compte est dans Safari, et voici comment le reprendre', async (version) => {
    const text = await signUp(iphone(version), true);
    expect(text).toContain('Votre compte y est resté');
    expect(text).toContain('ajoutez-le de nouveau');
  });

  it.each(['15_8', '16_7_10', '17_1_2'])('iOS %s ne copie rien : on ne promet pas un geste inutile', async (version) => {
    const text = await signUp(iphone(version), true);
    expect(text).toContain('Votre compte y est resté');
    expect(text).toContain('continuez dans Safari');
    expect(text).not.toContain('ajoutez-le de nouveau');
  });

  it('dans Safari même, rien à dire', async () => {
    expect(await signUp(iphone('18_6'), false)).not.toContain('Votre compte');
  });
});
