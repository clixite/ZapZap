import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VARIANTS, type Card, type Rank, type Suit, type ZapVariants } from '@zapzap/shared';
import { LOCALES, detectLocale, initialLocale, locale, setLocale, t, type Locale } from '../src/i18n';
import { fr } from '../src/i18n/locales/fr';
import { describeCard } from '../src/components/CardFace';
import { cardName } from '../src/narration';
import glossary from '../src/i18n/GLOSSAIRE.md?raw';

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

/** Les notifications partent du serveur, dans la langue du téléphone et avec les mots des catalogues. */
type Notice = { title: string; body: string };
const { turnMessage, deadlineMessage, reportMessage, gameOverMessage } = Object.assign(
  {},
  ...Object.values(
    import.meta.glob(['../../server/src/push/messages.ts', '../../server/src/rooms/gameOverNotice.ts'], { eager: true }),
  ),
) as {
  turnMessage(locale: string, code: string, opponents: number): Notice;
  deadlineMessage(locale: string, code: string, leftMs: number): Notice;
  reportMessage(locale: string): Notice;
  gameOverMessage(locale: string, code: string, end: { rank: number; total: number; shared: boolean }): Notice;
};
const notices: Record<string, (code: Locale) => Notice[]> = {
  'c’est à vous': (code) => [1, 3, 5].map((n) => turnMessage(code, 'ABCD', n)),
  'bientôt exclu': (code) => [deadlineMessage(code, 'ABCD', 4 * 3_600_000)],
  signalement: (code) => [reportMessage(code)],
  'partie finie': (code) =>
    [1, 2].flatMap((rank) => [true, false].map((shared) => gameOverMessage(code, 'ABCD', { rank, total: 4, shared }))),
};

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
 * Un terme, un mot ; un registre par langue. Le portugais tutoyait dans les
 * règles et vouvoyait ailleurs, le néerlandais appelait la pioche « stok » ici et
 * « stapel » là.
 *
 * Les mots à écarter se lisent dans le glossaire : il n'y en a pas de copie ici.
 * On ne cherche que des mots proscrits, jamais des mots obligés, pour qu'une
 * phrase se reformule sans rien casser.
 */
