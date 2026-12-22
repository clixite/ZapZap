import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from './browser';

/**
 * Le lien a pu servir sans que la réponse nous parvienne. Pour rouvrir le compte,
 * l'appareil présente la même preuve qu'au premier essai.
 */

let sent: { link: string; proof: string }[];
const cut = async () => {
  throw new TypeError('Failed to fetch');
};

async function open(link: string): Promise<string> {
  const { verifyMagicLink } = await import('../src/api');
  await verifyMagicLink(link);
  return sent.at(-1)!.proof;
}

beforeEach(() => {
  vi.resetModules();
  fakeBrowser();
  sent = [];
  vi.stubGlobal('fetch', (path: string, init?: { headers?: Record<string, string> }) => {
    sent.push({ link: new URL(path, 'http://ici').searchParams.get('t')!, proof: init?.headers?.['x-zapzap-device'] ?? '' });
    return cut();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('la preuve de l’appareil', () => {
  const LINK = 'lien-recu-par-courriel-0123456789abcdef0001';

  it('est la même à chaque essai, y compris après un rechargement', async () => {
    const first = await open(LINK);
    expect(first).toMatch(/^[\w-]{43,}$/);
    expect(await open(LINK)).toBe(first);
    vi.resetModules();
    expect(await open(LINK)).toBe(first);
  });

  it('change avec le lien : elle ne suit pas l’appareil d’une connexion à l’autre', async () => {
    expect(await open('lien-recu-par-courriel-0123456789abcdef0002')).not.toBe(await open(LINK));
  });

  it('tient le temps de la page quand rien ne se range', async () => {
    vi.stubGlobal('localStorage', null);
    const first = await open(LINK);
    expect(first).toMatch(/^[\w-]{43,}$/);
    expect(await open(LINK)).toBe(first);
  });

  it('n’est pas partagée par deux appareils', async () => {
    const mine = await open(LINK);
    vi.resetModules();
    fakeBrowser();
    expect(await open(LINK)).not.toBe(mine);
  });
});
