import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { cardId, fullDeck, hashSeed, shuffle } from '../src/cards';
import { sha256, uniformBelow, wordStream } from '../src/random';
import { createGame } from '../src/engine';
import type { GameState } from '../src/types';
import { ok, playGame, sampleGames } from './parties';

const hex = (words: Uint32Array) => [...words].map((w) => w.toString(16).padStart(8, '0')).join('');
const digest = (text: string) => hex(sha256(new TextEncoder().encode(text)));

describe('SHA-256', () => {
  it('rend les condensés publiés par le NIST', () => {
    // Vecteurs d'exemple de FIPS 180-4 : vide, un bloc, deux blocs, long.
    expect(digest('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(digest('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(digest('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
    expect(
      digest(
        'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
      ),
    ).toBe('cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1');
    expect(digest('a'.repeat(1_000_000))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  });

  it('s’accorde avec node:crypto à toutes les longueurs, bourrage compris', () => {
    // Le bourrage change de forme à 55, 56 et 64 octets : on passe partout.
    for (let length = 0; length <= 200; length++) {
      const message = Uint8Array.from({ length }, (_, i) => (i * 31 + length * 7) & 0xff);
      expect(hex(sha256(message))).toBe(createHash('sha256').update(message).digest('hex'));
    }
  });
});

describe('le tirage d’un entier', () => {
  it('rejette la tranche incomplète au lieu de favoriser les premières valeurs', () => {
    // 2³² = 3 × 1 431 655 765 + 1 : le tout dernier mot donnerait un 0 de trop.
    const words = [0xffffffff, 0xffffffff, 5];
    expect(uniformBelow(3, () => words.shift()!)).toBe(2);
    expect(words).toHaveLength(0);
    // Une puissance de deux tombe juste : rien à rejeter.
    expect(uniformBelow(4, () => 0xffffffff)).toBe(3);
  });

  it('suit la clé et le compteur, bloc après bloc', () => {
    const next = wordStream('clé');
    const got = Uint32Array.from({ length: 24 }, next);
    const expected = [0, 1, 2].map((n) => createHash('sha256').update(`clé#${n}`).digest('hex')).join('');
    expect(hex(got)).toBe(expected);
  });
});

/** Le paquet entier d'une donne, dans l'ordre où il a été battu. */
function deckOf(state: GameState): string {
  const { hands, stock, log } = state.round!;
  const up = log.flatMap((e) => (e.type === 'deal' ? [cardId(e.upCard)] : []));
  return JSON.stringify([hands, up, stock.map(cardId)]);
}

function deal(seed: string): GameState {
  let state = createGame('ABCD', seed, 0, { id: 'a', pseudo: 'a', avatar: '⚡' });
  state = ok(state, { type: 'ADD_PLAYER', player: { id: 'b', pseudo: 'b', avatar: '⚡' } });
  state = ok(state, { type: 'START_GAME', playerId: 'a' });
  // Le donneur dépend lui aussi de la graine : on le fixe pour ne comparer que le battage.
  state = { ...state, round: { ...state.round!, dealerSeat: 0 } };
  return ok(state, { type: 'DEAL', playerId: 'a', handSize: 5 });
}

describe('le battage', () => {
  it('dépend de la graine entière', () => {
    // Deux graines différentes, de la forme qu'emploie le serveur, qu'un résumé
    // de 32 bits confond : il leur donnait le même paquet, carte pour carte.
    const one = 'ABCD:5b4f1142653840731302557f21e215dd';
    const other = 'ABCD:4e8281e59a01f2d717d596e0fb4329f5';
    expect(hashSeed(one)).toBe(hashSeed(other));
    expect(deckOf(deal(one))).not.toBe(deckOf(deal(other)));
  });

  it('se rejoue à l’identique à graine égale', () => {
    expect(deckOf(deal('graine'))).toBe(deckOf(deal('graine')));
  });

  it('est indépendant d’une graine à l’autre, et d’une manche à l’autre', () => {
    // Deux paquets sans rapport ont en moyenne une seule carte à la même place.
    const same = (x: string, y: string) => {
      const [a, b] = [shuffle(fullDeck(false), x), shuffle(fullDeck(false), y)];
      return a.filter((card, i) => cardId(card) === cardId(b[i])).length;
    };
    let seeds = 0;
    let rounds = 0;
    const n = 1500;
    for (let i = 0; i < n; i++) {
      seeds += same(`ABCD:${i}:round:0`, `ABCD:${i + 1}:round:0`);
      rounds += same(`ABCD:secret:round:${i}`, `ABCD:secret:round:${i + 1}`);
    }
    expect(seeds / n).toBeGreaterThan(0.9);
    expect(seeds / n).toBeLessThan(1.1);
    expect(rounds / n).toBeGreaterThan(0.9);
    expect(rounds / n).toBeLessThan(1.1);
  });

  it('place chaque carte partout avec la même fréquence', () => {
    const n = 5200;
    const seen = [0, 25, 51].map(() => new Array<number>(52).fill(0));
    for (let i = 0; i < n; i++) {
      const deck = shuffle(fullDeck(false).map(cardId), `équité:${i}`);
      ['S1', 'D13', 'C13'].forEach((id, k) => seen[k][deck.indexOf(id)]++);
    }
    // χ² à 51 degrés de liberté : 88 n'est dépassé qu'une fois sur mille.
    for (const counts of seen) {
      expect(counts.reduce((sum, c) => sum + (c - n / 52) ** 2 / (n / 52), 0)).toBeLessThan(88);
    }
  });

  it('conserve toutes les cartes à travers les remélanges d’une partie', () => {
    let reshuffles = 0;
    for (const options of sampleGames(6, 'remélange')) {
      const deck = fullDeck(options.variants!.jokers!).map(cardId).sort().join(' ');
      for (const { after } of playGame(options)) {
        if (after.phase !== 'playing') continue;
        const round = after.round!;
        if (round.log.at(-2)?.type !== 'reshuffle') continue;
        reshuffles++;
        const all = [
          ...Object.values(round.hands).flat(),
          ...round.stock,
          ...round.discardPile,
          ...(round.lastDiscard?.combo.cards ?? []),
        ];
        expect(all.map(cardId).sort().join(' ')).toBe(deck);
      }
    }
    expect(reshuffles).toBeGreaterThan(2);
  });
});
