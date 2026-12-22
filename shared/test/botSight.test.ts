import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as bot from '../src/bot';
import { shuffle } from '../src/cards';
import type { GameState } from '../src/types';
import { playGame, sampleGames } from './parties';

/**
 * Ce que le robot regarde, et ce qu'on dit qu'il regarde.
 *
 * Un adversaire automatique se défend d'avoir triché par ce qu'il lit : autant
 * que les commentaires décrivent le robot qui joue vraiment.
 */

const root = join(__dirname, '../..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [readFileSync(path, 'utf8')] : [];
  });
}

describe('le robot', () => {
  it('n’expose aucune capacité que le jeu n’emploie pas', () => {
    const imported = new Set(
      ['shared/src', 'server/src', 'client/src']
        .flatMap((dir) => sources(join(root, dir)))
        .flatMap((code) => [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*'(?:@zapzap\/shared|\.\/bot)'/g)])
        .flatMap((match) => match[1].split(',').map((name) => name.trim())),
    );
    const own = readFileSync(join(root, 'shared/src/bot.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    const unused = Object.keys(bot).filter(
      (name) => !imported.has(name) && own.match(new RegExp(`\\b${name}\\b`, 'g'))!.length < 2,
    );
    expect(unused).toEqual([]);
  });

  it('décide sans le journal ni aucune carte cachée', () => {
    /** La même table, où tout ce qu'il ne doit pas lire a changé. */
    const blurred = (state: GameState, playerId: string, key: string): GameState => {
      const copy = structuredClone(state);
      const round = copy.round!;
      const others = Object.keys(round.hands).filter((id) => id !== playerId);
      const hidden = shuffle([...others.flatMap((id) => round.hands[id]), ...round.stock], key);
      for (const id of others) round.hands[id] = hidden.splice(0, round.hands[id].length);
      round.stock = hidden;
      round.log = [];
      copy.seed = key;
      return copy;
    };

    let moves = 0;
    for (const options of sampleGames(5, 'regard')) {
      for (const { after } of playGame(options)) {
        if (after.phase !== 'playing') continue;
        const { id } = after.players.find((p) => p.seat === after.round!.currentSeat)!;
        expect(bot.botMove(blurred(after, id, `${moves}`), id)).toEqual(bot.botMove(after, id));
        moves++;
      }
    }
    expect(moves).toBeGreaterThan(500);
  });
});
