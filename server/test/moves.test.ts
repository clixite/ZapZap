import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cardId, turnOf, type Ack } from '@zapzap/shared';
import { describeState, FAST, giveTurnTo, ok, startBench, until, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * Un coup arrive parfois bien après avoir été joué.
 *
 * Le réseau le retient, l'écran l'annonce perdu, le joueur le refait — puis le
 * premier arrive. Sans rien qui dise à quel moment il s'adressait, le serveur le
 * jouait au tour suivant, ou à la table ouverte entre-temps.
 */
describe('un coup en retard', () => {
  let bench: Bench;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let code: string;

  const room = (at = code) => bench.room(at);
  const refusal = (ack: Ack<unknown>) => (ack.ok ? 'accepté' : ack.error.code);
  /** Ce qu'un client joint à son coup : la table et le moment qu'il a sous les yeux. */
  const now = (at = code) => ({ code: at, turn: turnOf(room(at).state)! });
  const firstCard = (player: BenchPlayer) => cardId(room().state.round!.hands[player.id][0]);

  async function table(host: BenchPlayer, guest: BenchPlayer): Promise<string> {
    const { code: made } = ok(await host.emit<{ code: string }>('room:create'));
    ok(await guest.emit('room:join', { code: made }));
    ok(await host.emit('room:setPace', { pace: 'async' }));
    ok(await host.emit('game:start'));
    giveTurnTo(room(made), host.id);
    return made;
  }
  /** Le tour entier d'un joueur : poser, piocher. */
  async function turn(player: BenchPlayer) {
    ok(await player.emit('game:discard', { cardIds: [firstCard(player)], ...now() }));
    ok(await player.emit('game:draw', { source: 'stock', ...now() }));
  }

  beforeEach(async () => {
    bench = await startBench({ ...FAST, restoreSpreadMs: 0 });
    alice = await bench.player('alice');
    bob = await bench.player('bob');
    code = await table(alice, bob);
    ok(await alice.emit('game:deal', { handSize: 5, ...now() }));
    giveTurnTo(room(), alice.id);
  });
  afterEach(() => bench.stop());

  it('ne se joue pas au tour d’après', async () => {
    ok(await alice.emit('game:discard', { cardIds: [firstCard(alice)] }));
    const late = { source: 'stock', ...now() };
    ok(await alice.emit('game:draw', late));
    await turn(bob);
    ok(await alice.emit('game:discard', { cardIds: [firstCard(alice)] }));

    // C'est bien à Alice de piocher : rien d'autre que le moment ne l'écarte.
    const before = describeState(room().state);
    expect(refusal(await alice.emit('game:draw', late))).toBe('BAD_PHASE');
    expect(describeState(room().state)).toBe(before);
    ok(await alice.emit('game:draw', { source: 'stock', ...now() }));
  });

  it('ni une pose, ni une annonce', async () => {
    const late = now();
    ok(await alice.emit('game:discard', { cardIds: [firstCard(alice)] }));
    ok(await alice.emit('game:draw', { source: 'stock' }));
    await turn(bob);
    // De quoi annoncer pour de bon : seul le moment l'en empêche.
    room().state.round!.hands[alice.id] = [{ suit: 'S', rank: 1 }];

    expect(refusal(await alice.emit('game:discard', { cardIds: ['S1'], ...late }))).toBe('BAD_PHASE');
    expect(refusal(await alice.emit('game:zap', late))).toBe('BAD_PHASE');
    expect(room().state.phase).toBe('playing');
    ok(await alice.emit('game:zap', now()));
    expect(room().state.phase).toBe('round-scoring');
  });

  it('ni une donne, à la manche suivante', async () => {
    const late = { ...now(), turn: { round: 0, turnsPlayed: 0, step: 'deal' } };
    room().state.round!.hands[alice.id] = [{ suit: 'S', rank: 1 }];
    ok(await alice.emit('game:zap', now()));
    ok(await alice.emit('game:nextRound'));
    giveTurnTo(room(), alice.id);
    expect(refusal(await alice.emit('game:deal', { handSize: 3, ...late }))).toBe('BAD_PHASE');
    expect(room().state.phase).toBe('dealing');
    ok(await alice.emit('game:deal', { handSize: 3, ...now() }));
  });

  it('ne se joue pas à la table ouverte entre-temps', async () => {
    const second = await table(alice, bob);
    const before = [describeState(room().state), describeState(room(second).state)];
    // Son onglet regarde la seconde ; le coup visait la première.
    expect(refusal(await alice.emit('game:discard', { cardIds: [firstCard(alice)], ...now(code) }))).toBe('NOT_IN_ROOM');
    expect([describeState(room().state), describeState(room(second).state)]).toEqual(before);
  });

  it('nommée, la table n’est plus à deviner après un redémarrage', async () => {
    await table(alice, bob);
    bench.restart();
    alice = await bench.player('alice');
    // Deux parties, et l'onglet n'a pas encore redit laquelle il regarde.
    const card = firstCard(alice);
    expect(refusal(await alice.emit('game:discard', { cardIds: [card] }))).toBe('NOT_IN_ROOM');
    ok(await alice.emit('game:discard', { cardIds: [card], ...now(code) }));
    expect(room().state.round!.turnStep).toBe('draw');
  });

  it('un client d’avant, qui ne dit rien, joue comme avant', async () => {
    ok(await alice.emit('game:discard', { cardIds: [firstCard(alice)] }));
    ok(await alice.emit('game:draw', { source: 'stock' }));
    await turn(bob);
    room().state.round!.hands[alice.id] = [{ suit: 'S', rank: 1 }];
    ok(await alice.emit('game:zap'));
  });

  it('un moment mal formé est refusé, pas ignoré', async () => {
    for (const bad of [{ turn: 'hier' }, { turn: { round: 0 } }, { code: 12 }]) {
      const ack = await alice.emit('game:discard', { cardIds: [firstCard(alice)], ...bad });
      expect(refusal(ack)).toBe('INVALID_PAYLOAD');
      expect(refusal(await alice.emit('game:zap', bad))).toBe('INVALID_PAYLOAD');
    }
  });
});

describe('la fin d’une table dit laquelle c’est', () => {
  let bench: Bench;
  beforeEach(async () => {
    bench = await startBench();
  });
  afterEach(() => bench.stop());

  it('retiré par l’hôte, ou table fermée pour tous', async () => {
    const alice = await bench.player('alice');
    const bob = await bench.player('bob');
    const closed: Record<string, unknown> = {};
    for (const player of [alice, bob]) {
      player.socket.on('room:closed', (payload: unknown) => (closed[player.id] = payload));
    }
    const { code } = ok(await alice.emit<{ code: string }>('room:create'));
    ok(await bob.emit('room:join', { code }));
    ok(await alice.emit('room:kick', { playerId: bob.id }));
    bench.rooms.remove(code, 'La table a fermé.');
    expect(await until(() => alice.id in closed && bob.id in closed)).toBe(true);
    expect(closed[bob.id]).toEqual({ code: 'REMOVED', reason: 'Vous avez été retiré de la partie.' });
    expect(closed[alice.id]).toEqual({ code: 'CLOSED', reason: 'La table a fermé.' });
  });
});
