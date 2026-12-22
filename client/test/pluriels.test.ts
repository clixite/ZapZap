import { describe, expect, it } from 'vitest';
import type { Messages } from '../src/i18n';
import { CATALOGUES } from './catalogues';

/** Pour 1, 2, 5 et 22 : de quoi distinguer les formes de toutes nos langues. */
const COUNTS = [1, 2, 5, 22];

const FORMS: Record<string, { point: string[]; card: string[]; round: string[]; game: string[] }> = {
  cs: { point: ['bod', 'body', 'bodů', 'bodů'], card: ['karta', 'karty', 'karet', 'karet'], round: ['kolo', 'kola', 'kol', 'kol'], game: ['partie', 'partie', 'partií', 'partií'] },
  da: { point: ['point', 'point', 'point', 'point'], card: ['kort', 'kort', 'kort', 'kort'], round: ['runde', 'runder', 'runder', 'runder'], game: ['spil', 'spil', 'spil', 'spil'] },
  de: { point: ['Punkt', 'Punkte', 'Punkte', 'Punkte'], card: ['Karte', 'Karten', 'Karten', 'Karten'], round: ['Runde', 'Runden', 'Runden', 'Runden'], game: ['Partie', 'Partien', 'Partien', 'Partien'] },
  en: { point: ['point', 'points', 'points', 'points'], card: ['card', 'cards', 'cards', 'cards'], round: ['round', 'rounds', 'rounds', 'rounds'], game: ['game', 'games', 'games', 'games'] },
  es: { point: ['punto', 'puntos', 'puntos', 'puntos'], card: ['carta', 'cartas', 'cartas', 'cartas'], round: ['ronda', 'rondas', 'rondas', 'rondas'], game: ['partida', 'partidas', 'partidas', 'partidas'] },
  fi: { point: ['piste', 'pistettä', 'pistettä', 'pistettä'], card: ['kortti', 'korttia', 'korttia', 'korttia'], round: ['kierros', 'kierrosta', 'kierrosta', 'kierrosta'], game: ['peli', 'peliä', 'peliä', 'peliä'] },
  fr: { point: ['point', 'points', 'points', 'points'], card: ['carte', 'cartes', 'cartes', 'cartes'], round: ['manche', 'manches', 'manches', 'manches'], game: ['partie', 'parties', 'parties', 'parties'] },
  it: { point: ['punto', 'punti', 'punti', 'punti'], card: ['carta', 'carte', 'carte', 'carte'], round: ['mano', 'mani', 'mani', 'mani'], game: ['partita', 'partite', 'partite', 'partite'] },
  nl: { point: ['punt', 'punten', 'punten', 'punten'], card: ['kaart', 'kaarten', 'kaarten', 'kaarten'], round: ['ronde', 'rondes', 'rondes', 'rondes'], game: ['spel', 'spellen', 'spellen', 'spellen'] },
  pl: { point: ['punkt', 'punkty', 'punktów', 'punkty'], card: ['karta', 'karty', 'kart', 'karty'], round: ['runda', 'rundy', 'rund', 'rundy'], game: ['partia', 'partie', 'partii', 'partie'] },
  pt: { point: ['ponto', 'pontos', 'pontos', 'pontos'], card: ['carta', 'cartas', 'cartas', 'cartas'], round: ['ronda', 'rondas', 'rondas', 'rondas'], game: ['jogo', 'jogos', 'jogos', 'jogos'] },
  ro: { point: ['punct', 'puncte', 'puncte', 'de puncte'], card: ['carte', 'cărți', 'cărți', 'de cărți'], round: ['rundă', 'runde', 'runde', 'de runde'], game: ['partidă', 'partide', 'partide', 'de partide'] },
  sv: { point: ['poäng', 'poäng', 'poäng', 'poäng'], card: ['kort', 'kort', 'kort', 'kort'], round: ['omgång', 'omgångar', 'omgångar', 'omgångar'], game: ['parti', 'partier', 'partier', 'partier'] },
};

