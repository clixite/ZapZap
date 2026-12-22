import type { Request } from 'express';
import { z } from 'zod';
import { gameAvatar } from '@zapzap/shared';

/**
 * Le pseudo et l'avatar, tels que toute la table les verra.
 *
 * Un nom est affiché à des inconnus sur les tables publiques, et il sert à
 * savoir qui vient de jouer. Deux choses le trahissent : les caractères qui ne
 * se voient pas — ils font deux joueurs au même nom — et ceux qui retournent le
 * sens d'écriture, qui réordonnent aussi le texte autour. Le reste relève du
 * signalement, pas du filtre automatique.
 *
 * Tout ce qui est invisible n'est pas à jeter pour autant : le même caractère
 * de largeur nulle qui déguise un nom latin soude une famille d'émojis et
 * s'écrit au milieu d'un mot persan ou hindi. On retire donc d'abord ce qui n'a
 * jamais sa place, puis on juge les liants à leurs voisins.
 */

/** Contrôles, sens d'écriture, et tout « ignorable » qui n'est pas un liant. */
const NEVER_VISIBLE =
  /(?![\u200C\u200D\uFE00-\uFE0F\u180B-\u180D\u180F\u{E0020}-\u{E007F}\u{E0100}-\u{E01EF}])[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\uFFF9-\uFFFB]/gu;

/** Un émoji et ce qui peut le suivre avant une soudure : teinte, présentation. */
const EMOJI_BEFORE = '\\p{Extended_Pictographic}[\\u{1F3FB}-\\u{1F3FF}\\uFE0F]?';
/** Écritures où les liants se placent entre deux lettres et changent leur forme. */
const JOINING = ['Arabic', 'Syriac', 'Mongolian', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil']
  .concat(['Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Khmer', 'Myanmar', 'Tibetan'])
  .map((script) => `\\p{Script=${script}}`)
  .join('');

/** Les liants hors de leur place : ni émoji composé, ni lettre liée, ni variante. */
const STRAY_JOINER = new RegExp(
  [
    // Soudure (ZWJ) : gardée entre deux émojis, ou entre deux lettres qui se lient.
    `(?<!${EMOJI_BEFORE}(?=\\u200D\\p{Extended_Pictographic}))(?<![${JOINING}](?=\\u200D[${JOINING}]))\\u200D`,
    // Antiliant (ZWNJ) : gardé entre deux lettres qui se lieraient sans lui.
    `(?<![${JOINING}](?=\\u200C[${JOINING}]))\\u200C`,
    // Présentation d'émoji : gardée après un émoji, ou dans une touche de clavier.
    '(?<!\\p{Extended_Pictographic}[\\u{1F3FB}-\\u{1F3FF}]?)(?<![0-9#*](?=\\uFE0F\\u20E3))[\\uFE0E\\uFE0F]',
    // Variantes de tracé : gardées après un idéogramme, une lettre mongole ou birmane.
    '(?<![\\p{Script=Han}\\p{Script=Mongolian}\\p{Script=Myanmar}])[\\uFE00-\\uFE0D\\u180B-\\u180D\\u180F\\u{E0100}-\\u{E01EF}]',
    // Étiquettes : gardées dans les drapeaux régionaux (Écosse, Galles).
    '(?<!\\u{1F3F4}[\\u{E0020}-\\u{E007E}]*)[\\u{E0020}-\\u{E007F}]',
  ].join('|'),
  'gu',
);

export function cleanDisplayText(raw: string): string {
  return (
    raw
      .normalize('NFC')
      // Un retour à la ligne ou un blanc exotique est une séparation, pas du
      // vide : « Jean⏎Paul » devient « Jean Paul ». U+2800 est un braille sans
      // point, qu'Unicode ne range pas avec les espaces.
      .replace(/[\s\u2800]+/gu, ' ')
      .replace(NEVER_VISIBLE, '')
      .replace(STRAY_JOINER, '')
      .replace(/ +/g, ' ')
      .trim()
  );
}

/**
 * Longueur reçue avant nettoyage.
 *
 * Large — un nom honnête en écriture décomposée peut fondre de moitié — mais
 * bornée : le nettoyage ne doit pas parcourir un message entier du réseau.
 */
const RAW_MAX = 100;

const displayText = (max: number) =>
  z.string().max(RAW_MAX).transform(cleanDisplayText).pipe(z.string().min(1).max(max));

/** Partagé par la création de compte, `PATCH /api/me` et `profile:update`. */
export const profileSchema = z.object({
  pseudo: displayText(20),
  avatar: z
    .string()
    .max(RAW_MAX)
    .transform(gameAvatar)
    .refine((avatar) => avatar !== null),
});

/** Le français d'abord : c'est lui qui répond à un navigateur dont on ne parle pas la langue. */
const PLAYER = {
  fr: 'Joueur',
  cs: 'Hráč',
  da: 'Spiller',
  de: 'Spieler',
  en: 'Player',
  es: 'Jugador',
  fi: 'Pelaaja',
  it: 'Giocatore',
  nl: 'Speler',
  pl: 'Gracz',
  pt: 'Jogador',
  ro: 'Jucător',
  sv: 'Spelare',
};

/** Le nom d'un compte dont on ne sait rien encore. Le joueur en change dans son profil. */
export function neutralPseudo(req: Request): string {
  return PLAYER[(req.acceptsLanguages(Object.keys(PLAYER)) || 'fr') as keyof typeof PLAYER];
}
