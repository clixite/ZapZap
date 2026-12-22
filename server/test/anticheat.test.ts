import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cardId, type Card, type GameState } from '@zapzap/shared';
import type { Room } from '../src/rooms/Room';
import { awaitedId, expectOk, join, seat, startServer, type Packet, type TestPlayer, type TestServer } from './support/server';

/**
 * L'anti-triche, cherchée là où elle se joue : dans les cartes.
 *
 * Vérifier qu'une vue ne porte pas la clé « hands » ne protège que de ce
 * nom-là. Ces tests relèvent toutes les cartes présentes dans tout ce qu'un
 * joueur reçoit — vues, événements, accusés de réception, réponses HTTP — et
 * exigent que chacune soit à lui, ou soit déjà passée face visible sur la
 * table. Le nom du champ n'a aucune importance.
 */

let server: TestServer;

beforeEach(async () => {
  server = await startServer();
});

afterEach(async () => {
  await server.stop();
});

/** Toutes les cartes d'un message, en objets comme en identifiants (« H12 »), clés comprises. */
function cardsIn(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    for (const id of value.match(/\b[SHDCX](?:1[0-3]|[0-9])\b/g) ?? []) found.add(id);
  } else if (typeof value === 'object' && value !== null) {
    const { suit, rank } = value as Partial<Card>;
    if (typeof suit === 'string' && typeof rank === 'number') found.add(`${suit}${rank}`);
    for (const [key, inner] of Object.entries(value)) {
      cardsIn(key, found);
      cardsIn(inner, found);
    }
  }
  return found;
}

/** Les cartes passées face visible depuis la donne : la retournée, chaque pose, chaque reprise. */
function shownCards(state: GameState): Card[] {
  return state.round!.log.flatMap((event) => {
    if (event.type === 'deal') return [event.upCard];
    if (event.type === 'discard') return event.combo.cards;
    // Une carte reprise dans la défausse disparaît de la pose qui la portait :
    // c'est cette ligne-ci qui garde la trace de son passage sur la table.
    return event.type === 'draw-discard' ? [event.card] : [];
  });
}

/**
 * Surveille ce que reçoit un joueur, et relève ce qu'il n'aurait pas dû voir.
 *
 * L'autorisation se calcule à l'arrivée du message, sur l'état du serveur : sa
 * main à lui, ce qui est passé sur la table et, une fois la manche close, les
 * mains abattues — mais jamais la pioche.
 */
function watch(player: TestPlayer, room: Room) {
  const mine = new Set<string>();
  const report = { leaks: [] as string[], packets: 0, cards: 0 };
  player.onPacket = ({ event, payload }: Packet) => {
    report.packets += 1;
    const { state } = room;
    if (JSON.stringify(payload ?? null).includes(state.seed)) report.leaks.push(`${event} : la graine`);
    if (!state.round) return;
    for (const card of state.round.hands[player.id] ?? []) mine.add(cardId(card));
    const allowed = new Set([...mine, ...shownCards(state).map(cardId)]);
    if (state.phase === 'round-scoring' || state.phase === 'game-over') {
      for (const hand of Object.values(state.round.hands)) for (const card of hand) allowed.add(cardId(card));
    }
    for (const id of cardsIn(payload)) {
      report.cards += 1;
      if (!allowed.has(id)) report.leaks.push(`${event} : ${id}`);
    }
  };
  return report;
}

/** Un tour complet : pose, puis pioche — dans la défausse une fois sur deux, si on le peut. */
async function playTurn(player: TestPlayer, turn: number): Promise<void> {
  const before = await player.nextView((v) => v.phase === 'playing' && v.round!.legalCombos !== null);
  const [combo] = before.round!.legalCombos!;
  expectOk(await player.emit('game:discard', { cardIds: combo.cards.map(cardId) }));
  const posed = await player.nextView((v) => v.round!.drawOptions !== null);
  const pick = turn % 2 === 1 ? posed.round!.drawOptions![0] : undefined;
  expectOk(await player.emit('game:draw', pick ? { source: 'discard', cardId: pick.cardId } : { source: 'stock' }));
}

describe('le relevé des cartes', () => {
  it('les voit sous toutes leurs formes, sans prendre un code de table pour une carte', () => {
    const payload = { a: [{ suit: 'S', rank: 1 }], b: { H12: true }, c: 'D3+C10', d: 'X0', e: 'SHDC', f: 'H14' };
    expect([...cardsIn(payload)].sort()).toEqual(['C10', 'D3', 'H12', 'S1', 'X0']);
  });
});

