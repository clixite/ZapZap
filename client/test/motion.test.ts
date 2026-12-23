import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { curveOf, still, timeOf } from '../src/motion';

const src = new URL('../src/', import.meta.url);
/** Sans les commentaires : ils racontent les valeurs, ils ne les fixent pas. */
const read = (path: string) => readFileSync(new URL(path, src), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
const css = read('styles/index.css');
const code = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((path) => /\.tsx?$/.test(path));

/** La feuille de style, réduite à ce qu'elle dit du mouvement. */
const styled = (values: Record<string, string>) => {
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => values[name] ?? '' }));
};
afterEach(() => void vi.unstubAllGlobals());

describe('le mouvement se règle dans la feuille de style', () => {
  it('une durée se lit en secondes comme en millièmes : la compression choisit la plus courte', () => {
    styled({ '--time-quick': ' 250ms', '--time-enter': '.35s' });
    expect([timeOf('quick'), timeOf('enter')]).toEqual([250, 350]);
  });

  it('une courbe se lit telle quelle', () => {
    styled({ '--ease-travel': ' cubic-bezier(.3,.2,.2,1)' });
    expect(curveOf('travel')).toBe('cubic-bezier(.3,.2,.2,1)');
  });

  it('le repos demandé par le joueur s’y lit aussi', () => {
    styled({ '--motion': ' none' });
    expect(still()).toBe(true);
    styled({ '--motion': 'full' });
    expect(still()).toBe(false);
  });
});

describe('et nulle part ailleurs', () => {
  it('chaque animation prend une durée et une courbe nommées', () => {
    const loose = [...css.matchAll(/^\s*(?:animation|transition)(?:-duration|-timing-function)?:.*$/gm)]
      .map(([line]) => line.trim())
      .filter((line) => /(?<![\w-])[\d.]+m?s\b|cubic-bezier|\bease\b(?!-)/.test(line))
      // Le bloc du repos coupe tout, et c'est le seul.
      .filter((line) => !line.includes('0.01ms !important'));
    expect(loose).toEqual([]);
    // Une courbe s'écrit une fois, à sa définition.
    expect(css.match(/cubic-bezier/g)).toHaveLength(css.match(/--ease-[\w-]+: cubic-bezier/g)!.length);
  });

  it('aucun composant n’écrit la sienne', () => {
    const loose = code.filter((path) => /\bduration-\d|\bease-(?:in|out|linear)\b(?!-)|cubic-bezier|_\d+ms|\d+ms[ ,'"]/.test(read(path)));
    expect(loose).toEqual([]);
  });

  it('le repos ne se demande au navigateur qu’à un endroit', () => {
    expect(css.match(/prefers-reduced-motion/g)).toHaveLength(1);
    expect(code.filter((path) => read(path).includes('prefers-reduced-motion'))).toEqual([]);
  });
});
