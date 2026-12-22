import { readFileSync } from 'node:fs';
import { AVATARS, BOT_AVATARS, cardFromId } from '@zapzap/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Avatar } from '../src/components/Avatar';
import { CardFace } from '../src/components/CardFace';

/**
 * Les couleurs, mesurées et non jugées à l'œil.
 *
 * Le paquet à quatre couleurs existe pour ceux qui confondent le rouge et le
 * vert ; son cœur et son trèfle devenaient pour eux le même kaki.
 */

const css = readFileSync(new URL('../src/styles/index.css', import.meta.url), 'utf8');
const block = css.slice(css.indexOf(":root[data-colorblind='true']"));
const token = (name: string, from = css) => new RegExp(`--color-${name}: (#[0-9a-f]{6})`).exec(from)![1];

type Rgb = [number, number, number];
/** En lumière linéaire : c'est là que l'œil, et ses variantes, additionnent. */
const light = (hex: string) =>
  [1, 3, 5].map((at) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
const luminance = (hex: string) => light(hex).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

/** Machado, Oliveira et Fernandes, 2009. */
const EYES: Record<string, Rgb[]> = {
  deutéranopie: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  protanopie: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
};
const seenBy = (hex: string, eye: Rgb[]) => {
  const [r, g, b] = eye.map((row) =>
    Math.min(1, Math.max(0, row.reduce((sum, k, i) => sum + k * light(hex)[i], 0))),
  );
  const f = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  const [x, y, z] = [
    f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047),
    f(0.2126 * r + 0.7152 * g + 0.0722 * b),
    f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883),
  ];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};

describe('le mode daltonien', () => {
  const suits = Object.fromEntries(
    ['red', 'black', 'diamond', 'club'].map((suit) => [suit, token(`suit-${suit}`, block)]),
  );
  const pairs = Object.keys(suits).flatMap((a, i, all) => all.slice(i + 1).map((b) => [a, b] as const));

  for (const [name, eye] of Object.entries(EYES)) {
    it(`sépare les quatre couleurs en ${name}`, () => {
      for (const [a, b] of pairs) {
        const [one, two] = [seenBy(suits[a], eye), seenBy(suits[b], eye)];
        expect(Math.hypot(...one.map((v, i) => v - two[i])), `${a} et ${b}`).toBeGreaterThan(25);
      }
    });
  }

  it('garde chaque couleur lisible sur la carte', () => {
    for (const suit of Object.values(suits)) {
      expect(contrast(suit, token('paper-50'))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('une carte éteinte', () => {
  const CARDS = ['H10', 'S10', 'D12', 'C11', 'X1'];
  /** La carte elle-même, puis sa face : les deux premières balises. */
  const layers = (id: string) => {
    const html = renderToStaticMarkup(createElement(CardFace, { card: cardFromId(id), width: 52, dimmed: true }));
    return [...html.matchAll(/<span[^>]*?style="([^"]*)"/g)].slice(0, 2).map(([, style]) => style);
  };

  it('ne laisse rien voir au travers : son propre feutre est derrière sa face', () => {
    for (const [card] of CARDS.map(layers)) {
      expect(card).toContain('background-color:var(--color-card-ground)');
      expect(card).not.toMatch(/opacity|filter/);
    }
  });

  it('garde son rang et son enseigne lisibles, daltonisme et contraste renforcé compris', () => {
    const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    const hex = (c: number[]) => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
    const strong = css.slice(css.indexOf('@media (prefers-contrast: more)'));

    for (const id of CARDS) {
      const face = layers(id)[1];
      const [opacity, keep] = [/opacity:([\d.]+)/, /saturate\(([\d.]+)\)/].map((of) => Number(of.exec(face)![1]));
      // Les familles, du repli au nom propre : le mode daltonien les définit toutes.
      const names = [...face.matchAll(/--color-([\w-]+)/g)].map(([, name]) => name).filter((name) => !name.startsWith('storm'));
      /** Le filtre `saturate`, puis la transparence sur le feutre de la carte. */
      const seen = (from: string, alpha: number) => {
        const c = rgb(from);
        const grey = 0.213 * c[0] + 0.715 * c[1] + 0.072 * c[2];
        const ground = rgb(token('card-ground'));
        return hex(c.map((v, i) => alpha * (grey + keep * (v - grey)) + (1 - alpha) * ground[i]));
      };
      const read = (ink: string, paper: string, alpha: number, mode: string) =>
        expect(contrast(seen(ink, alpha), seen(paper, alpha)), `${id}, ${mode}`).toBeGreaterThanOrEqual(4.5);

      const usual = token(names.at(-1)!);
      const distinct = names[0].startsWith('suit') ? token(names[0], block) : usual;
      for (const ink of [usual, distinct]) {
        read(ink, token('paper-50'), opacity, 'ordinaire');
        read(ink, token('paper-50', strong), 1, 'contraste renforcé');
      }
    }
  });
});

describe('le rouge du danger', () => {
  it('se lit sur un bouton du tapis comme sur la page', () => {
    for (const ground of ['storm-800', 'storm-900', 'storm-950']) {
      expect(contrast(token('danger'), token(ground)), ground).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('un siège adverse', () => {
  it('se lit en entier, y compris quand ce n’est pas son tour', () => {
    // Le texte, puis ce qui est derrière : le feutre au plus clair, ou sa pastille.
    const pairs = [
      ['paper-100', 'storm-800'],
      ['paper-300', 'storm-800'],
      ['flash-300', 'storm-800'],
      ['storm-950', 'volt-500'],
      ['storm-950', 'flash-400'],
      ['paper-50', 'danger-solid'],
    ];
    for (const [ink, ground] of pairs) {
      expect(contrast(token(ink), token(ground)), `${ink} sur ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('un avatar', () => {
  const ground = (emoji: string, tone?: 'solid' | 'bare') =>
    /\bbg-([a-z0-9-]+)/.exec(renderToStaticMarkup(createElement(Avatar, { emoji, tone })))?.[1];

  it('se détache de sa pastille, même brun ou gris foncé', () => {
    // Ce qui fait l'essentiel du dessin : le corps de l'aigle, celui de la prise.
    for (const [emoji, body] of [['🦅', '#6d4c41'], ['🔌', '#5a5a5a']]) {
      expect(contrast(body, token(ground(emoji)!)), emoji).toBeGreaterThanOrEqual(3);
      // Là où les autres s'en passent, posés sur le fond de leur ligne, eux la gardent.
      expect(ground(emoji, 'bare'), emoji).toBe(ground(emoji));
    }
  });

  it('garde la pastille violette pour tous les autres', () => {
    for (const emoji of new Set<string>([...AVATARS, ...BOT_AVATARS])) {
      if (['🦅', '🔌'].includes(emoji)) continue;
      expect(ground(emoji), emoji).toBe('storm-700');
      expect(ground(emoji, 'bare'), emoji).toBeUndefined();
    }
  });
});
