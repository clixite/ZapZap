import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView } from '@zapzap/shared';
import { Narrator } from '../src/components/Narrator';
import { PageSheet } from '../src/components/PageSheet';
import { useNarration } from '../src/hooks/useNarration';
import { useGame } from '../src/store/game';
import { say, useNarrator } from '../src/store/narrator';
import { fakeBrowser } from './browser';
import { createElement } from './miniReact';
import { closeScreens, openScreen, settle } from './screen';

// Les pages chargées à la demande se réduisent ici à leur retour, qui porte la pastille.
vi.mock('react', async () => ({
  ...(await import('./miniReact')),
  lazy: () => ({ type: ({ back }: { back: unknown }) => back }),
}));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
vi.mock('../src/hooks/useModal', () => ({ useModal: () => ({ current: null }) }));

/**
 * Une feuille ouverte, une seule voix — et une qu'on entend.
 *
 * Sous une feuille `aria-modal`, les lecteurs d'écran ne s'accordent pas : les uns
 * entendent encore ce qui se dit derrière, Safari plus rien du tout
 * (https://bugs.webkit.org/show_bug.cgi?id=276553). La phrase doit donc être dans
 * la feuille, et nulle part ailleurs.
 */
const table = (currentSeat: number) =>
  ({
    code: 'KRTL', you: 'u_a', phase: 'playing', roundIndex: 0, turnDeadline: null,
    players: [
      { id: 'u_a', seat: 0, pseudo: 'Alice', totalScore: 0, away: false },
      { id: 'u_b', seat: 1, pseudo: 'Bruno', totalScore: 0, away: false },
    ],
    round: {
      roundIndex: 0, dealerSeat: 1, currentSeat, turnStep: 'discard', canZap: false,
      myHand: [{ suit: 'S', rank: 4 }], drawOptions: null, zapCall: null, roundScores: null,
    },
  }) as unknown as GameView;

let sheet: boolean;
/** La racine, la table et la feuille, comme dans l'application. */
function App() {
  useNarration();
  const view = useGame((s) => s.serverView);
  return [
    createElement(Narrator, { key: 'voix' }),
    sheet && view ? createElement(PageSheet, { key: 'feuille', page: 'regles', view }) : null,
  ];
}
const show = async (view: GameView) => {
  useGame.setState({ serverView: view });
  await vi.advanceTimersByTimeAsync(1_000);
  await settle();
};

beforeEach(() => {
  fakeBrowser();
  vi.useFakeTimers();
  useNarrator.setState({ lines: [] });
});
afterEach(() => {
  closeScreens();
  useGame.getState().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('mon tour arrive pendant que je lis les règles', () => {
  it('se dit une fois, dans la feuille', async () => {
    sheet = true;
    useGame.setState({ serverView: table(1) });
    const app = openScreen(App);
    await show(table(0));
    const mine = (voices: string[]) => voices.filter((text) => text.includes('À vous'));
    expect(mine(app.voices().all)).toEqual(['À vous de défausser.']);
    expect(mine(app.voices().inside)).toHaveLength(1);
    // La pastille reste, pour l'œil.
    expect(app.text()).toContain('À vous de jouer');
  });

  it('sans feuille, c’est la voix de la racine', async () => {
    sheet = false;
    useGame.setState({ serverView: table(1) });
    const app = openScreen(App);
    await show(table(0));
    expect(app.voices()).toEqual({ inside: [], all: ['À vous de défausser.'] });
  });
});

it('à moi de donner : la pastille le dit aussi, et s’efface quand la table joue pour moi', async () => {
  sheet = true;
  const dealing = (dealerSeat: number, away = false) => {
    const view = table(1);
    return {
      ...view, phase: 'dealing', round: { ...view.round, dealerSeat },
      players: view.players.map((p) => ({ ...p, away: away && p.id === view.you })),
    } as GameView;
  };
  useGame.setState({ serverView: dealing(0) });
  const app = openScreen(App);
  await settle();
  // Rien n'a changé depuis l'ouverture : la voix se tait, il n'y a que la pastille.
  expect(app.voices().all).toEqual([]);
  expect(app.text()).toContain('À vous de donner');
  await show(dealing(1));
  expect(app.text()).not.toContain('À vous');
  await show(dealing(0, true));
  expect(app.text()).not.toContain('À vous');
});

it('la feuille refermée, la racine reprend la parole sans rien redire', async () => {
  sheet = true;
  useGame.setState({ serverView: table(1) });
  const app = openScreen(App);
  await settle();
  say('Dans la feuille');
  expect(app.voices()).toEqual({ inside: ['Dans la feuille'], all: ['Dans la feuille'] });
  sheet = false;
  await show({ ...table(1) });
  say('Derrière');
  expect(app.voices()).toEqual({ inside: [], all: ['Derrière'] });
});

it('chaque feuille modale porte la voix', () => {
  const folder = new URL('../src/components/', import.meta.url);
  const modal = readdirSync(folder)
    .map((name) => ({ name, source: readFileSync(new URL(name, folder), 'utf8') }))
    .filter(({ source }) => /^\s*aria-modal="true"$/m.test(source));
  expect(modal.length).toBeGreaterThan(3);
  expect(modal.filter(({ source }) => !source.includes('<SheetVoice />')).map(({ name }) => name)).toEqual([]);
});
