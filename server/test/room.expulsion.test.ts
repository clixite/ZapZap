import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ack } from '@zapzap/shared';
import { config } from '../src/config';
import {
  bringToScoring,
  describeState,
  FAST,
  giveTurnTo,
  ok,
  pending,
  startBench,
  until,
  type Bench,
  type BenchPlayer,
} from './helpers/bench';

/**
 * « Chacun son heure », mais pas indéfiniment : vingt-quatre heures sans jouer,
 * et l'on est exclu de la partie.
 *
 * Le temps ne se fait pas attendre ici : c'est le balayage qui applique la
 * règle, et on lui donne l'heure qu'on veut.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LIMIT = config.asyncTurnLimitMs;

describe('« chacun son heure », sans jouer pendant 24 heures', () => {
  let bench: Bench;
  let alice: BenchPlayer;
  let bob: BenchPlayer;
  let carl: BenchPlayer;
  let code: string;
  /** Le moment où la table s'est mise à attendre Alice. */
  let start: number;

  const room = () => bench.room(code);
  const seat = (player: BenchPlayer) => room().state.players.find((p) => p.id === player.id)!;
  const refusal = (ack: Ack<unknown>) => (ack.ok ? 'accepté' : ack.error.code);

  /** Alice, Bob et Carl à table, la donne est à Alice, et personne ne regarde. */
  async function open(names: ('bob' | 'carl')[] = ['bob', 'carl']) {
    alice = await bench.player('alice');
    ({ code } = ok(await alice.emit<{ code: string }>('room:create')));
    for (const name of names) {
      const player = await bench.player(name);
      if (name === 'bob') bob = player;
      else carl = player;
      ok(await player.emit('room:join', { code }));
    }
    ok(await alice.emit('room:setPace', { pace: 'async' }));
    ok(await alice.emit('game:start'));
    giveTurnTo(room(), alice.id);
    // La donne vient de changer de mains sous le nez du moteur : un coup neutre
    // pour que la table prenne note de qui elle attend.
    room().apply({ type: 'SET_CONNECTED', playerId: alice.id, connected: true });
    start = Date.now();
  }
  const gone = async (...players: BenchPlayer[]) => {
    const expected = room().connectedCount() - players.length;
    for (const player of players) player.leave();
    expect(await until(() => room().connectedCount() === expected)).toBe(true);
  };

  beforeEach(async () => {
    bench = await startBench({ ...FAST, restoreSpreadMs: 0 });
  });
  afterEach(() => bench.stop());

  it('exclut le donneur absent, et la partie continue sans lui', async () => {
    await open();
    await gone(alice, carl);

    bench.rooms.sweep(start + LIMIT - MINUTE);
    expect(seat(alice)).toMatchObject({ eliminated: false });
    expect(pending(room().state)!.id).toBe(alice.id);

    bench.rooms.sweep(start + LIMIT + MINUTE);
    expect(seat(alice)).toMatchObject({ eliminated: true, forfeited: true, expelled: true, finishRank: 3 });
    expect(room().state.phase).toBe('dealing');
    expect(pending(room().state)!.id).toBe(bob.id);
  });

  it('exclut celui dont c’est le tour, et dit aux autres pourquoi il n’est plus là', async () => {
    await open();
    ok(await alice.emit('game:deal', { handSize: 5 }));
    expect(pending(room().state)!.id).toBe(bob.id);
    await gone(bob);

    bench.rooms.sweep(Date.now() + LIMIT + MINUTE);
    const view = await alice.nextView((v) => v.players.find((p) => p.id === bob.id)!.eliminated);
    expect(view.players.find((p) => p.id === bob.id)).toMatchObject({ forfeited: true, expelled: true });
    expect(pending(room().state)!.id).toBe(carl.id);

    expect(await until(() => alice.events.some((e) => e.type === 'player-expelled'))).toBe(true);
    expect(alice.events).toContainEqual({ type: 'player-expelled', playerId: bob.id, pseudo: 'bob' });
    // Il n'est ni parti, ni sorti à cent points.
    const announced = alice.events.map((e) => e.type);
    expect(announced).not.toContain('player-left');
    expect(announced).not.toContain('player-eliminated');
  });

  it('à deux, l’autre gagne', async () => {
    await open(['bob']);
    await gone(alice);
    bench.rooms.sweep(start + LIMIT + MINUTE);
    expect(room().state.phase).toBe('game-over');
    expect(seat(bob).finishRank).toBe(1);
    expect(seat(alice)).toMatchObject({ finishRank: 2, expelled: true });
  });

  it('chaque coup joué rend vingt-quatre heures', async () => {
    await open();
    await gone(bob, carl);
    room().state.awaiting!.since -= 23 * HOUR;
    ok(await alice.emit('game:deal', { handSize: 5 }));
    bench.rooms.sweep(Date.now() + 23 * HOUR);
    expect(room().state.players.some((p) => p.eliminated)).toBe(false);
    bench.rooms.sweep(Date.now() + LIMIT + MINUTE);
    expect(seat(bob).expelled).toBe(true);
    expect(seat(alice).expelled).toBeUndefined();
  });

  it('ne touche pas à un joueur en pause, et lui rend un délai entier à son retour', async () => {
    await open(['bob']);
    // Tout le monde en pause : la table dort, et la donne reste à Alice.
    room().apply({ type: 'SET_AWAY', playerId: bob.id, away: true });
    await gone(bob);
    room().apply({ type: 'SET_AWAY', playerId: alice.id, away: true });
    await gone(alice);
    // Le robot a pu commencer à jouer pour Alice pendant qu'elle regardait encore.
    const before = describeState(room().state);
    bench.rooms.sweep(Date.now() + 3 * LIMIT);
    expect(room().state.players.some((p) => p.eliminated)).toBe(false);
    expect(describeState(room().state)).toBe(before);

    const awaited = pending(room().state)!;
    room().apply({ type: 'SET_AWAY', playerId: awaited.id, away: false });
    bench.rooms.sweep(Date.now() + LIMIT - MINUTE);
    expect(room().state.players.some((p) => p.eliminated)).toBe(false);
    bench.rooms.sweep(Date.now() + LIMIT + MINUTE);
    expect(room().state.players.find((p) => p.id === awaited.id)).toMatchObject({ expelled: true });
  });

  it('n’existe pas en direct', async () => {
    await open();
    room().state.pace = 'live';
    room().apply({ type: 'SET_CONNECTED', playerId: alice.id, connected: true });
    bench.rooms.sweep(Date.now() + LIMIT + MINUTE);
    expect(room().state.players.some((p) => p.eliminated)).toBe(false);
  });

  it('une table qui lève n’empêche pas les suivantes d’être balayées', async () => {
    await open();
    await gone(alice, bob, carl);
    const sick = bench.rooms.create({ id: 'u_malade', pseudo: 'malade', avatar: '⚡' });
    sick.apply({ type: 'ADD_PLAYER', player: { id: 'u_autre', pseudo: 'autre', avatar: '⚡' } });
    sick.apply({ type: 'SET_PACE', playerId: 'u_malade', pace: 'async' });
    sick.apply({ type: 'START_GAME', playerId: 'u_malade' });
    // Elle passe avant l'autre dans le balayage, et rien n'y marche plus.
    const apply = vi.spyOn(room(), 'apply').mockImplementation(() => {
      throw new Error('table malade');
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    bench.rooms.sweep(Date.now() + LIMIT + MINUTE);
    expect(log).toHaveBeenCalled();
    expect(sick.state.phase).toBe('game-over');
    // L'exclusion n'a pas eu lieu : rien ne doit dire le contraire.
    expect(seat(alice).expelled).toBeUndefined();
    apply.mockRestore();
    log.mockRestore();
  });

  describe('le redémarrage du serveur', () => {
    it('ne remet pas le compteur à zéro', async () => {
      await open();
      await gone(alice, bob, carl);
      room().state.awaiting!.since -= 20 * HOUR;
      bench.restart();
      bench.rooms.sweep(Date.now() + 3 * HOUR);
      expect(seat(alice).eliminated).toBe(false);
      bench.rooms.sweep(Date.now() + 4 * HOUR + MINUTE);
      expect(seat(alice).expelled).toBe(true);
    });

    it('après une longue panne, laisse une heure pour jouer', async () => {
      await open();
      await gone(alice, bob, carl);
      room().state.awaiting!.since -= 30 * HOUR;
      bench.restart();
      bench.rooms.sweep();
      bench.rooms.sweep(Date.now() + HOUR - MINUTE);
      expect(seat(alice).eliminated).toBe(false);
      bench.rooms.sweep(Date.now() + HOUR + MINUTE);
      expect(seat(alice).expelled).toBe(true);
    });

    it('n’exclut personne le jour où la règle arrive : l’attente commence au démarrage', async () => {
      await open();
      await gone(alice, bob, carl);
      // Une partie enregistrée par la version d'avant, et qui attend depuis cinq jours.
      delete room().state.awaiting;
      room().updatedAt -= 5 * 24 * HOUR;
      bench.restart();
      expect(room().state.awaiting).toMatchObject({ since: expect.closeTo(Date.now(), -3) as number });
      bench.rooms.sweep(Date.now() + LIMIT - MINUTE);
      expect(seat(alice).eliminated).toBe(false);

      // Et cette date-là est enregistrée : un second démarrage ne la repousse pas.
      room().state.awaiting!.since -= 23 * HOUR;
      bench.restart();
      bench.rooms.sweep(Date.now() + 2 * HOUR);
      expect(seat(alice).expelled).toBe(true);
    });
  });

  describe('s’il est justement là quand le délai s’achève', () => {
    it('a dix minutes pour jouer, une seule fois, et le voit', async () => {
      await open();
      await gone(bob, carl);
      const due = start + LIMIT + MINUTE;
      bench.rooms.sweep(due);
      expect(seat(alice).eliminated).toBe(false);
      await alice.nextView((v) => v.expelsAt === due + 10 * MINUTE);

      bench.rooms.sweep(due + 9 * MINUTE);
      expect(seat(alice).eliminated).toBe(false);
      // Un onglet oublié n'immobilise pas la table des autres.
      bench.rooms.sweep(due + 11 * MINUTE);
      expect(seat(alice).expelled).toBe(true);
    });

    it('exclu devant son écran, il apprend pourquoi et ne reçoit plus rien', async () => {
      await open();
      const closed: { code?: string }[] = [];
      alice.socket.on('room:closed', (payload: { code?: string }) => closed.push(payload));
      const due = start + LIMIT + MINUTE;
      bench.rooms.sweep(due);
      bench.rooms.sweep(due + 11 * MINUTE);
      await bob.nextView((v) => v.players.find((p) => p.id === alice.id)!.eliminated);
      expect(await until(() => closed.length > 0)).toBe(true);
      expect(closed).toMatchObject([{ code: 'EXPELLED' }]);
      expect(alice.view().players.find((p) => p.id === alice.id)!.eliminated).toBe(false);
      // Son onglet ne désigne plus cette table.
      expect(refusal(await alice.emit('game:nextRound'))).toBe('NOT_IN_ROOM');
    });

    it('le délai s’affiche pour tous dès qu’on attend quelqu’un', async () => {
      await open();
      const view = await bob.nextView((v) => v.expelsAt === room().state.awaiting!.since + LIMIT);
      // Un décompte de quelques secondes, lui, n'a rien à faire en asynchrone.
      expect(view.turnDeadline).toBeNull();
    });
  });

  describe('l’exclu qui revient', () => {
    it('apprend qu’il a été exclu, la partie des autres en cours', async () => {
      await open();
      await gone(alice);
      bench.rooms.sweep(start + LIMIT + MINUTE);
      const back = await bench.player('alice');
      expect(refusal(await back.emit('room:join', { code }))).toBe('EXPELLED');
      expect(bench.rooms.gamesOf(alice.id)).toEqual([]);
    });

    it('… et des jours plus tard, la partie finie sans lui', async () => {
      await open(['bob']);
      await gone(alice, bob);
      const over = start + LIMIT + MINUTE;
      // La fin est datée d'aujourd'hui, le balayage de demain : trois jours en tout, moins un peu.
      for (const later of [0, MINUTE, 47 * HOUR]) bench.rooms.sweep(over + later);
      bench.restart();
      const back = await bench.player('alice');
      expect(refusal(await back.emit('room:join', { code }))).toBe('EXPELLED');
      // Bob aussi revient plus tard : il voit qu'il a gagné, et comment.
      const other = await bench.player('bob');
      ok(await other.emit('room:join', { code }));
      const view = await other.nextView((v) => v.phase === 'game-over');
      expect(view.players.find((p) => p.id === alice.id)!.expelled).toBe(true);

      other.leave();
      await until(() => room().connectedCount() === 0);
      bench.rooms.sweep(Date.now() + 4 * 24 * HOUR);
      expect(bench.rooms.get(code)).toBeUndefined();
    });
  });

  it('la partie finie, gardée pour être montrée, ne passe pas devant le salon où l’on attend', async () => {
    await open(['bob']);
    await gone(alice, bob);
    bench.rooms.sweep(start + LIMIT + MINUTE);
    for (const name of ['alice', 'bob']) {
      const { code: lobby } = ok(await (await bench.player(name)).emit<{ code: string }>('room:create'));
      const elsewhere = await bench.player(name);
      expect(ok(await elsewhere.emit<{ code: string }>('room:quickMatch')).code).toBe(lobby);
    }
  });

  /*
   * La partie quitte « mes parties en cours » : sans un mot, l'exclu qui rouvre
   * l'application croirait à un bug, et le vainqueur aussi.
   */
  describe('l’accueil dit ce qu’est devenue la partie', () => {
    it('à l’exclu, pendant qu’elle continue sans lui', async () => {
      await open();
      await gone(alice);
      expect(bench.rooms.expulsionsOf(alice.id)).toEqual([]);
      bench.rooms.sweep(start + LIMIT + MINUTE);
      expect(bench.rooms.expulsionsOf(alice.id)).toEqual([{ code, pseudo: null }]);
      // Bob joue encore : il le lit à table.
      expect(bench.rooms.expulsionsOf(bob.id)).toEqual([]);
    });

    it('au vainqueur, si c’est l’exclusion qui l’a finie', async () => {
      await open(['bob']);
      await gone(alice, bob);
      bench.rooms.sweep(start + LIMIT + MINUTE);
      expect(bench.rooms.expulsionsOf(alice.id)).toEqual([{ code, pseudo: null }]);
      expect(bench.rooms.expulsionsOf(bob.id)).toEqual([{ code, pseudo: 'alice' }]);
    });

    it('pas à ceux qui ont fini la partie sans l’exclu', async () => {
      await open();
      await gone(alice);
      bench.rooms.sweep(start + LIMIT + MINUTE);
      bringToScoring(room());
      Object.assign(seat(bob), { totalScore: 130, eliminated: true });
      ok(await bob.emit('game:nextRound'));
      expect(room().state.phase).toBe('game-over');
      expect(bench.rooms.expulsionsOf(bob.id)).toEqual([]);
      expect(bench.rooms.expulsionsOf(carl.id)).toEqual([]);
    });
  });

  describe('au décompte, quand personne ne relance', () => {
    it('la table relance d’elle-même, puis n’attend pas le donneur plus longtemps qu’un autre', async () => {
      await open(['bob']);
      bringToScoring(room(), alice.id);
      const scoring = Date.now();
      await gone(alice, bob);

      bench.rooms.sweep(scoring + LIMIT - MINUTE);
      expect(room().state.phase).toBe('round-scoring');
      bench.rooms.sweep(scoring + LIMIT + MINUTE);
      expect(room().state).toMatchObject({ phase: 'dealing', roundIndex: 1 });
      expect(room().state.players.some((p) => p.eliminated)).toBe(false);

      bench.rooms.sweep(Date.now() + LIMIT + MINUTE);
      expect(seat(alice).expelled).toBe(true);
      expect(room().state.phase).toBe('game-over');
    });

    it('un absent ne retient pas un joueur en pause', async () => {
      await open(['bob']);
      bringToScoring(room(), bob.id);
      room().apply({ type: 'SET_AWAY', playerId: bob.id, away: true });
      await gone(alice, bob);
      bench.rooms.sweep(Date.now() + LIMIT + MINUTE);
      expect(room().state.roundIndex).toBe(1);
      // Le robot de Bob donne, et la main arrive à Alice.
      expect(await until(() => pending(room().state)?.id === alice.id)).toBe(true);
    });
  });
});
