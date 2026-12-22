import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ack, GameView, TransientEvent } from '@zapzap/shared';
import * as socketModule from '../src/socket';
import { useGame } from '../src/store/game';
import { hiddenReceived, hidePlayer, unhidePlayer } from '../src/store/hidden';

/**
 * La partie vue du client : à quelle table on est, ce qu'on affiche, et ce
 * qu'on fait quand le serveur dit non.
 *
 * La connexion est remplacée par une boîte dont le test tient les deux bouts :
 * il joue le serveur, et lit ce qu'on lui a demandé.
 */

vi.mock('../src/socket', async (original) => ({
  ...(await original<typeof socketModule>()),
  getSocket: vi.fn(),
  request: vi.fn(),
}));

type Handler = (payload?: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
const socket = {
  connected: true,
  on: (event: string, handler: Handler) => {
    handlers.set(event, (handlers.get(event) ?? new Set()).add(handler));
    return socket;
  },
  off: (event: string, handler: Handler) => {
    handlers.get(event)?.delete(handler);
    return socket;
  },
};

/** Le serveur parle. */
const serverSends = (event: string, payload?: unknown) => {
  for (const handler of [...(handlers.get(event) ?? [])]) handler(payload);
};

const asked: { event: string; payload: unknown; answer: (ack: Ack<object>) => void }[] = [];
const OK: Ack<object> = { ok: true };
const NO: Ack<object> = { ok: false, error: { code: 'NOT_YOUR_TURN', message: 'Ce n’est pas votre tour.' } };

const view = (code: string, hand: object[] = [{ suit: 'S', rank: 1 }, { suit: 'H', rank: 7 }]): GameView =>
  ({
    code,
    you: 'moi',
    phase: 'playing',
    players: [{ id: 'moi', pseudo: 'Moi' }],
    round: { myHand: hand, handCounts: { moi: hand.length }, stockCount: 9, turnStep: 'discard', drawOptions: null },
  }) as unknown as GameView;

const game = () => useGame.getState();
let stopListening: () => void;

beforeEach(() => {
  handlers.clear();
  asked.length = 0;
  vi.mocked(socketModule.getSocket).mockReturnValue(socket as never);
  vi.mocked(socketModule.request).mockImplementation(
    (event, payload) => new Promise((answer) => asked.push({ event, payload, answer: answer as never })),
  );
  game().clear();
  stopListening = game().listen();
});

afterEach(() => stopListening());

describe('à quelle table on est', () => {
  it('affiche la table demandée, et ignore la vue en retard d’une autre', () => {
    void game().join('AAAA');
    serverSends('game:view', view('AAAA'));
    void game().join('BBBB');
    serverSends('game:view', view('BBBB'));
    serverSends('game:view', view('AAAA'));
    expect(game().view()?.code).toBe('BBBB');
  });

  it('redemande sa place à chaque reconnexion', () => {
    void game().join('AAAA');
    asked.length = 0;
    serverSends('connect');
    expect(asked).toMatchObject([{ event: 'room:join', payload: { code: 'AAAA' } }]);
  });

  it('ne redemande rien si l’on n’allait nulle part', () => {
    serverSends('connect');
    expect(asked).toEqual([]);
  });

  it('suit la revanche ouverte par un autre', () => {
    void game().join('AAAA');
    serverSends('game:view', view('AAAA'));
    asked.length = 0;
    serverSends('game:event', { type: 'rematch', code: 'BBBB' } satisfies TransientEvent);
    expect(asked).toMatchObject([{ event: 'room:join', payload: { code: 'BBBB' } }]);
    serverSends('game:view', view('BBBB'));
    expect(game().view()?.code).toBe('BBBB');
  });
});

describe('quelqu’un que j’ai masqué', () => {
  const table = { ...view('AAAA'), players: [{ id: 'moi', pseudo: 'Moi' }, { id: 'u_b', pseudo: 'Grossier', avatar: '🐺' }] } as GameView;
  const names = () => game().view()!.players.map((p) => p.pseudo);

  beforeEach(() => {
    void game().join('AAAA');
    asked.length = 0;
  });
  afterEach(() => hiddenReceived({ ids: [] }));

  it('n’a plus de nom dans la vue, dès la première', () => {
    hiddenReceived({ ids: ['u_b'] });
    serverSends('game:view', table);
    expect(names()).toEqual(['Moi', 'Masqué']);
  });

  it('le perd et le retrouve sans attendre la vue suivante', async () => {
    serverSends('game:view', table);
    const hiding = hidePlayer('AAAA', 'u_b');
    expect(asked[0]).toMatchObject({ event: 'player:hide', payload: { code: 'AAAA', playerId: 'u_b' } });
    expect(names()).toEqual(['Moi', 'Grossier']);
    asked[0].answer(OK);
    await hiding;
    expect(names()).toEqual(['Moi', 'Masqué']);

    const back = unhidePlayer('u_b');
    expect(asked[1]).toMatchObject({ event: 'player:unhide', payload: { playerId: 'u_b' } });
    asked[1].answer(OK);
    await back;
    expect(names()).toEqual(['Moi', 'Grossier']);
  });

  it('le garde si le serveur refuse', async () => {
    serverSends('game:view', table);
    const hiding = hidePlayer('AAAA', 'u_b');
    asked[0].answer(NO);
    expect(await hiding).toMatchObject({ ok: false });
    expect(names()).toEqual(['Moi', 'Grossier']);
  });

  it('ses réactions n’arrivent pas jusqu’à l’écran', () => {
    hiddenReceived({ ids: ['u_b'] });
    serverSends('game:view', table);
    serverSends('game:event', { type: 'dealt', dealerId: 'u_b', handSize: 5 });
    serverSends('game:event', { type: 'emote', playerId: 'u_b', emote: 'wow' });
    expect(game().lastEvent).toMatchObject({ type: 'dealt' });
  });
});

describe('sorti de la table', () => {
  beforeEach(() => {
    void game().join('AAAA');
    serverSends('game:view', view('AAAA'));
    serverSends('room:closed', { reason: 'Vous avez été retiré de la partie.' });
  });

  it('la table disparaît, et le joueur sait pourquoi', () => {
    expect(game().view()).toBeNull();
    expect(game().error).toBeTruthy();
    expect(game().denied).toBe('AAAA');
  });

  it('on ne se rassoit pas tout seul à la reconnexion', () => {
    asked.length = 0;
    serverSends('connect');
    expect(asked).toEqual([]);
  });

  it('mais on peut y revenir si on le demande', () => {
    void game().join('AAAA');
    expect(game().denied).toBeNull();
    serverSends('game:view', view('AAAA'));
    expect(game().view()?.code).toBe('AAAA');
  });
});

describe('un coup', () => {
  const handOf = () => game().view()!.round!.myHand.length;
  const discard = () => game().play('game:discard', { cardIds: ['H7'] }, { kind: 'discard', cardIds: ['H7'] });

  beforeEach(() => {
    void game().join('AAAA');
    asked.length = 0;
    serverSends('game:view', view('AAAA'));
  });

  it('se voit avant la réponse, et bloque les boutons en attendant', () => {
    void discard();
    expect(asked).toMatchObject([{ event: 'game:discard', payload: { cardIds: ['H7'] } }]);
    expect(handOf()).toBe(1);
    expect(game().busy).toBe(true);
  });

  it('accepté, reste affiché jusqu’à la vue du serveur, qui fait foi', async () => {
    const played = discard();
    asked[0].answer(OK);
    expect(await played).toBe(true);
    expect(game().busy).toBe(false);
    // La carte ne revient pas en main le temps d'un aller-retour.
    expect(handOf()).toBe(1);

    // Tout ce que le serveur dit, et rien du coup en vol par-dessus.
    const truth = view('AAAA', [{ suit: 'S', rank: 1 }, { suit: 'D', rank: 2 }, { suit: 'D', rank: 3 }]);
    serverSends('game:view', truth);
    expect(game().view()).toEqual(truth);
  });

  it('refusé, revient en main et le dit', async () => {
    const played = discard();
    asked[0].answer(NO);
    expect(await played).toBe(false);
    expect(handOf()).toBe(2);
    expect(game().error).toBeTruthy();
    expect(game().busy).toBe(false);
  });

  it('le suivant efface l’erreur du précédent', async () => {
    const refused = discard();
    asked[0].answer(NO);
    await refused;
    void discard();
    expect(game().error).toBeNull();
  });
});

describe('l’écoute', () => {
  it('se débranche entièrement', () => {
    stopListening();
    serverSends('game:view', view('AAAA'));
    expect(game().view()).toBeNull();
    expect([...handlers.values()].every((set) => set.size === 0)).toBe(true);
  });

  it('sans connexion, ne branche rien et ne casse rien', () => {
    vi.mocked(socketModule.getSocket).mockReturnValue(null);
    expect(() => game().listen()()).not.toThrow();
  });
});
