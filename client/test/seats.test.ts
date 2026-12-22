import type { GameView } from '@zapzap/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PlayerSeats } from '../src/components/PlayerSeats';
import { computeLayout } from '../src/components/tableLayout';

const seat = (lea: object, currentSeat = 0, dealerSeat = 0, layout = computeLayout(390, 460, 1)) => {
  const player = { pseudo: 'Léa', avatar: '🌊', connected: true, totalScore: 12, eliminated: false, away: false };
  const view = {
    you: 'moi',
    phase: 'playing',
    players: [
      { ...player, id: 'moi', seat: 0 },
      { ...player, id: 'lea', seat: 1, ...lea },
    ],
    round: { dealerSeat, currentSeat, handCounts: { lea: 4 }, pendingDiscard: null },
  } as unknown as GameView;
  return renderToStaticMarkup(createElement(PlayerSeats, { view, layout }));
};

it('ne pâlit personne : ni celui qui attend son tour, ni l’absent', () => {
  for (const html of [seat({}), seat({}, 1), seat({ connected: false }), seat({ away: true })]) {
    expect(html).not.toMatch(/opacity/);
  }
});

it('distingue un absent autrement que par la couleur', () => {
  expect(seat({})).not.toContain('outline-dashed');
  expect(seat({ connected: false })).toContain('outline-dashed');
  expect(seat({ away: true })).toContain('outline-dashed');
});

it('ne pose pas la pastille du donneur sur l’étiquette « en pause »', () => {
  expect(seat({}, 0, 1)).toMatch(/-top-1"[^>]*>D</);
  expect(seat({ away: true }, 0, 1)).toMatch(/-bottom-1"[^>]*>D</);
});

it('écarte les pastilles d’un petit visage, la pause comprise', () => {
  const small = { ...computeLayout(320, 340, 5) };
  expect(small.avatar).toBeLessThan(36);
  const html = seat({ away: true }, 0, 1, small);
  // Chacune son coin, débordant sur le côté : rien au milieu du visage.
  expect(html).toMatch(/-left-2 [^"]*-top-1"[^>]*>D</);
  expect(html).toMatch(/-right-2 -bottom-1 /);
  expect(html).toMatch(/-top-1 -right-2 [^"]*"[^>]*data-paused/);
  expect(html).not.toContain('left-1/2');
});
