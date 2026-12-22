import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VARIANTS, type ZapVariants } from '@zapzap/shared';
import { LOCALES, detectLocale, initialLocale, locale, setLocale, t, type Locale } from '../src/i18n';
import { fr } from '../src/i18n/locales/fr';

/**
 * Les treize catalogues, comparés au français — la langue de référence.
 *
 * TypeScript garantit déjà les clés d'un objet, mais pas tout : une fonction
 * qui ignore son paramètre compile, un tableau plus court aussi. Ce qui manque
 * alors, c'est le pseudo dans une phrase ou un paragraphe des règles, et
 * personne ne relit treize langues pour s'en apercevoir.
 */

type Leaf = string | ((...args: unknown[]) => string);

const modules = import.meta.glob<Record<string, unknown>>('../src/i18n/locales/*.ts', { eager: true });
const fileOf = (code: string) => `../src/i18n/locales/${code}.ts`;
const catalogueOf = (code: Locale): unknown => modules[fileOf(code)].default ?? modules[fileOf(code)][code];

/** Chaque texte du catalogue, par chemin : `table.menu`, `rules.sections.0.body.1`… */
function leaves(node: unknown, path = '', found = new Map<string, Leaf>()): Map<string, Leaf> {
  // Les règles dépendent de celles de la table : on les déplie sur la table de référence.
  if (path === 'rules.sections') node = (node as (v: ZapVariants) => unknown)(DEFAULT_VARIANTS);
  if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) leaves(value, path ? `${path}.${key}` : key, found);
  } else found.set(path, node as Leaf);
  return found;
}

const reference = leaves(fr);
const others = LOCALES.filter((code) => code !== 'fr');

/** Un marqueur par paramètre, reconnaissable où qu'il atterrisse dans la phrase. */
const marks = (count: number) => Array.from({ length: count }, (_, i) => `«${i}»`);

describe('les langues proposées', () => {
  it('ont toutes leur catalogue, et chaque catalogue est proposé', () => {
    expect(Object.keys(modules).sort()).toEqual(LOCALES.map(fileOf).sort());
  });
});

/**
 * Chaque texte écrit dans un catalogue, lu dans le code et non dans le résultat :
 * appelée une fois, une fonction ne montre qu'une de ses branches. Les morceaux
 * d'un gabarit se recollent autour d'un point, à la place de ce qu'on y insère.
 */
