import type { GameView, TransientEvent } from '@zapzap/shared';
import { beforeEach, expect, it, vi } from 'vitest';
import { Table } from '../src/screens/Table';
import { useGame } from '../src/store/game';
import { useSession } from '../src/store/session';
import { PlayerSeats } from '../src/components/PlayerSeats';
import { RoundRecap } from '../src/components/RoundRecap';
import { TableSounds } from '../src/components/TableEvents';
import { find, mount, useEffect } from './miniReact';

/**
 * Combien de fois la table entière se redessine pour un coup.
 *
 * Chaque coup arrive en deux messages, la vue et l'événement qui la raconte. Elle
 * se redessinait à chacun, puis encore pour vider une sélection déjà vide : trois
 * à quatre fois par coup, cartes et sièges compris.
 */

vi.mock('react', () => import('./miniReact'));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {}, useParams: () => ({ code: 'ABCD' }), Link: 'a' }));
vi.mock('../src/audio', () => ({ play: () => {}, isMuted: () => true }));
vi.mock('../src/hooks/useWakeLock', () => ({ useWakeLock: () => {} }));
vi.mock('../src/hooks/useTitle', () => ({ useTitle: () => {} }));
vi.mock('../src/hooks/useFocusFollow', () => ({ useFocusFollow: () => {} }));

/** Ce que le composant a lu des magasins à son dernier rendu : c'est ce qui le redessine. */
const { reads } = vi.hoisted(() => ({ reads: [] as { read: () => unknown; value: unknown }[] }));
vi.mock('zustand', () => ({
  create: (init: (set: (patch: object) => void, get: () => object) => object) => {
    const listeners = new Set<(now: object, before: object) => void>();
    let state: object;
    const setState = (patch: object) => {
      const before = state;
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener(state, before));
    };
    state = init(setState, () => state);
    const store = (select: (state: object) => unknown) => {
      const read = () => select(state);
      reads.push({ read, value: read() });
      return read();
    };
    return Object.assign(store, {
      getState: () => state,
      setState,
      subscribe: (listener: (now: object, before: object) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
  },
}));

const player = (id: string, seat: number) => ({
  id, seat, pseudo: id, avatar: '🌊', photo: null, connected: true, away: false, totalScore: 0, eliminated: false,
});
const view = (currentSeat: number, turnStep: 'discard' | 'draw'): GameView =>
  ({
    code: 'ABCD', you: 'moi', phase: 'playing', pace: 'live', roundIndex: 0, hostId: 'moi', variants: {},
    players: [player('moi', 0), player('lea', 1), player('tom', 2)],
    round: {
      roundIndex: 0, dealerSeat: 0, currentSeat, turnStep, myHand: [], handCounts: { moi: 5, lea: 5, tom: 5 },
      stockCount: 30, discardPileCount: 1, lastDiscard: null, pendingDiscard: null, drawOptions: null,
      legalCombos: null, canZap: false, zapCall: null, dealChoices: null,
    },
  }) as unknown as GameView;

/** La table, assise. Rend de quoi lui envoyer un message, et combien de rendus il coûte. */
function seated() {
  let renders = 0;
  const table = mount(() => {
    reads.length = 0;
    // Sans dépendance : une fois par rendu abouti. En tête, pour compter avant les
    // effets de la table, qui peuvent la redessiner aussitôt.
    useEffect(() => void renders++);
    return Table();
  }, {});
  return (patch: { serverView?: GameView; lastEvent?: TransientEvent }) => {
    renders = 0;
    useGame.setState(patch);
    if (reads.some(({ read, value }) => !Object.is(read(), value))) table.update({});
    return renders;
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => 'true', setItem: () => {} });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} });
  useSession.setState({ user: { id: 'moi' } as never, connected: true });
  useGame.setState({ serverView: view(1, 'discard'), lastEvent: null, pending: null });
});

it('se redessine une fois par vue, même quand le tour change', () => {
  const receive = seated();
  expect(receive({ serverView: view(1, 'draw') })).toBe(1);
  expect(receive({ serverView: view(2, 'discard') })).toBe(1);
});

it('ne se redessine pas pour l’événement qui raconte le coup', () => {
  const receive = seated();
  expect(receive({ lastEvent: { type: 'drew-stock', playerId: 'lea' } })).toBe(0);
  expect(receive({ lastEvent: { type: 'drew-stock', playerId: 'tom' } })).toBe(0);
});

it('se redessine pour une réaction, qu’elle montre sur le siège', () => {
  const receive = seated();
  expect(receive({ lastEvent: { type: 'emote', playerId: 'lea', emote: 'clap' } })).toBeGreaterThan(0);
});

it('écoute les sons dès l’attente, à la même place : la vue qui arrive ne rejoue pas un vieil événement', () => {
  useGame.setState({ serverView: null });
  const waiting = mount(Table, {}).output() as { props: { children: { type: unknown }[] } };
  useGame.setState({ serverView: view(1, 'discard') });
  const playing = mount(Table, {}).output() as typeof waiting;
  for (const screen of [waiting, playing]) expect(screen.props.children[0].type).toBe(TableSounds);
  expect(find(playing, (node) => node.type === TableSounds)).toHaveLength(1);
});

it('ne laisse pas les sièges sous la feuille du décompte, où seuls un lecteur d’écran et le clavier les trouvaient', () => {
  useGame.setState({ serverView: { ...view(1, 'discard'), phase: 'round-scoring' } });
  const scoring = mount(Table, {}).output();
  expect(find(scoring, (node) => node.type === RoundRecap)).toHaveLength(1);
  expect(find(scoring, (node) => node.type === PlayerSeats)).toHaveLength(0);
});
