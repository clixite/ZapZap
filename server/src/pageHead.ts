/**
 * L'en-tête d'une page, tel que le lisent ceux qui n'exécutent pas de script.
 *
 * La compilation du client n'écrit qu'un `index.html`, en français. Messageries
 * et moteurs de recherche n'en verront jamais d'autre : le serveur y met donc,
 * au moment de répondre, la langue, le titre et l'adresse de la page demandée.
 */

interface Words {
  locale: string;
  join: (code: string) => string;
  title: string;
  description: string;
}

/** Ce que le site dit de lui, dans chaque langue. Le français est la référence. */
export const WORDS: Record<string, Words> = {
  cs: {
    locale: 'cs_CZ',
    join: (code) => `Přisedni ke stolu ${code} na ZapZap`,
    title: 'ZapZap, karetní hra, kde vyhrává nejnižší skóre',
    description: 'Pro 2 až 6 hráčů, každý na svém telefonu. Vyber si jméno a hraj, nic se neinstaluje.',
  },
  da: {
    locale: 'da_DK',
    join: (code) => `Sæt dig ved bord ${code} på ZapZap`,
    title: 'ZapZap, kortspillet hvor den laveste vinder',
    description: '2 til 6 spillere, hver på sin egen telefon. Vælg et navn og spil: intet at installere.',
  },
  de: {
    locale: 'de_DE',
    join: (code) => `Komm an Tisch ${code} bei ZapZap`,
    title: 'ZapZap, das Kartenspiel, bei dem die niedrigste Punktzahl gewinnt',
    description: 'Für 2 bis 6 Spieler, alle am eigenen Handy. Namen wählen und losspielen, ohne Installation.',
  },
  en: {
    locale: 'en_GB',
    join: (code) => `Join table ${code} on ZapZap`,
    title: 'ZapZap, the card game where the lowest score wins',
    description: '2 to 6 players, each on their own phone. Pick a name and play: nothing to install.',
  },
  es: {
    locale: 'es_ES',
    join: (code) => `Únete a la mesa ${code} en ZapZap`,
    title: 'ZapZap, el juego de cartas donde gana el más bajo',
    description: 'De 2 a 6 jugadores, cada cual en su móvil. Elige un nombre y juega: no hay nada que instalar.',
  },
  fi: {
    locale: 'fi_FI',
    join: (code) => `Liity pöytään ${code} ZapZapissa`,
    title: 'ZapZap, korttipeli jossa pienin pistemäärä voittaa',
    description: '2–6 pelaajaa, jokainen omalla puhelimellaan. Valitse nimi ja pelaa, mitään ei tarvitse asentaa.',
  },
  fr: {
    locale: 'fr_FR',
    join: (code) => `Rejoignez la table ${code} sur ZapZap`,
    title: 'ZapZap, le jeu de cartes où le plus bas gagne',
    description: 'De 2 à 6 joueurs, chacun sur son téléphone. Choisissez un nom et jouez : rien à installer.',
  },
  it: {
    locale: 'it_IT',
    join: (code) => `Unisciti al tavolo ${code} su ZapZap`,
    title: 'ZapZap, il gioco di carte dove vince il più basso',
    description: 'Da 2 a 6 giocatori, ognuno sul proprio telefono. Scegli un nome e gioca: niente da installare.',
  },
  nl: {
    locale: 'nl_NL',
    join: (code) => `Schuif aan bij tafel ${code} op ZapZap`,
    title: 'ZapZap, het kaartspel waarin de laagste wint',
    description: 'Met 2 tot 6 spelers, elk op een eigen telefoon. Kies een naam en speel: niets te installeren.',
  },
  pl: {
    locale: 'pl_PL',
    join: (code) => `Dołącz do stołu ${code} w ZapZap`,
    title: 'ZapZap, gra karciana, w której wygrywa najniższy wynik',
    description: 'Od 2 do 6 graczy, każdy na swoim telefonie. Wybierz imię i graj, bez instalowania.',
  },
  pt: {
    locale: 'pt_PT',
    join: (code) => `Junte-se à mesa ${code} no ZapZap`,
    title: 'ZapZap, o jogo de cartas em que ganha o mais baixo',
    description: 'De 2 a 6 jogadores, cada um no seu telemóvel. Escolha um nome e jogue: nada para instalar.',
  },
  ro: {
    locale: 'ro_RO',
    join: (code) => `Vino la masa ${code} pe ZapZap`,
    title: 'ZapZap, jocul de cărți în care câștigă cel mai mic scor',
    description: 'Între 2 și 6 jucători, fiecare pe telefonul lui. Alege un nume și joacă: nimic de instalat.',
  },
  sv: {
    locale: 'sv_SE',
    join: (code) => `Sätt dig vid bord ${code} på ZapZap`,
    title: 'ZapZap, kortspelet där lägst vinner',
    description: '2 till 6 spelare, var och en på sin telefon. Välj ett namn och spela: inget att installera.',
  },
};

export const LANGUAGES = Object.keys(WORDS);

/** L'accueil, dans une langue. Le français a l'adresse nue : c'est celle que tout le monde a déjà. */
export const homeOf = (lang: string) => (lang === 'fr' ? '/' : `/${lang}`);

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]);

export interface Page {
  lang: string;
  title: string;
  description: string;
  /** L'adresse de la page, sans le domaine : il vient de la configuration. */
  path: string;
  /**
   * La même page dans les autres langues, elle comprise. Seules les pages faites
   * pour être trouvées en ont : c'est ce qui leur vaut une adresse canonique.
   */
  siblings?: Record<string, string>;
  /** Le contenu, déjà rendu, que l'application remplacera en démarrant. */
  body?: string;
}

/** La page du jeu avec cet en-tête-là. Le reste ne bouge pas. */
export function withHead(html: string, site: string, { lang, title, description, path, siblings, body }: Page): string {
  const tags: [attribute: 'property' | 'name', key: string, value: string][] = [
    ['name', 'description', description],
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', 'ZapZap'],
    ['property', 'og:title', title],
    ['property', 'og:description', description],
    ['property', 'og:url', site + path],
    ['property', 'og:locale', WORDS[lang].locale],
    ['property', 'og:image', `${site}/icons/invitation.jpg`],
    ['property', 'og:image:type', 'image/jpeg'],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['property', 'og:image:alt', WORDS[lang].title],
    ['name', 'twitter:card', 'summary_large_image'],
  ];
  const links = siblings
    ? [
        `<link rel="canonical" href="${escapeHtml(site + path)}" />`,
        ...Object.entries(siblings).map(
          ([code, address]) => `<link rel="alternate" hreflang="${code}" href="${escapeHtml(site + address)}" />`,
        ),
      ]
    : [];
  const head = [
    `<title>${escapeHtml(title)}</title>`,
    ...tags.map(([attribute, key, value]) => `<meta ${attribute}="${key}" content="${escapeHtml(value)}" />`),
    ...links,
  ].join('\n    ');
  // Par fonction : dans une chaîne de remplacement, `$&` aurait un sens.
  return html
    .replace(/<html lang="[^"]*"/, () => `<html lang="${lang}"`)
    .replace(/\s*<meta name="description"[^>]*>/, '')
    .replace(/<title>[^<]*<\/title>/, () => head)
    .replace('<div id="root"></div>', () => `<div id="root">${body ?? ''}</div>`);
}
