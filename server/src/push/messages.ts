import type { PushPayload } from './push';

/**
 * « C'est à toi », dans la langue de l'appareil abonné.
 *
 * Les catalogues du client ne sont pas importés : ils tireraient toute
 * l'interface dans le serveur pour deux phrases. Le vocabulaire, lui, en vient
 * mot pour mot — « jij bent aan zet », « Twoja kolej » — pour que la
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
  /** « Plus que 4 heures pour jouer » : la durée arrive déjà accordée. */
  timeLeft: (time: string) => string;
  orExpelled: string;
  /** Pour l'éditeur seulement (reportNotice.ts) : ni qui, ni quoi. */
  report: string;
}

const TEXTS = {
  cs: {
    yourTurn: 'jsi na řadě',
    table: 'Stůl',
    waiting: { one: 'soupeř čeká', few: 'soupeři čekají', other: 'soupeřů čeká' },
    timeLeft: (time) => `máš ještě ${time} na tah`,
    orExpelled: 'zahraj, jinak budeš z partie vyloučen',
    report: 'Nahlášení k vyřízení',
  },
  da: {
    yourTurn: 'det er din tur',
    table: 'Bord',
    waiting: { one: 'modstander venter på dig', other: 'modstandere venter på dig' },
    timeLeft: (time) => `du har ${time} tilbage til at spille`,
    orExpelled: 'spil, ellers bliver du udelukket fra spillet',
    report: 'En anmeldelse at se på',
  },
  de: {
    yourTurn: 'du bist dran',
    table: 'Tisch',
    waiting: { one: 'Gegner wartet auf dich', other: 'Gegner warten auf dich' },
    timeLeft: (time) => `noch ${time} zum Spielen`,
    orExpelled: 'spiel, sonst wirst du aus der Partie ausgeschlossen',
    report: 'Eine Meldung zu bearbeiten',
  },
  en: {
    yourTurn: 'it’s your turn',
    table: 'Table',
    waiting: { one: 'opponent is waiting for you', other: 'opponents are waiting for you' },
    timeLeft: (time) => `${time} left to play`,
    orExpelled: 'play, or you will be removed from the game',
    report: 'A report to review',
  },
  es: {
    yourTurn: 'te toca',
    table: 'Mesa',
    waiting: { one: 'rival te espera', other: 'rivales te esperan' },
    timeLeft: (time) => `te quedan ${time} para jugar`,
    orExpelled: 'juega o quedarás expulsado de la partida',
    report: 'Una denuncia por revisar',
  },
  fi: {
    yourTurn: 'sinun vuorosi',
    table: 'Pöytä',
    waiting: { one: 'vastustaja odottaa sinua', other: 'vastustajaa odottaa sinua' },
    timeLeft: (time) => `sinulla on ${time} aikaa pelata`,
    orExpelled: 'pelaa, muuten sinut poistetaan pelistä',
    report: 'Ilmoitus odottaa käsittelyä',
  },
  fr: {
    yourTurn: 'c’est à vous',
    table: 'Table',
    waiting: { one: 'adversaire vous attend', other: 'adversaires vous attendent' },
    timeLeft: (time) => `plus que ${time} pour jouer`,
    orExpelled: 'jouez, sinon vous serez exclu de la partie',
    report: 'Un signalement à traiter',
  },
  it: {
    yourTurn: 'tocca a te',
    table: 'Tavolo',
    waiting: { one: 'avversario ti aspetta', other: 'avversari ti aspettano' },
    timeLeft: (time) => `hai ancora ${time} per giocare`,
    orExpelled: 'gioca, o sarai escluso dalla partita',
    report: 'Una segnalazione da esaminare',
  },
  nl: {
    yourTurn: 'jij bent aan zet',
    table: 'Tafel',
    waiting: { one: 'tegenstander wacht op je', other: 'tegenstanders wachten op je' },
    timeLeft: (time) => `nog ${time} om te spelen`,
    orExpelled: 'speel, anders word je uit het spel gezet',
    report: 'Een melding om te bekijken',
  },
  pl: {
    yourTurn: 'Twoja kolej',
    table: 'Stół',
    waiting: {
      one: 'przeciwnik czeka na Ciebie',
      few: 'przeciwnicy czekają na Ciebie',
      other: 'przeciwników czeka na Ciebie',
    },
    timeLeft: (time) => `masz jeszcze ${time} na ruch`,
    orExpelled: 'zagraj, inaczej grozi Ci wykluczenie z partii',
    report: 'Zgłoszenie do rozpatrzenia',
  },
  pt: {
    yourTurn: 'é a sua vez',
    table: 'Mesa',
    waiting: { one: 'adversário está à sua espera', other: 'adversários estão à sua espera' },
    timeLeft: (time) => `ainda tem ${time} para jogar`,
    orExpelled: 'jogue ou será excluído do jogo',
    report: 'Uma denúncia para analisar',
  },
  ro: {
    yourTurn: 'e rândul tău',
    table: 'Masa',
    waiting: { one: 'adversar te așteaptă', other: 'adversari te așteaptă' },
    timeLeft: (time) => `mai ai ${time} ca să joci`,
    orExpelled: 'joacă, altfel vei fi exclus din partidă',
    report: 'O raportare de analizat',
  },
  sv: {
    yourTurn: 'det är din tur',
    table: 'Bord',
    waiting: { one: 'motståndare väntar på dig', other: 'motståndare väntar på dig' },
    timeLeft: (time) => `du har ${time} kvar att spela`,
    orExpelled: 'spela, annars utesluts du ur partiet',
    report: 'En anmälan att gå igenom',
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
    table: code,
  };
}

/**
 * « Il vous reste tant de temps », avant l'exclusion.
 *
 * Une durée, pas une heure : l'appareil donne sa langue, pas son fuseau. Elle
 * s'arrondit vers le bas, à la minute du balayage près — promettre plus que ce
 * qu'il reste ferait exclure quelqu'un qui revient à temps. Sous deux heures on
 * compte en minutes, ce qui évite aussi d'accorder « une heure » dans une phrase
 * qui, en polonais ou en tchèque, la voudrait à un autre cas.
 */
export function deadlineMessage(rawLocale: string, code: string, leftMs: number): PushPayload {
  const locale = pushLocale(rawLocale);
  const text: TurnText = TEXTS[locale];
  const minutes = Math.floor(leftMs / 60_000) + 1;
  const [count, unit] = minutes >= 120 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 5) * 5, 'minute'];
  const time = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(count);
  return {
    title: `ZapZap — ${text.timeLeft(time)}`,
    body: `${text.table} ${code} — ${text.orExpelled}.`,
    url: `/table/${code}`,
    table: code,
  };
}

/** Son étiquette à elle : elle ne remplace pas une table qui attend, et aucune ne la remplace. */
export function reportMessage(rawLocale: string): PushPayload {
  return { title: 'ZapZap', body: TEXTS[pushLocale(rawLocale)].report, url: '/', table: 'signalements' };
}
