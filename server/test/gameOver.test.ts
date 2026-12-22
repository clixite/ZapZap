import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Room } from '../src/rooms/Room';
import { RoomManager } from '../src/rooms/RoomManager';
import { recordGameOver } from '../src/rooms/recordGameOver';
import { awaitedId, startServer, type TestServer } from './support/server';

/**
 * Ce qui reste d'une partie une fois finie : une ligne d'historique, des
 * statistiques justes — et comptées une seule fois, quoi qu'il arrive ensuite à
 * la table.
 */

let server: TestServer;

beforeEach(async () => {
  server = await startServer({}, (room) => recordGameOver(server.users, room));
  server.users.create('u_alice', 'Alice', '⚡');
  server.users.create('u_bob', 'Bob', '🔥');
});

afterEach(async () => {
  await server.stop();
});

/**
 * Joue la dernière manche d'une partie : l'annonceur gagne, l'autre humain
 * dépasse cent, le robot finit entre les deux.
 */
function playToTheEnd(): { room: Room; winner: string; loser: string; bot: string } {
  const room = server.rooms.create({ id: 'u_alice', pseudo: 'Alice', avatar: '⚡' });
  room.apply({ type: 'ADD_PLAYER', player: { id: 'u_bob', pseudo: 'Bob', avatar: '🔥' } });
  const added = room.addBot();
  if (!added.ok) throw new Error(added.error);
  const bot = added.player.id;
  room.apply({ type: 'SET_PACE', playerId: 'u_alice', pace: 'async' });
  room.apply({ type: 'START_GAME', playerId: 'u_alice' });
  room.apply({ type: 'DEAL', playerId: awaitedId(room.state), handSize: 3 });

  // Le donneur est tiré au sort : on donne la main à un humain, pour que
  // l'annonce soit la sienne.
  const winner = awaitedId(room.state) === 'u_bob' ? 'u_bob' : 'u_alice';
  const loser = winner === 'u_bob' ? 'u_alice' : 'u_bob';
  const round = room.state.round!;
  round.currentSeat = room.state.players.find((p) => p.id === winner)!.seat;
  round.hands = {
    [winner]: [{ suit: 'S', rank: 1 }],
    [loser]: [{ suit: 'H', rank: 13 }],
    [bot]: [{ suit: 'D', rank: 9 }],
  };
  room.state.players.find((p) => p.id === loser)!.totalScore = 95;

  const call = room.apply({ type: 'CALL_ZAP', playerId: winner });
  if (!call.ok) throw new Error(call.error);
  room.apply({ type: 'NEXT_ROUND', playerId: 'u_alice' });
  expect(room.state.phase).toBe('game-over');
  return { room, winner, loser, bot };
}

describe('fin de partie', () => {
  it('ne donne la victoire qu’au vainqueur, et à chacun sa ligne', () => {
    const { room, winner, loser, bot } = playToTheEnd();
    const score = (id: string) => room.state.players.find((p) => p.id === id)!.totalScore;

    expect(server.users.getStats(winner)).toEqual({
      gamesPlayed: 1,
      gamesWon: 1,
      zapsCalled: 1,
      zapsWon: 1,
      // Le plus gros total infligé par une annonce réussie : les deux autres mains.
      bestRound: score(loser) - 95 + score(bot),
    });
    expect(server.users.getStats(loser)).toMatchObject({ gamesPlayed: 1, gamesWon: 0, zapsCalled: 0 });

    const [won] = server.users.getHistory(winner);
    expect(won).toMatchObject({ code: room.code, playersCount: 3, myScore: 0, myRank: 1, won: true });
    const [lost] = server.users.getHistory(loser);
    expect(lost).toMatchObject({ code: room.code, myScore: score(loser), myRank: 3, won: false });
    // Le même tableau pour tous, robot compris, du premier au dernier.
    expect(lost.standings).toEqual(won.standings);
    expect(won.standings.map((s) => s.score)).toEqual([0, score(bot), score(loser)]);
  });

  it('n’ouvre pas de palmarès aux robots', () => {
    const { bot } = playToTheEnd();
    expect(server.users.getStats(bot).gamesPlayed).toBe(0);
    expect(server.users.getHistory(bot)).toEqual([]);
  });

  it('ne compte la partie qu’une fois, même si la table bouge encore', () => {
    const { room, winner, loser } = playToTheEnd();
    // Ce que fait l'écran de fin : on se déconnecte, on revient, on change de pseudo.
    room.apply({ type: 'SET_CONNECTED', playerId: loser, connected: false });
    room.apply({ type: 'SET_CONNECTED', playerId: loser, connected: true });
    room.apply({ type: 'UPDATE_PROFILE', playerId: winner, pseudo: 'Autre', avatar: '🎲' });
    for (const id of [winner, loser]) {
      expect(server.users.getStats(id).gamesPlayed).toBe(1);
      expect(server.users.getHistory(id)).toHaveLength(1);
    }
  });

  it('ni une seconde fois après un redémarrage du serveur', () => {
    const { room, winner, loser } = playToTheEnd();
    server.rooms.stop();
    const revived = new RoomManager(server.io, server.db, {}, (r) => recordGameOver(server.users, r));
    revived.get(room.code)?.apply({ type: 'SET_CONNECTED', playerId: winner, connected: true });
    revived.stop();
    for (const id of [winner, loser]) expect(server.users.getStats(id).gamesPlayed).toBe(1);
  });

  it('se passe d’un joueur dont le compte a été supprimé', () => {
    server.users.deleteAccount('u_bob');
    const { room } = playToTheEnd();
    expect(server.users.getHistory('u_alice')).toHaveLength(1);
    expect(server.users.getHistory('u_bob')).toEqual([]);
    expect(room.state.phase).toBe('game-over');
  });
});
