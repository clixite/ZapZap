import { describe, expect, it } from 'vitest';
import { cardId } from '../src/cards';
import { readRoundMemory } from '../src/memory';
import type { Card, RoundEvent } from '../src/types';
import { playGame, sampleGames } from './parties';

/**
 * La mémoire comparée à la vraie table, après chaque coup.
 *
 * « Hors d'atteinte » se vérifie : le moteur sait exactement quelles cartes sont
 * enterrées. Le panneau doit annoncer celles-là, ni plus ni moins — une carte
 * dite morte alors que celui qui joue peut encore la prendre, ou oubliée après
 * un remélange, fait perdre un pari à celui qui s'y fie.
 */
const ids = (cards: readonly Card[]) => cards.map(cardId).sort().join(' ');

describe('les cartes hors d’atteinte', () => {
  it('sont exactement les cartes enterrées, à chaque étape du tour et après un remélange', () => {
    let drawSteps = 0;
    let reshuffles = 0;
    for (const options of sampleGames(10, 'enterrées')) {
      for (const { after } of playGame(options)) {
        if (after.phase !== 'playing' && after.phase !== 'round-scoring') continue;
        const round = after.round!;
        const memory = readRoundMemory(round.log);
        expect(ids(memory.dead)).toBe(ids(round.discardPile));
        if (round.turnStep === 'draw') drawSteps++;
        if (round.log.at(-2)?.type === 'reshuffle') reshuffles++;
      }
    }
    // Les deux moments où le compte se trompait doivent avoir été traversés.
    expect(drawSteps).toBeGreaterThan(500);
    expect(reshuffles).toBeGreaterThan(3);
  });

  it('n’en invente aucune quand quelqu’un quitte la table', () => {
    // La main du partant est enterrée sans être montrée : le journal en sait
    // moins que le moteur, mais ce qu'il annonce doit rester vrai.
    let left = 0;
    for (const options of sampleGames(10, 'départ', { forfeit: 0.01 })) {
      for (const { action, after } of playGame(options)) {
        if (action.type === 'FORFEIT') left++;
        if (after.phase !== 'playing' || after.round!.log.some((e) => e.type === 'reshuffle')) continue;
        const buried = new Set(after.round!.discardPile.map(cardId));
        for (const card of readRoundMemory(after.round!.log).dead) expect(buried.has(cardId(card))).toBe(true);
      }
    }
    expect(left).toBeGreaterThan(5);
  });
});

describe('un journal écrit par la version précédente', () => {
  /*
   * Les manches en cours au moment d'une mise à jour gardent leur journal, et
   * une manche asynchrone dure des jours. La version précédente retirait d'une
   * pose passée la carte reprise ensuite : on la rejoue ici pour vérifier que la
   * lecture retombe sur ses pieds sans attendre la donne suivante.
   */
  const asBefore = (log: readonly RoundEvent[]): RoundEvent[] => {
    const old = structuredClone(log) as RoundEvent[];
    old.forEach((event, i) => {
      if (event.type !== 'draw-discard') return;
      const poses = old.slice(0, i).filter((e) => e.type === 'discard');
      // La dernière pose est celle du joueur qui pioche ; il puise dans l'autre.
      const source = poses.at(-2);
      if (source) source.combo.cards = source.combo.cards.filter((c) => cardId(c) !== cardId(event.card));
    });
    return old;
  };

  it('dit la même chose des mains et des cartes enterrées', () => {
    let damaged = 0;
    for (const options of sampleGames(8, 'ancien')) {
      for (const { after } of playGame(options)) {
        if (after.phase !== 'round-scoring') continue;
        const { log } = after.round!;
        const old = asBefore(log);
        if (JSON.stringify(old) !== JSON.stringify(log)) damaged++;
        expect(readRoundMemory(old)).toEqual(readRoundMemory(log));
      }
    }
    expect(damaged).toBeGreaterThan(20);
  });
});
