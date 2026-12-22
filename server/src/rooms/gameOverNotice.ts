import { isBotId } from '@zapzap/shared';
import { describeError, log } from '../log';
import { pushLocale, type PUSH_LOCALES } from '../push/messages';
import type { Compose, PushPayload, PushService } from '../push/push';
import type { Room } from './Room';

/**
 * « La partie est finie » — pour ceux qui n'étaient pas là quand c'est arrivé.
 *
 * Dans une partie « chacun son heure », le dernier coup se joue presque toujours
 * en l'absence des autres. Sans un mot, la table qu'ils attendaient disparaît
 * de leur liste, et ils ne savent ni comment elle a fini ni qu'il faut en
 * rouvrir une.
 */
interface GameOverText {
  over: string;
  /** « Table ABCD », comme pour « c'est à vous ». */
  table: string;
  won: string;
  /** Premier à égalité : ils sont plusieurs à gagner. */
  shared: string;
  ranked: (rank: number, total: number) => string;
}

const EN_ORDINALS: Record<string, string> = { one: 'st', two: 'nd', few: 'rd' };

const TEXTS: Record<(typeof PUSH_LOCALES)[number], GameOverText> = {
  cs: {
    over: 'partie skončila',
    table: 'Stůl',
    won: 'výhra je tvoje!',
    shared: 'společná výhra!',
    // « ze dvou, ze tří, ze čtyř, ze šesti », mais « z pěti ».
    ranked: (rank, total) => `${rank}. místo ${total === 5 ? 'z' : 'ze'} ${total}.`,
  },
  da: { over: 'spillet er slut', table: 'Bord', won: 'du vandt!', shared: 'delt sejr!', ranked: (r, n) => `nr. ${r} af ${n}.` },
  de: { over: 'die Partie ist zu Ende', table: 'Tisch', won: 'du hast gewonnen!', shared: 'geteilter Sieg!', ranked: (r, n) => `Platz ${r} von ${n}.` },
  en: {
    over: 'the game is over',
    table: 'Table',
    won: 'you won!',
    shared: 'a shared win!',
    ranked: (rank, total) =>
      `you finished ${rank}${EN_ORDINALS[new Intl.PluralRules('en', { type: 'ordinal' }).select(rank)] ?? 'th'} of ${total}.`,
  },
  es: { over: 'la partida ha terminado', table: 'Mesa', won: '¡has ganado!', shared: '¡victoria compartida!', ranked: (r, n) => `has quedado ${r}.º de ${n}.` },
  fi: { over: 'peli on päättynyt', table: 'Pöytä', won: 'voitit!', shared: 'jaettu voitto!', ranked: (r, n) => `sijoituksesi: ${r}/${n}.` },
  fr: { over: 'la partie est finie', table: 'Table', won: 'vous avez gagné !', shared: 'victoire partagée !', ranked: (r, n) => `vous finissez ${r}ᵉ sur ${n}.` },
  it: { over: 'la partita è finita', table: 'Tavolo', won: 'hai vinto!', shared: 'vittoria condivisa!', ranked: (r, n) => `sei ${r}º su ${n}.` },
  nl: { over: 'het spel is afgelopen', table: 'Tafel', won: 'je hebt gewonnen!', shared: 'een gedeelde overwinning!', ranked: (r, n) => `je bent ${r}e van de ${n}.` },
  pl: { over: 'partia zakończona', table: 'Stół', won: 'wygrana jest Twoja!', shared: 'wspólna wygrana!', ranked: (r, n) => `${r}. miejsce na ${n}.` },
  pt: { over: 'o jogo acabou', table: 'Mesa', won: 'ganhou!', shared: 'vitória partilhada!', ranked: (r, n) => `ficou em ${r}.º de ${n}.` },
  ro: { over: 'partida s-a terminat', table: 'Masa', won: 'ai câștigat!', shared: 'victorie împărțită!', ranked: (r, n) => `ești pe locul ${r} din ${n}.` },
  sv: { over: 'partiet är slut', table: 'Bord', won: 'du vann!', shared: 'delad vinst!', ranked: (r, n) => `du kom på plats ${r} av ${n}.` },
};

/**
 * Le lien mène à l'historique, pas à la table : une partie finie que personne ne
 * regarde est rangée dans la minute, et son code resservira.
 */
export function gameOverMessage(
  rawLocale: string,
  code: string,
  { rank, total, shared }: { rank: number; total: number; shared: boolean },
): PushPayload {
  const text = TEXTS[pushLocale(rawLocale)];
  const won = shared ? text.shared : text.won;
  return {
    title: `ZapZap — ${text.over}`,
    body: `${text.table} ${code} — ${rank === 1 ? won : text.ranked(rank, total)}`,
    url: '/historique',
    table: code,
  };
}

/**
 * Prévient ceux qui n'ont pas vu la fin, chacun avec son rang.
 *
 * Mêmes règles que pour « c'est à vous » : jamais en direct, jamais un robot,
 * jamais quelqu'un qui a la table sous les yeux. Celui qui a abandonné n'attend
 * plus rien non plus. Celui qui a mis sa place en pause, si : il a demandé qu'on
 * joue pour lui, pas qu'on lui taise le résultat.
 *
 * Le dernier tour a souvent été annoncé moins d'un quart d'heure plus tôt :
 * l'avis se montre alors sans sonner, et sonne à la fin du silence. Si une autre
 * table attend le joueur à ce moment-là (`awaiting`), c'est elle qu'on lui dit :
 * elle est bloquée, alors que le résultat reste dans l'historique.
 */
export function notifyGameOver(
  push: Pick<PushService, 'notify'>,
  { state: { code, pace, players } }: Pick<Room, 'state'>,
  awaiting: (playerId: string) => Compose | null,
): void {
  if (pace !== 'async') return;
  const shared = players.filter((p) => p.finishRank === 1).length > 1;
  for (const { id, connected, forfeited, finishRank } of players) {
    if (isBotId(id) || connected || forfeited || finishRank === undefined) continue;
    const compose: Compose = (locale) => gameOverMessage(locale, code, { rank: finishRank, total: players.length, shared });
    push
      .notify(id, compose, () => awaiting(id) ?? compose)
      .catch((error) => log('error', 'push.failed', describeError(error)));
  }
}
