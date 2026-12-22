import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { GameView, Player } from '@zapzap/shared';
import { TableMenu } from '../src/components/TableMenu';
import { PlayerSheet } from '../src/components/PlayerSheet';
import { request } from '../src/socket';
import { useGame } from '../src/store/game';
import { hiddenReceived } from '../src/store/hidden';
import { fakeBrowser } from './browser';
import { closeScreens, openScreen, settle } from './screen';

vi.mock('react', () => import('./miniReact'));
vi.mock('zustand', async () => (await import('./screen')).stores);
vi.mock('react-router-dom', async () => (await import('./screen')).router);
vi.mock('../src/hooks/useModal', () => ({ useModal: () => ({ current: null }) }));
vi.mock('../src/socket', async (original) => ({
  ...(await original<typeof import('../src/socket')>()),
  getSocket: () => null,
  request: vi.fn(),
}));

/** Masquer quelqu'un, ou le signaler : deux gestes depuis la table, et il n'en sait rien. */

const seat = (id: string, pseudo: string, more: Partial<Player> = {}) => ({ id, pseudo, avatar: '🦊', photo: null, ...more }) as Player;
const ALICE = seat('u_alice', 'Alice');
const BRUNO = seat('u_bruno', 'Bruno');
const CHLOE = seat('u_chloe', 'Chloé', { photo: '/photo/chloe' });
const VOLT = seat('bot:0', 'Volt');
const GONE = seat('u_gone', 'Compte supprimé', { deleted: true });
const table = (...players: Player[]) => ({ code: 'KRTL', you: 'u_alice', phase: 'playing', players }) as unknown as GameView;

let closed: Mock<() => void>;
const open = (view: GameView, about?: string) => openScreen(() => PlayerSheet({ view, about, onClose: closed }));
const asked = () => vi.mocked(request).mock.calls;

beforeEach(() => {
  fakeBrowser();
  closed = vi.fn<() => void>();
  vi.mocked(request).mockReset().mockResolvedValue({ ok: true });
  hiddenReceived({ ids: [] });
});
afterEach(() => {
  closeScreens();
  useGame.getState().clear();
  vi.unstubAllGlobals();
});

describe('signaler', () => {
  it('part au premier motif touché, et se dit sans rien promettre', async () => {
    const screen = open(table(ALICE, BRUNO), 'u_bruno');
    expect(screen.text()).toContain('Bruno n’en saura rien');
    await screen.press('Nom choquant');
    expect(asked()).toEqual([['player:report', { code: 'KRTL', playerId: 'u_bruno', reason: 'name' }]]);
    expect(screen.text()).toContain('C’est signalé, merci.');
    expect(screen.buttons()).not.toContain('Comportement gênant');
  });

  it('ne propose le motif « photo » que devant une photo', () => {
    expect(open(table(ALICE, BRUNO), 'u_bruno').buttons()).not.toContain('Photo choquante');
    closeScreens();
    expect(open(table(ALICE, CHLOE), 'u_chloe').buttons()).toContain('Photo choquante');
  });

  it('un refus se dit sur place, et l’on peut recommencer', async () => {
    vi.mocked(request).mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED' } });
    const screen = open(table(ALICE, BRUNO), 'u_bruno');
    await screen.press('Comportement gênant');
    expect(screen.alerts()).toHaveLength(1);
    expect(screen.text()).not.toContain('C’est signalé');
    await screen.press('Comportement gênant');
    expect(screen.alerts()).toEqual([]);
    expect(screen.text()).toContain('C’est signalé, merci.');
  });

  it('une photo reste signalable après avoir masqué son auteur', async () => {
    const view = table(ALICE, CHLOE);
    useGame.setState({ received: view, serverView: view });
    hiddenReceived({ ids: ['u_chloe'] });
    const screen = open(useGame.getState().serverView!, 'u_chloe');
    expect(screen.text()).not.toContain('Chloé');
    expect(screen.buttons()).toContain('Photo choquante');
  });
});

describe('masquer', () => {
  it('se fait et se défait au même endroit', async () => {
    const screen = open(table(ALICE, BRUNO), 'u_bruno');
    await screen.press(/^Masquer/);
    expect(asked()[0]).toEqual(['player:hide', { code: 'KRTL', playerId: 'u_bruno' }]);
    await screen.press(/^Ne plus masquer/);
    expect(asked()[1]).toEqual(['player:unhide', { playerId: 'u_bruno' }]);
    expect(screen.buttons().some((name) => name.startsWith('Masquer'))).toBe(true);
  });
});

describe('choisir de qui l’on parle', () => {
  it('liste les autres humains : ni moi, ni un robot, ni un compte supprimé', async () => {
    const screen = open(table(ALICE, BRUNO, VOLT, CHLOE, GONE));
    expect(screen.rows()).toEqual([expect.stringContaining('Bruno'), expect.stringContaining('Chloé')]);
    await screen.press(/Chloé/);
    await screen.press('Comportement gênant');
    expect(asked()[0][1]).toMatchObject({ playerId: 'u_chloe' });
  });

  it('va droit au but quand il n’y en a qu’un', () => {
    expect(open(table(ALICE, BRUNO, VOLT)).buttons()).toContain('Nom choquant');
  });

  it('se referme si le joueur est reparti du salon', () => {
    open(table(ALICE, VOLT), 'u_bruno');
    expect(closed).toHaveBeenCalled();
  });
});

describe('le menu de la table', () => {
  const menu = (view: GameView) => openScreen(() => TableMenu({ view, onClose: closed, onPause: vi.fn(), onMenu: vi.fn(), onQuit: vi.fn() }));

  it('mène à la même liste', async () => {
    const screen = menu(table(ALICE, BRUNO, CHLOE));
    await screen.press('Un problème avec un joueur ?');
    await settle();
    expect(screen.rows()).toHaveLength(2);
  });

  it('n’en parle pas à qui joue contre des robots', () => {
    expect(menu(table(ALICE, VOLT)).buttons()).not.toContain('Un problème avec un joueur ?');
  });
});