type Noun = 'point' | 'card' | 'round' | 'game';
/** `sauf` : les langues qui tournent la phrase autrement, sans accorder le nom. */
const PHRASES: Record<string, { noun: Noun; say: (m: Messages, n: number) => string; sauf?: string[] }> = {
  'table.cardsLeft': { noun: 'card', say: (m, n) => m.table.cardsLeft(n) },
  'table.drawBlind': { noun: 'card', say: (m, n) => m.table.drawBlind(n), sauf: ['cs', 'pl'] },
  'table.seatSummary, cartes': { noun: 'card', say: (m, n) => m.table.seatSummary('Zoé', n, 40), sauf: ['cs', 'pl'] },
  'table.seatSummary, points': { noun: 'point', say: (m, n) => m.table.seatSummary('Zoé', 3, n), sauf: ['cs', 'pl'] },
  'table.myScoreSpoken': { noun: 'point', say: (m, n) => m.table.myScoreSpoken(n, 60), sauf: ['de', 'fi', 'sv'] },
  // Un complément au génitif, ou l'abréviation « pkt », qui ne s'accorde pas.
  'hand.worth': { noun: 'point', say: (m, n) => m.hand.worth(n), sauf: ['cs', 'fi', 'pl'] },
  'table.nearOut': { noun: 'point', say: (m, n) => m.table.nearOut(n), sauf: ['fi'] },
  'hand.dropped': { noun: 'point', say: (m, n) => m.hand.dropped('X', n), sauf: ['pl'] },
  'recap.successDetail': { noun: 'point', say: (m, n) => m.recap.successDetail(n), sauf: ['pl'] },
  'passed.buried': { noun: 'card', say: (m, n) => m.passed.buried(n) },
  'gameOver.cardTitle': { noun: 'round', say: (m, n) => m.gameOver.cardTitle(n) },
  'leaderboard.line': { noun: 'game', say: (m, n) => m.leaderboard.line(n, 12) },
  'accountCode.opens': { noun: 'game', say: (m, n) => m.accountCode.opens('Zoé', n) },
  'accountCode.here': { noun: 'game', say: (m, n) => m.accountCode.here('Zoé', n) },
};

const words = (s: string) => ` ${s.replace(/[.,:;·—]/g, ' ').replace(/\s+/g, ' ')} `;

describe('les pluriels', () => {
  for (const [code, m] of Object.entries(CATALOGUES)) {
    for (const [key, { noun, say, sauf }] of Object.entries(PHRASES)) {
      if (sauf?.includes(code)) continue;
      it(`${code} : ${key}`, () => {
        COUNTS.forEach((n, i) => expect(words(say(m, n))).toContain(` ${n} ${FORMS[code][noun][i]} `));
      });
    }
  }

  it('accorde aussi l’adjectif et le verbe', () => {
    const played = (code: keyof typeof CATALOGUES) => COUNTS.map((n) => CATALOGUES[code].gameOver.roundsPlayed(n));
    expect(played('it')).toEqual(['1 mano giocata', '2 mani giocate', '5 mani giocate', '22 mani giocate']);
    expect(played('da')).toEqual(['1 spillet runde', '2 spillede runder', '5 spillede runder', '22 spillede runder']);
    expect(played('ro')).toEqual(['1 rundă jucată', '2 runde jucate', '5 runde jucate', '22 de runde jucate']);
    expect(CATALOGUES.ro.recap.beatenBy(1, 'Zoé')).toBe('Un jucător e la egalitate sau mai jos. Zoé ia 30.');
    expect(CATALOGUES.fi.recap.beatenBy(1, 'Zoé')).toBe('Yksi pelaaja on tasoissa tai alempana. Zoé ottaa 30.');
    expect(CATALOGUES.es.table.drawBlind(1)).toBe('Robar a ciegas, queda 1 carta');
  });

  it('compte un salon où l’on est seul', () => {
    expect(CATALOGUES.fr.home.gameLine(0, 1, 0)).toContain('1 joueur ·');
    expect(CATALOGUES.en.home.gameLine(0, 1, 0)).toContain('1 player ·');
  });

  it('accorde les légendes placées sous un grand chiffre', () => {
    expect(COUNTS.map((n) => CATALOGUES.pl.history.tileGames(n))).toEqual(['partia', 'partie', 'partii', 'partie']);
    expect(COUNTS.map((n) => CATALOGUES.fr.leaderboard.wins(n))).toEqual(['victoire', 'victoires', 'victoires', 'victoires']);
  });
});
