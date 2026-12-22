import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCALES, initI18n, initialLocale, locale, setLocale } from '../src/i18n';
import { pageAt, rulesPath } from '../src/i18n/addresses';
import { rulesPages } from '../src/prerender';
import { CATALOGUES } from './catalogues';

/**
 * Les adresses qu'un moteur de recherche connaît : `/nl`, `/nl/spelregels`.
 *
 * Qui arrive par l'une d'elles a lu un titre néerlandais : l'application doit
 * s'ouvrir dans cette langue, sans la retenir comme un choix qu'il n'a pas fait.
 */

describe('les adresses par langue', () => {
  it('mènent à l’accueil ou aux règles, et nulle part ailleurs', () => {
    expect(pageAt('/nl')).toEqual({ lang: 'nl', page: 'home' });
    expect(pageAt('/nl/spelregels')).toEqual({ lang: 'nl', page: 'rules' });
    expect(pageAt('/NL/Spelregels/')).toEqual({ lang: 'nl', page: 'rules' });
    for (const other of ['/', '/xx', '/nl/regles', '/nl/spelregels/plus', '/fin/KRTL', '/regles']) expect(pageAt(other)).toBeNull();
  });

  it('sont toutes différentes, et s’écrivent sans accent', () => {
    const paths = LOCALES.map(rulesPath);
    expect(new Set(paths).size).toBe(13);
    for (const path of paths) expect(path).toMatch(/^\/[a-z]{2}\/[a-z]+$/);
  });
});

describe('la langue d’arrivée', () => {
  let saved: Map<string, string>;
  beforeEach(() => {
    saved = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    });
    vi.stubGlobal('navigator', { languages: ['en-GB'], language: 'en-GB' });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await setLocale('fr', false);
  });
  const arriveAt = (pathname: string) => vi.stubGlobal('location', { pathname });

  it('est celle de l’adresse, avant celle du téléphone', async () => {
    arriveAt('/nl/spelregels');
    await initI18n();
    expect(locale()).toBe('nl');
    expect(saved.size).toBe(0);
  });

  it('mais jamais contre un choix déjà fait', () => {
    saved.set('zapzap.locale', 'de');
    arriveAt('/nl');
    expect(initialLocale()).toBe('de');
  });

  it('n’est pas celle d’une invitation : son lien ne porte que la langue de l’hôte', () => {
    arriveAt('/j/KRTL');
    expect(initialLocale()).toBe('en');
    arriveAt('/fin/KRTL');
    expect(initialLocale()).toBe('en');
  });
});

describe('les règles rendues à la compilation', () => {
  it('sont lisibles sans script dans les 13 langues', async () => {
    const pages = await rulesPages();
    expect(Object.keys(pages).sort()).toEqual([...LOCALES].sort());
    for (const lang of LOCALES) {
      const { path, title, description, body } = pages[lang];
      const { rules } = CATALOGUES[lang];
      expect(path).toBe(rulesPath(lang));
      expect(title).toBe(`${rules.title} — ZapZap`);
      expect(description.startsWith(rules.subtitle)).toBe(true);
      expect(description).not.toMatch(/[*~]/);
      expect(body).toMatch(/<h1[^>]*>/);
      expect(body.match(/<h2/g)!.length).toBeGreaterThan(5);
    }
    expect(pages.nl.body).toContain(CATALOGUES.nl.rules.title);
    expect(pages.nl.body).not.toContain(CATALOGUES.fr.rules.title);
  });
});
