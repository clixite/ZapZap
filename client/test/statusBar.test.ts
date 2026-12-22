import type { GameView } from '@zapzap/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StatusBar } from '../src/components/StatusBar';

/**
 * La ligne d'état et l'annonce au-dessus d'elle sont larges comme le tapis, et
 * transparentes. Sur un écran bas elles passent devant les piles : l'annonce, même
 * vide, prenait au talon le tiers de sa hauteur sous le doigt.
 */
it('laisse passer le doigt partout, sauf sur ses boutons', () => {
  const view = { code: 'ABCD', you: 'moi', phase: 'playing', players: [], round: {}, turnDeadline: null } as unknown as GameView;
  const html = renderToStaticMarkup(createElement(StatusBar, { view, pending: null, myTurn: false, caller: null }));
  const bands = html.match(/<div class="[^"]*absolute inset-x-0[^"]*"/g) ?? [];
  expect(bands).toHaveLength(2);
  for (const band of bands) expect(band).toContain('pointer-events-none');
  expect(html).toContain('[&amp;&gt;button]:pointer-events-auto');
});
