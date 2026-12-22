import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Router } from 'express';
import type { GameState } from '@zapzap/shared';
import { config } from './config';
import { RateLimiter } from './rateLimit';
import { isRoomCode, normalizeCode } from './rooms/roomCodes';

/**
 * Ce qu'un lien d'invitation montre avant qu'on n'entre.
 *
 * Deux lecteurs, deux réponses : la messagerie, qui ne lit que l'en-tête HTML
 * de `/j/CODE` pour en faire un aperçu, et l'invité sans compte, à qui
 * l'application dit si la table a encore une chaise avant de l'inscrire.
 *
 * Aucune des deux ne nomme qui que ce soit : le lien se transfère, et ce qu'il
 * affiche est lisible par quiconque le reçoit.
 */

/** Ce que l'invitation a besoin de savoir d'une table. */
export interface InvitePort {
  get(code: string): { state: Pick<GameState, 'phase' | 'players' | 'maxPlayers'> } | undefined;
}

export type InviteStatus = 'open' | 'full' | 'started' | 'unknown';

/**
 * Une demande par invité suffit ; trente d'un coup, c'est tout un café derrière
 * la même box. Au-delà, quelqu'un essaie des codes au hasard.
 */
const newLimiter = () => new RateLimiter(30, 1 / 2);

interface Words {
  locale: string;
  join: (code: string) => string;
  title: string;
  description: string;
}

/**
 * L'aperçu, dans la langue de celui qui invite.
 *
 * Le robot de la messagerie ne dit rien de celle du destinataire. Le lien porte
 * donc `?l=`, ajouté par le bouton d'invitation ; le français est la référence.
 */
const WORDS: Record<string, Words> = {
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

/** Le client compilé, vu de `src/` comme de `dist/`. */
const CLIENT_DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../../client/dist');

function statusOf(rooms: InvitePort | null, code: string): InviteStatus {
  const room = isRoomCode(code) ? rooms?.get(code) : undefined;
  // Partie finie : la revanche ouvre un autre code, celui-ci ne mène plus à rien.
  if (!room || room.state.phase === 'game-over') return 'unknown';
  if (room.state.phase !== 'lobby') return 'started';
  return room.state.players.length < room.state.maxPlayers ? 'open' : 'full';
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]);

/** L'en-tête de la page du jeu, avec de quoi dessiner un aperçu. Le reste ne bouge pas. */
function withPreview(html: string, site: string, lang: string, code: string | null): string {
  const words = WORDS[lang];
  const title = code ? words.join(code) : words.title;
  const address = `${site}/${code ? `j/${code}` : ''}${lang === 'fr' ? '' : `?l=${lang}`}`;
  const tags: [attribute: 'property' | 'name', key: string, value: string][] = [
    ['name', 'description', words.description],
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', 'ZapZap'],
    ['property', 'og:title', title],
    ['property', 'og:description', words.description],
    ['property', 'og:url', address],
    ['property', 'og:locale', words.locale],
    ['property', 'og:image', `${site}/icons/invitation.jpg`],
    ['property', 'og:image:type', 'image/jpeg'],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['property', 'og:image:alt', words.title],
    ['name', 'twitter:card', 'summary_large_image'],
  ];
  const head = [
    `<title>${escapeHtml(title)}</title>`,
    ...tags.map(([attribute, key, value]) => `<meta ${attribute}="${key}" content="${escapeHtml(value)}" />`),
  ].join('\n    ');
  // Par fonction : dans une chaîne de remplacement, `$&` aurait un sens.
  return html.replace(/\s*<meta name="description"[^>]*>/, '').replace(/<title>[^<]*<\/title>/, () => head);
}

export function inviteRoutes(
  getRooms: () => InvitePort | null,
  { dist = CLIENT_DIST, publicUrl = config.publicUrl } = {},
): Router {
  const router = express.Router();
  const site = publicUrl.replace(/\/+$/, '');
  const asks = newLimiter();
  const previews = newLimiter();

  /**
   * L'état d'une table, avant l'inscription.
   *
   * Découvrir qu'elle n'existe plus juste après avoir choisi un nom et un
   * avatar, c'est la pire première impression possible.
   */
  router.get('/api/invite/:code', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!asks.allow(req.ip ?? 'unknown')) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    res.json({ status: statusOf(getRooms(), normalizeCode(req.params.code)) });
  });

  router.get('/j/:code', async (req, res, next) => {
    // Relu à chaque fois : un en-tête gardé d'avant une compilation nommerait
    // des fichiers qui n'existent plus. Client absent : au suivant de répondre.
    const html = await readFile(join(dist, 'index.html'), 'utf8').catch(() => null);
    if (html === null) return next();

    const code = normalizeCode(req.params.code);
    const lang = typeof req.query.l === 'string' && Object.hasOwn(WORDS, req.query.l) ? req.query.l : 'fr';
    // Trop de demandes : la page s'ouvre quand même, elle cesse seulement de
    // dire quels codes existent.
    const open = previews.allow(req.ip ?? 'unknown') && statusOf(getRooms(), code) === 'open';
    res.set('Cache-Control', 'no-cache').type('html').send(withPreview(html, site, lang, open ? code : null));
  });

  return router;
}
