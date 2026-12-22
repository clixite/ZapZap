import type { PushPayload } from './push';

/**
 * « C'est à toi », dans la langue de l'appareil abonné.
 *
 * Les catalogues du client ne sont pas importés : ils tireraient toute
 * l'interface dans le serveur pour deux phrases. Le vocabulaire, lui, en vient
 * mot pour mot — « jij bent aan zet », « twoja kolej » — pour que la
 * notification parle comme l'application qu'elle rouvre, tutoiement compris.
 *
 * Trois formes de pluriel suffisent aux treize langues, d'où `Intl.PluralRules`
 * plutôt qu'un `n > 1` : en polonais et en tchèque, « 3 adversaires » et
 * « 5 adversaires » ne s'écrivent pas pareil.
 */
interface TurnText {
  yourTurn: string;
  /** « Table ABCD », tel que la langue nomme une table par son code. */
  table: string;
  /** « 3 adversaires vous attendent », selon la catégorie de pluriel. */
  waiting: { one: string; few?: string; other: string };
}

const TEXTS = {
  cs: {
    yourTurn: 'jsi na řadě',
    table: 'Stůl',
    waiting: { one: 'soupeř čeká', few: 'soupeři čekají', other: 'soupeřů čeká' },
  },
  da: {
    yourTurn: 'det er din tur',
    table: 'Bord',
    waiting: { one: 'modstander venter på dig', other: 'modstandere venter på dig' },
  },
  de: {
    yourTurn: 'du bist dran',
    table: 'Tisch',
    waiting: { one: 'Gegner wartet auf dich', other: 'Gegner warten auf dich' },
  },
  en: {
    yourTurn: 'it’s your turn',
    table: 'Table',
    waiting: { one: 'opponent is waiting for you', other: 'opponents are waiting for you' },
  },
  es: {
    yourTurn: 'te toca',
    table: 'Mesa',
    waiting: { one: 'rival te espera', other: 'rivales te esperan' },
  },
  fi: {
    yourTurn: 'sinun vuorosi',
    table: 'Pöytä',
    waiting: { one: 'vastustaja odottaa sinua', other: 'vastustajaa odottaa sinua' },
  },
  fr: {
    yourTurn: 'c’est à vous',
    table: 'Table',
    waiting: { one: 'adversaire vous attend', other: 'adversaires vous attendent' },
  },
  it: {
    yourTurn: 'tocca a te',
    table: 'Tavolo',
    waiting: { one: 'avversario ti aspetta', other: 'avversari ti aspettano' },
  },
  nl: {
    yourTurn: 'jij bent aan zet',
    table: 'Tafel',
    waiting: { one: 'tegenstander wacht op je', other: 'tegenstanders wachten op je' },
  },
  pl: {
    yourTurn: 'twoja kolej',
    table: 'Stół',
    waiting: {
      one: 'przeciwnik czeka na ciebie',
      few: 'przeciwnicy czekają na ciebie',
      other: 'przeciwników czeka na ciebie',
    },
  },
  pt: {
    yourTurn: 'é a sua vez',
    table: 'Mesa',
    waiting: { one: 'adversário está à sua espera', other: 'adversários estão à sua espera' },
  },
  ro: {
    yourTurn: 'e rândul tău',
    table: 'Masa',
    waiting: { one: 'adversar te așteaptă', other: 'adversari te așteaptă' },
  },
  sv: {
    yourTurn: 'det är din tur',
    table: 'Bord',
    waiting: { one: 'motståndare väntar på dig', other: 'motståndare väntar på dig' },
  },
} satisfies Record<string, TurnText>;

type PushLocale = keyof typeof TEXTS;

export const PUSH_LOCALES = Object.keys(TEXTS) as PushLocale[];

/**
 * La langue enregistrée avec l'abonnement, ramenée à une langue qu'on parle.
 *
 * Le français sert de secours, comme dans l'application : une valeur inconnue
 * — client plus récent que le serveur, ligne ancienne — doit donner une
 * notification, pas une erreur.
 */
export function pushLocale(raw: string): PushLocale {
  const base = raw.toLowerCase().split('-')[0];
  return Object.hasOwn(TEXTS, base) ? (base as PushLocale) : 'fr';
}

export function turnMessage(rawLocale: string, code: string, opponents: number): PushPayload {
  const locale = pushLocale(rawLocale);
  const text: TurnText = TEXTS[locale];
  // « many » (polonais, 5 et plus) partage la forme « other » : on ne garde la
  // distinction que là où elle change le mot.
  const category = new Intl.PluralRules(locale).select(opponents);
  const waiting =
    category === 'one' ? text.waiting.one : category === 'few' ? (text.waiting.few ?? text.waiting.other) : text.waiting.other;
  return {
    title: `ZapZap — ${text.yourTurn}`,
    body: `${text.table} ${code} — ${opponents} ${waiting}.`,
    url: `/table/${code}`,
  };
}