function written(code: Locale): string[] {
  const path = new URL(fileOf(code), import.meta.url);
  const source = ts.createSourceFile(code, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node)) found.push(node.text);
    if (ts.isTemplateExpression(node)) {
      found.push([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('•'));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Ce que chaque langue ne s'écrit jamais. Seulement ce qui y est certain. */
const NEVER: Partial<Record<Locale, RegExp>> = {
  // L'espace d'avant le signe est insécable, dans les guillemets aussi ; et il y en a toujours une.
  fr: / [:;?!»]|« |[\p{L}\d•)][;?!»]/u,
  // Le guillemet qui ouvre est le même que celui qui ferme.
  sv: /“|\s[:;?!]/,
  fi: /“|\s[:;?!]/,
  es: /\s[:;?!»]|«\s|^[^¿]*\?|^(?!!)[^¡]*!/,
};
/** Partout ailleurs le signe touche le mot : une espace y est un reste de français. */
const NO_SPACE = /\s[:;?!»]|«\s/;

it.each(LOCALES)('%s : aucun signe seul en début de ligne, et la ponctuation de la langue', (code) => {
  expect(written(code).filter((text) => (NEVER[code] ?? NO_SPACE).test(text))).toEqual([]);
});

describe.each(others)('%s, face au français', (code) => {
  const texts = leaves(catalogueOf(code));

  it('a les mêmes clés, ni plus ni moins', () => {
    expect([...texts.keys()].sort()).toEqual([...reference.keys()].sort());
  });

  it('a des textes là où il y a des textes, et aucun de vide', () => {
    const wrong = [...reference].filter(([path, model]) => {
      const text = texts.get(path);
      return typeof text !== typeof model || (typeof text === 'string' && text.trim() === '');
    });
    expect(wrong.map(([path]) => path)).toEqual([]);
  });

  it('place dans la phrase chaque paramètre que le français y place', () => {
    const missing: string[] = [];
    for (const [path, model] of reference) {
      const text = texts.get(path);
      if (typeof model !== 'function' || typeof text !== 'function') continue;
      /*
       * Au pluriel, puis au singulier : une langue a sa phrase pour « un seul »,
       * et c'est là qu'un pseudo se perd. On donne donc tour à tour la valeur 1
       * à chaque paramètre, en vérifiant ceux qui restent.
       */
      for (let single = -1; single < model.length; single++) {
        const args: unknown[] = marks(model.length);
        if (single >= 0) args[single] = 1;
        const expected = model(...args);
        const actual = text(...args);
        for (const mark of marks(model.length)) {
          if (expected.includes(mark) && !actual.includes(mark)) missing.push(`${path}(${args.join(', ')}) : ${actual}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('sait accorder tous les nombres qu’une partie peut produire', () => {
    const broken: string[] = [];
    for (const [path, text] of texts) {
      if (typeof text !== 'function') continue;
      for (let n = 0; n <= 130; n++) {
        const phrase: unknown = text(...Array.from({ length: text.length }, () => n));
        if (typeof phrase !== 'string' || /undefined|NaN|null|\[object/.test(phrase)) broken.push(`${path}(${n}) : ${phrase}`);
      }
    }
    expect(broken).toEqual([]);
  });
});

/**
 * « réagit » était écrit dans un composant : un lecteur d'écran le disait en
 * français à tout le monde. Un accent, ou un attribut parlant écrit en toutes
 * lettres, trahit presque toujours un texte resté hors des catalogues.
 */
describe('les composants', () => {
  const sources = import.meta.glob<string>('../src/**/*.tsx', { eager: true, query: '?raw', import: 'default' });

  it('ne contiennent aucun texte en dur', () => {
    const found = Object.entries(sources).flatMap(([file, source]) =>
      source
        .replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*/g, '')
        .split('\n')
        .filter((line) => /[à-ÿœ’«]|\b(aria-label|title|alt)="[^"]*\p{L}{2}/iu.test(line))
        .map((line) => `${file} : ${line.trim()}`),
    );
    expect(Object.keys(sources).length).toBeGreaterThan(30);
    expect(found).toEqual([]);
  });
});

/**
 * Un seul registre par langue : le portugais tutoyait dans les règles et le
 * profil, et vouvoyait partout ailleurs. Le message qu'on envoie à un ami
 * garde son « tu » : c'est le joueur qui parle, pas l'application.
 */
describe('le portugais', () => {
  const FAMILIAR = [
    /(?<!\p{L})(tu|te|ti|teus?|tuas?|contigo)(?!\p{L})/iu,
    /(?<!\p{L})(podes|tenhas|tiras|marcas|levas|dás|vais|és|estás|seres|guardes|anuncies)(?!\p{L})/iu,
    // L'impératif familier est aussi la troisième personne : seule la majuscule, en tête de phrase, les distingue.
    /(?<!\p{L})(Põe|Toca|Pede|Abre|Tenta|Tira(?!-se)|Descarta|Larga|Conta(?= as )|Vem)(?!\p{L})/u,
  ];

  it('dit « você » du début à la fin', () => {
    const slips = [...leaves(catalogueOf('pt'))].flatMap(([path, text]) => {
      if (path === 'invite.text') return [];
      const phrase = typeof text === 'string' ? text : text(...marks(text.length));
      return FAMILIAR.some((sign) => sign.test(phrase)) ? [`${path} : ${phrase}`] : [];
    });
    expect(slips).toEqual([]);
  });
});

describe('le choix de la langue', () => {
  let saved: Map<string, string>;
  const speak = (...languages: string[]) => vi.stubGlobal('navigator', { languages, language: languages[0] });

  beforeEach(() => {
    saved = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await setLocale('fr', false);
  });

  it('suit le téléphone, première langue connue d’abord', () => {
    speak('ja-JP', 'pt-PT', 'en-US');
    expect(detectLocale()).toBe('pt');
    speak('fr-BE');
    expect(detectLocale()).toBe('fr');
    speak('ja-JP');
    expect(detectLocale()).toBe('en');
  });

  it('retient ce que le joueur a choisi, contre l’avis du téléphone', async () => {
    speak('fr-BE');
    await setLocale('nl');
    expect(initialLocale()).toBe('nl');
    expect(locale()).toBe('nl');
    expect(t().home.playNow).not.toBe(fr.home.playNow);
  });

  it('un aperçu ne s’enregistre pas', async () => {
    speak('fr-BE');
    await setLocale('de', false);
    expect(locale()).toBe('de');
    expect(initialLocale()).toBe('fr');
  });

  it('se passe d’un stockage indisponible', async () => {
    const denied = () => {
      throw new Error('stockage refusé');
    };
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied });
    speak('it-IT');
    expect(initialLocale()).toBe('it');
    await setLocale('es');
    expect(t().home.playNow).not.toBe(fr.home.playNow);
  });
});