describe('aucune carte cachée ne quitte le serveur', () => {
  it('entre humains, à chaque pose et à chaque pioche', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carole');
    expectOk(await players[0].emit('room:setPace', { pace: 'async' }));
    const reports = players.map((p) => watch(p, room));

    expectOk(await players[0].emit('game:start'));
    const dealer = players.find((p) => p.id === awaitedId(room.state))!;
    expectOk(await dealer.emit('game:deal', { handSize: 7 }));

    for (let turn = 0; turn < 9; turn++) {
      await playTurn(players.find((p) => p.id === awaitedId(room.state))!, turn);
      // Le journal s'obtient à la demande : lui aussi doit rester public.
      for (const p of players) expectOk(await p.emit('game:log'));
      for (const p of players) await p.nextView((v) => v.round!.turnsPlayed === turn + 1);
    }

    for (const report of reports) expect(report.leaks).toEqual([]);

    // Et la surveillance surveillait bien quelque chose : il restait des
    // cartes à cacher, et chacun a reçu les siennes.
    expect(room.state.phase).toBe('playing');
    expect(room.state.round!.stock.length).toBeGreaterThan(10);
    players.forEach((p, i) => {
      const hand = room.state.round!.hands[p.id].map(cardId);
      expect([...cardsIn(p.view())]).toEqual(expect.arrayContaining(hand));
      expect(reports[i].cards).toBeGreaterThan(100);
    });
  });

  it('avec des robots, jusqu’à ce que les mains s’abattent', async () => {
    const alice = await join(server, 'alice');
    const { code } = expectOk(await alice.emit<{ code: string }>('room:create'));
    const room = server.rooms.get(code)!;
    for (let i = 0; i < 3; i++) expectOk(await alice.emit('room:addBot'));
    expectOk(await alice.emit('room:setPace', { pace: 'async' }));
    // En pause : la table se joue d'elle-même, et Alice reçoit toujours tout.
    expectOk(await alice.emit('game:away', { away: true }));
    const report = watch(alice, room);

    expectOk(await alice.emit('game:start'));
    await alice.nextView((v) => v.phase === 'round-scoring');

    expect(report.leaks).toEqual([]);
    // Au décompte, les mains sont bien abattues — et la pioche, toujours pas.
    const revealed = cardsIn(alice.view().round!.revealedHands);
    expect(revealed.size).toBeGreaterThan(0);
    expect(alice.received.filter((p) => p.event === 'game:event').length).toBeGreaterThan(5);
  });

  it('ni par la liste des parties en cours', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    expectOk(await players[0].emit('room:setPace', { pace: 'async' }));
    expectOk(await players[0].emit('game:start'));
    const dealer = players.find((p) => p.id === awaitedId(room.state))!;
    expectOk(await dealer.emit('game:deal', { handSize: 5 }));

    for (const p of players) {
      const res = await fetch(`${server.url}/api/me/games`, { headers: { authorization: `Bearer ${p.token}` } });
      const body = await res.text();
      expect(body).toContain(room.code);
      expect([...cardsIn(body)]).toEqual([]);
      expect(body).not.toContain(room.state.seed);
    }
  });
});

describe('ce qu’on peut déduire', () => {
  it('ne dit à personne d’autre qu’un joueur est en mesure d’annoncer', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    expectOk(await players[0].emit('room:setPace', { pace: 'async' }));
    expectOk(await players[0].emit('game:start'));
    const dealer = players.find((p) => p.id === awaitedId(room.state))!;
    expectOk(await dealer.emit('game:deal', { handSize: 3 }));

    const current = players.find((p) => p.id === awaitedId(room.state))!;
    const other = players.find((p) => p !== current)!;
    room.state.round!.hands[current.id] = [{ suit: 'S', rank: 1 }];
    room.broadcastViews();

    await current.nextView((v) => v.round!.canZap);
    // Un aller-retour : la vue lue est bien celle d'après, et non la donne.
    expectOk(await other.emit('game:log'));
    expect(other.view().round).toMatchObject({ canZap: false, legalCombos: null, drawOptions: null });
  });

  it('n’envoie rien à qui n’est pas à la table', async () => {
    const outsider = await join(server, 'curieuse');
    const { players, room } = await seat(server, 'alice', 'bob');
    expectOk(await players[0].emit('room:setPace', { pace: 'async' }));
    expectOk(await players[0].emit('game:start'));
    const dealer = players.find((p) => p.id === awaitedId(room.state))!;
    expectOk(await dealer.emit('game:deal', { handSize: 5 }));
    await playTurn(players.find((p) => p.id === awaitedId(room.state))!, 0);

    // Un aller-retour : tout ce que le serveur lui aurait envoyé est arrivé.
    expectOk(await outsider.emit('room:openTables'));
    // Sa propre liste de joueurs masqués, dite à la connexion, et rien d'autre.
    expect(outsider.received[0]).toEqual({ event: 'players:hidden', payload: { ids: [] } });
    expect(outsider.received.slice(1).map((p) => p.event)).toEqual(['accusé de room:openTables']);
  });
});
