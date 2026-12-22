import { cardFromId, type GameView } from '@zapzap/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlayerSeats } from '../src/components/PlayerSeats';
import { TableCentre } from '../src/components/TableCentre';
import { computeLayout } from '../src/components/tableLayout';

/**
 * Un joueur n'a qu'un visage.
 *
 * Le salon, la donne et le décompte montraient sa photo ; le siège, regardé
 * pendant toute la partie, montrait un émoji.
 */

const layout = computeLayout(390, 460, 1);
const PHOTO = '/api/photo/lea.webp';

it('la photo d’un joueur est à son siège', () => {
  const player = { pseudo: 'Léa', avatar: '🌊', connected: true, totalScore: 12, eliminated: false, away: false };
  const view = {
    you: 'moi',
    phase: 'playing',
    players: [
      { ...player, id: 'moi', seat: 0, photo: null },
      { ...player, id: 'lea', seat: 1, photo: PHOTO },
    ],
    round: { dealerSeat: 0, currentSeat: 1, handCounts: { lea: 4 }, pendingDiscard: null },
  } as unknown as GameView;
  const html = renderToStaticMarkup(createElement(PlayerSeats, { view, layout }));
  expect(html).toContain(`src="${PHOTO}"`);
  expect(html).not.toContain('🌊');
});

describe('l’étiquette de la défausse', () => {
  const label = (photo: string | null) =>
    renderToStaticMarkup(
      createElement(TableCentre, {
        layout,
        stockCount: 20,
        discardPileCount: 0,
        lastDiscard: { playerId: 'lea', combo: { kind: 'single', cards: [cardFromId('H7')] } },
        author: { avatar: '🌊', photo, pseudo: 'Léa', isMe: false },
        origin: null,
        drawOptions: null,
        onDrawStock: () => {},
        onDrawDiscard: () => {},
        busy: false,
        openRuns: false,
      }),
    );

  it('porte la photo de qui a posé', () => expect(label(PHOTO)).toContain(`src="${PHOTO}"`));
  it('garde l’émoji de qui n’en a pas', () => expect(label(null)).toContain('🌊'));
});
