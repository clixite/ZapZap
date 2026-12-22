import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView, Player } from '@zapzap/shared';
import { play } from '../src/audio';
import { GameOver } from '../src/screens/GameOver';
import { shareResult } from '../src/shareCard';
import { request } from '../src/socket';
import { useGame } from '../src/store/game';
import { useNarrator } from '../src/store/narrator';
import { fakeBrowser } from './browser';
import { closeScreens, openScreen, place, settle } from './screen';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
vi.mock('../src/audio', () => ({ play: vi.fn(), isMuted: () => true }));
vi.mock('../src/shareCard', () => ({ shareResult: vi.fn() }));
vi.mock('../src/socket', async (original) => ({
  ...(await original<typeof import('../src/socket')>()),
  getSocket: () => null,
  request: vi.fn(),
}));

/** La fin de partie : qui a gagné, et comment on rejoue. */

const player = (id: string, totalScore: number, finishRank: number, more: Partial<Player> = {}) =>
  ({ id, pseudo: id[0].toUpperCase() + id.slice(1), avatar: '⚡', seat: 0, totalScore, finishRank, eliminated: false, ...more }) as Player;

const over = (you: string, players: Player[]) =>
  ({ code: 'KRTL', you, hostId: 'alice', phase: 'game-over', roundIndex: 6, players, round: null }) as unknown as GameView;

const table = [player('alice', 104, 3, { eliminated: true }), player('bruno', 12, 1), player('chloé', 40, 2)];
const open = (you: string, players = table) => {
  useGame.setState({ serverView: over(you, players), busy: false, error: null });
  return openScreen(GameOver);
};

beforeEach(() => {
  fakeBrowser();
  vi.useFakeTimers();
  vi.mocked(request).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(play).mockClear();
  place.visited = [];
  useNarrator.setState({ lines: [] });
});
afterEach(() => {
  closeScreens();
  useGame.getState().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('une revanche refusée', () => {
  it('se dit au-dessus du bouton, et s’efface à l’essai suivant', async () => {
    const until = new Date(2026, 11, 29, 20, 11).getTime();
    vi.mocked(request).mockResolvedValue({ ok: false, error: { code: 'OPEN_TABLES_PAUSED', until } });
    const screen = open('bruno');
    expect(screen.alerts()).toEqual([]);
    await screen.press(/^Revanche/);
    expect(screen.alerts()).toEqual([expect.stringMatching(/29 décembre.*20:11.*table sur code/)]);
    vi.mocked(request).mockResolvedValue({ ok: true });
    await screen.press(/^Revanche/);
    expect(screen.alerts()).toEqual([]);
  });

  it('ce que la table avait refusé avant la fin ne s’y affiche pas', () => {
    useGame.setState({ serverView: over('bruno', table), busy: false, error: 'Cette combinaison n’est pas posable.' });
    expect(openScreen(GameOver).alerts()).toEqual([]);
  });
});

describe('le résultat', () => {
  it('félicite le vainqueur, et lui seul', () => {
    expect(open('bruno').text()).toContain('Vous gagnez !');
    expect(play).toHaveBeenCalledExactlyOnceWith('victory');
    vi.mocked(play).mockClear();
    const loser = open('alice');
    expect(loser.text()).toContain('Partie terminée');
    expect(loser.text()).not.toContain('Vous gagnez');
    expect(play).toHaveBeenCalledExactlyOnceWith('defeat');
  });

  it('à égalité, dit que la victoire est partagée, et avec qui', () => {
    const tied = [player('alice', 101, 3, { eliminated: true }), player('bruno', 12, 1), player('chloé', 12, 1)];
    expect(open('bruno', tied).text()).toContain('Victoire partagée Vous gagnez à égalité avec Chloé');
    expect(open('alice', tied).text()).toContain('Partie terminée Bruno et Chloé l’emportent');
  });

  it('classe selon le serveur : qui est parti passe derrière, même en tête au score', () => {
    const left = player('zoé', 3, 4, { eliminated: true, forfeited: true, expelled: true });
    expect(open('chloé', [left, ...table]).rows()).toEqual([
      expect.stringMatching(/^1 ⚡ Bruno 12 pt$/),
      expect.stringMatching(/^2 ⚡ Chloé vous 40 pt$/),
      expect.stringMatching(/^3 ⚡ Alice 104 pt · éliminé$/),
      expect.stringMatching(/^4 ⚡ Zoé 3 pt · exclu pour absence$/),
    ]);
  });

  it('laisse masquer ou signaler quelqu’un, d’une seule ligne sous le podium', async () => {
    const screen = open('bruno');
    expect(screen.buttons().at(-1)).toBe('Un problème avec un joueur ?');
    await screen.press('Un problème avec un joueur ?');
    expect(screen.text()).toContain('Masquer ou signaler');
    closeScreens();
    const bots = [player('bruno', 12, 1), player('bot:0', 104, 2)];
    expect(open('bruno', bots).buttons()).not.toContain('Un problème avec un joueur ?');
  });

  it('ne rejoue pas la fanfare quand la vue se redit', () => {
    const screen = open('bruno');
    useGame.setState({ serverView: over('bruno', [...table]) });
    expect(screen.text()).toContain('Vous gagnez !');
    expect(play).toHaveBeenCalledTimes(1);
  });
});

describe('la suite', () => {
  it('la revanche s’offre à tous, et pas au seul hôte', async () => {
    await open('chloé').press(/^Revanche/);
    expect(request).toHaveBeenCalledExactlyOnceWith('room:rematch', undefined);
  });

  it('un second appui ne la redemande pas pendant que la première part', async () => {
    vi.mocked(request).mockReturnValue(new Promise(() => {}));
    const screen = open('chloé');
    await screen.press(/^Revanche/);
    await expect(screen.press(/^Revanche/)).rejects.toThrow('éteint');
    expect(request).toHaveBeenCalledOnce();
  });

  it('suit la revanche qu’un autre a ouverte, sans rien toucher', () => {
    open('alice');
    expect(place.visited).toEqual([]);
    useGame.setState({ serverView: { ...over('alice', table), code: 'NEUF', phase: 'lobby' } });
    expect(place.visited).toEqual(['/salon/NEUF']);
  });

  it('rentrer oublie la table : l’accueil ne doit pas y ramener', async () => {
    await open('alice').press('Retour à l’accueil');
    expect(useGame.getState().serverView).toBeNull();
    expect(place.visited).toEqual(['/']);
  });

  it('sans résultat à montrer, reste la porte de sortie', async () => {
    const screen = openScreen(GameOver);
    expect(screen.buttons()).toEqual(['Retour à l’accueil']);
    await screen.press('Retour à l’accueil');
    expect(place.visited).toEqual(['/']);
    expect(play).not.toHaveBeenCalled();
  });
});

describe('partager', () => {
  it('le dit quand c’est fait, puis repropose', async () => {
    vi.mocked(shareResult).mockResolvedValue('shared');
    const screen = open('bruno');
    await screen.press('Partager le résultat');
    expect(screen.buttons()[0]).toBe('Partagé');
    expect(useNarrator.getState().lines.map((line) => line.text)).toEqual(['Partagé']);
    vi.advanceTimersByTime(2_000);
    expect(screen.buttons()[0]).toBe('Partager le résultat');
  });

  it('ne prétend rien quand on renonce', async () => {
    vi.mocked(shareResult).mockResolvedValue('cancelled');
    const screen = open('bruno');
    await screen.press('Partager le résultat');
    await settle();
    expect(screen.buttons()[0]).toBe('Partager le résultat');
    expect(useNarrator.getState().lines).toEqual([]);
  });
});