describe('le glossaire', () => {
  const sections = new Map(
    glossary
      .split(/^## /m)
      .slice(1)
      .map((section): [string, { notion: string; banned: string[] }[]] => [
        section.slice(0, 2),
        [...section.matchAll(/^\| ([^|]+) \| [^|]+ \|([^|]*)\|$/gm)].slice(1).map(([, notion, banned]) => ({
          notion,
          banned: [...banned.matchAll(/`([^`]+)`/g)].map(([, term]) => term),
        })),
      ]),
  );

  /** `mot`, `mot*`, `*mot*`, ou `=Mot` : sa casse exacte, qui ne dit rien en tête de phrase. */
  function says(phrase: string, term: string): boolean {
    const [, exact, before, word, after] = /^(=?)(\*?)([^*]+)(\*?)$/.exec(term)!;
    const sign = new RegExp(`${before ? '' : '(?<!\\p{L})'}${word}${after ? '' : '(?!\\p{L})'}`, exact ? 'gu' : 'giu');
    const capital = exact && /^\p{Lu}/u.test(word);
    return [...phrase.matchAll(sign)].some(({ index }) => !capital || /[\p{L}\d,;—()»”] ?\**$/u.test(phrase.slice(0, index)));
  }

  /** Chaque réglage à l'opposé de la table de référence : les règles ont alors d'autres phrases. */
  const OTHER_TABLE: ZapVariants = { zapThreshold: 7, sameSuitRuns: false, minRun: 2, pickMiddle: true, rebound: false, jokers: true };

  /** Tout ce que le jeu dit dans une langue : son catalogue, et les notifications du serveur. */
  function everything(code: Locale): [string, string][] {
    const { sections: rules } = (catalogueOf(code) as typeof fr).rules;
    const said = [...leaves(catalogueOf(code)), ...leaves(rules(OTHER_TABLE), 'rules.autreTable')].map(([path, text]): [string, string] => {
      if (typeof text === 'string') return [path, text];
      return [path, [marks(text.length), ...[1, 3, 5].map((n) => marks(text.length).map(() => n))].map((args) => text(...args)).join(' / ')];
    });
    for (const [name, compose] of Object.entries(notices)) {
      for (const { title, body } of compose(code)) said.push([`serveur : ${name}`, `${title} / ${body}`]);
    }
    // « ty@przyklad.pl » n'est pas une phrase.
    return said.filter(([, phrase]) => !/^\S+@\S+$/.test(phrase));
  }

  /** L'invitation, c'est le joueur qui l'écrit à un ami ; « votre classement » parle à tout le groupe. */
  const OTHER_VOICE = new Set(['invite.text', 'leaderboard.title']);

  const slips = (code: Locale, about: 'registre' | 'vocabulaire') =>
    everything(code).flatMap(([path, phrase]) =>
      sections
        .get(code)!
        .filter(({ notion }) => (notion === 'registre') === (about === 'registre'))
        .flatMap(({ notion, banned }) => banned.map((term) => ({ notion, term })))
        .filter(({ term }) => says(phrase, term) && !(about === 'registre' && OTHER_VOICE.has(path)))
        .map(({ notion, term }) => `${path} — ${notion}, « ${term} » : ${phrase}`),
    );

  it('a les treize langues, et les mêmes notions pour chacune', () => {
    expect([...sections.keys()].sort()).toEqual([...LOCALES].sort());
    const notions = sections.get('fr')!.map(({ notion }) => notion);
    expect(notions.length).toBeGreaterThan(10);
    for (const [code, lines] of sections) expect([code, ...lines.map(({ notion }) => notion)]).toEqual([code, ...notions]);
  });

  it('reconnaît un mot entier, un début de mot, et la politesse à sa majuscule', () => {
    expect(['Van de stok.', 'Stok', 'De stokken'].map((phrase) => says(phrase, 'stok'))).toEqual([true, true, false]);
    expect(['Talonul', 'etalon'].map((phrase) => says(phrase, 'talon*'))).toEqual([true, false]);
    expect(['Wenn Sie ziehen', 'Sie liegen offen.', 'dass sie zieht'].map((phrase) => says(phrase, '=Sie'))).toEqual([true, false, false]);
    expect(['twoja kolej', 'Twoja kolej'].map((phrase) => says(phrase, '=twoja'))).toEqual([true, false]);
  });

  describe.each(LOCALES)('%s', (code) => {
    it('garde son registre du début à la fin', () => {
      expect(slips(code, 'registre')).toEqual([]);
    });

    it('dit un mot, et un seul, par terme du jeu', () => {
      expect(slips(code, 'vocabulaire')).toEqual([]);
    });
  });

  /** L'impératif familier est aussi la troisième personne : le glossaire ne peut pas l'écarter, la majuscule en tête de phrase le trahit. */
  it('le portugais ne tutoie pas non plus par ses verbes', () => {
    const FAMILIAR = [
      /(?<!\p{L})(podes|tenhas|tiras|marcas|levas|dás|vais|és|estás|seres|guardes|anuncies)(?!\p{L})/iu,
      /(?<!\p{L})(Põe|Toca|Pede|Abre|Tenta|Tira(?!-se)|Descarta|Larga|Conta(?= as )|Vem)(?!\p{L})/u,
    ];
    const familiar = everything('pt').filter(([path, phrase]) => path !== 'invite.text' && FAMILIAR.some((sign) => sign.test(phrase)));
    expect(familiar).toEqual([]);
  });

  /** Ce qui parle d'un autre joueur s'accorde encore : on ne cherche que la deuxième personne, là où elle se reconnaît. */
  it('ne donne pas de genre à qui on s’adresse', () => {
    const GENDERED: Partial<Record<Locale, RegExp>> = {
      fr: /vous (?:n’)?(?:êtes|serez|avez été|allez être)(?: pas)? \p{L}+[éiu]t?(?!\p{L})/iu,
      it: /(?<!\p{L})(?:sei|sarai|stai per essere)(?: stato)? \p{L}+[aiu][st]o(?!\p{L})/iu,
      es: /(?<!\p{L})qued(?:as|arás|ar) \p{L}+[ai]do(?!\p{L})/iu,
      pt: /(?:(?:^|: )foi|(?<!\p{L})será|(?<!\p{L})ser|e não é) \p{L}+[aií]do(?!\p{L})/iu,
      ro: /(?<!\p{L})(?:ești|ai fost|vei fi|să fii) \p{L}+[aiuo][st](?!\p{L})/iu,
      pl: /\p{L}ł(?:eś|byś)(?!\p{L})/iu,
      cs: /(?<!\p{L})(?:(?:abys|jsi)(?: \p{L}+)? \p{L}+l|\p{L}+l jsi|(?:jsi|budeš)(?: \p{L}+){0,2} \p{L}+[eá]n)(?!\p{L})/iu,
    };
    const found = LOCALES.flatMap((code) =>
      everything(code)
        .filter(([, phrase]) => GENDERED[code]?.test(phrase))
        .map(([path, phrase]) => `${code} ${path} : ${phrase}`),
    );
    expect(found).toEqual([]);
  });
});

/**
 * On annonce avec cinq points ou moins, jamais à partir de cinq : une seule
 * préposition suffit à dire la règle à l'envers, et le joueur attend alors une
 * main forte.
 */
describe('le seuil de l’annonce', () => {
  /** Ce qui dit « au plus », et ce qui dit « à partir de », dans chaque langue. */
  const LIMIT: Record<Locale, [atMost: string, from: string]> = {
    fr: ['au plus|ou moins', 'à partir de|dès|au moins|minimum'],
    nl: ['hoogstens|of minder', 'vanaf|minstens|of meer'],
    de: ['höchstens|oder weniger', 'ab|mindestens|oder mehr'],
    en: ['at most|or less', 'from|at least|or more'],
    da: ['højst|eller mindre', 'fra|mindst|eller mere'],
    sv: ['högst|eller mindre', 'från|minst|eller mer'],
    fi: ['enintään|tai alle|tai vähemmän', 'alkaen|vähintään|tai enemmän'],
    it: ['al massimo|o meno', 'a partire da|almeno|o più'],
    es: ['un máximo de|o menos', 'a partir de|desde|al menos|o más'],
    pt: ['no máximo|ou menos', 'a partir de|desde|pelo menos|ou mais'],
    ro: ['cel mult|sau mai puțin', 'de la|începând cu|cel puțin|sau mai mult'],
    cs: ['nejvýš|či míň|nebo míň', 'od|aspoň|nejméně|nebo víc'],
    pl: ['najwyżej|lub mniej', 'od|co najmniej|lub więcej'],
  };
  const says = (phrase: string, words: string) => new RegExp(`(?<!\\p{L})(${words})(?!\\p{L})`, 'iu').test(phrase);

  it.each(LOCALES)('%s : au plus tant de points, jamais à partir de', (code) => {
    const { lobby, parcours, tutorial, rules } = catalogueOf(code) as typeof fr;
    const [atMost, from] = LIMIT[code];
    for (const n of [5, 7] as const) {
      const table: ZapVariants = { zapThreshold: n, sameSuitRuns: true, minRun: 3, pickMiddle: false, rebound: true, jokers: false };
      const spoken = {
        salon: `${lobby.zapAt} ${lobby.points(n)}`,
        'règles de la table': parcours.ruleZap(n),
        tutoriel: tutorial.callBody(n),
        règles: rules.sections(table)[4].body[0],
      };
      for (const [where, phrase] of Object.entries(spoken)) {
        expect([where, phrase, phrase.includes(String(n)), says(phrase, atMost), says(phrase, from)]).toEqual([where, phrase, true, true, false]);
      }
    }
  });
});

/** Le joueur aveugle ne connaît ses cartes que par ces noms : ils se disent comme à une vraie table. */
describe('le nom des cartes', () => {
  const card = (suit: Suit, rank: number): Card => ({ suit, rank: rank as Rank });

  afterEach(() => setLocale('fr', false));

  /** Roi de cœur, valet de trèfle, as de pique, sept de carreau. */
  const SAID: Record<Locale, [string, string, string, string]> = {
    fr: ['Roi de cœur', 'Valet de trèfle', 'As de pique', '7 de carreau'],
    nl: ['hartenheer', 'klaverboer', 'schoppenaas', 'ruiten 7'],
    de: ['Herzkönig', 'Kreuzbube', 'Pikass', 'Karo 7'],
    en: ['King of hearts', 'Jack of clubs', 'Ace of spades', '7 of diamonds'],
    da: ['hjerter konge', 'klør knægt', 'spar es', 'ruder 7'],
    sv: ['hjärter kung', 'klöver knekt', 'spader ess', 'ruter 7'],
    fi: ['herttakuningas', 'ristijätkä', 'pataässä', 'ruutu 7'],
    it: ['Re di cuori', 'Fante di fiori', 'Asso di picche', '7 di quadri'],
    es: ['Rey de corazones', 'Jota de tréboles', 'As de picas', '7 de diamantes'],
    pt: ['Rei de copas', 'Valete de paus', 'Ás de espadas', '7 de ouros'],
    ro: ['Rege de inimă roșie', 'Valet de treflă', 'As de pică', '7 de romb'],
    cs: ['srdcový král', 'křížový kluk', 'pikové eso', 'kárová sedma'],
    pl: ['Król kier', 'Walet trefl', 'As pik', '7 karo'],
  };

  it.each(LOCALES)('%s : comme on les dit, et chacune son nom', async (code) => {
    await setLocale(code, false);
    expect([card('H', 13), card('C', 11), card('S', 1), card('D', 7)].map(cardName)).toEqual(SAID[code]);
    const deck = (['S', 'H', 'D', 'C'] as const).flatMap((suit) => Array.from({ length: 13 }, (_, i) => card(suit, i + 1)));
    expect(new Set(deck.map(cardName)).size).toBe(52);
    // À la table, le même nom, suivi de ce que la carte coûte.
    for (const one of deck) expect(describeCard(one).startsWith(`${cardName(one)}, `)).toBe(true);
  });

  it('en tchèque, la couleur s’accorde avec chacun des 52 rangs, et le joker reste seul', async () => {
    await setLocale('cs', false);
    const suit = (key: Suit) => Array.from({ length: 13 }, (_, i) => cardName(card(key, i + 1))).join(', ');
    expect([suit('S'), suit('H'), suit('D'), suit('C')]).toEqual([
      'pikové eso, piková dvojka, piková trojka, piková čtyřka, piková pětka, piková šestka, piková sedma, piková osma, piková devítka, piková desítka, pikový kluk, piková dáma, pikový král',
      'srdcové eso, srdcová dvojka, srdcová trojka, srdcová čtyřka, srdcová pětka, srdcová šestka, srdcová sedma, srdcová osma, srdcová devítka, srdcová desítka, srdcový kluk, srdcová dáma, srdcový král',
      'kárové eso, kárová dvojka, kárová trojka, kárová čtyřka, kárová pětka, kárová šestka, kárová sedma, kárová osma, kárová devítka, kárová desítka, kárový kluk, kárová dáma, kárový král',
      'křížové eso, křížová dvojka, křížová trojka, křížová čtyřka, křížová pětka, křížová šestka, křížová sedma, křížová osma, křížová devítka, křížová desítka, křížový kluk, křížová dáma, křížový král',
    ]);
    expect([describeCard(card('S', 1)), describeCard(card('H', 3)), describeCard(card('C', 12))]).toEqual([
      'pikové eso, 1 bod',
      'srdcová trojka, 3 body',
      'křížová dáma, 10 bodů',
    ]);
    expect([cardName(card('X', 0)), describeCard(card('X', 1))]).toEqual(['Žolík', 'Žolík, 0 bodů']);
  });

  /** « bere pikovou dámu » : le nom changerait de forme après le verbe. Après deux-points, il reste tel quel. */
  it.each(['cs', 'pl'] as const)('%s : une carte se nomme après deux-points, jamais derrière un verbe', (code) => {
    const { feed, spoken } = catalogueOf(code) as typeof fr;
    const phrases = [
      feed.plays('Zoé', 'CARTE'),
      spoken.playsTakes('Zoé', 'CARTE', 'CARTE'),
      spoken.takes('Zoé', 'CARTE'),
      spoken.drew('CARTE'),
      spoken.took('CARTE'),
      spoken.takeable('CARTE'),
      spoken.playedForYou('CARTE'),
      spoken.take('CARTE'),
    ];
    for (const phrase of phrases) expect(phrase.replaceAll(': CARTE', '')).not.toContain('CARTE');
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
