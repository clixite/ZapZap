import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAST, ok, startBench, until, wait, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * Le parcours d'invitation : créer, copier le code, quitter l'application pour
 * l'envoyer, revenir. Ce détour dure plus d'une minute, et il rendait un salon
 * dirigé par un robot que personne ne pouvait plus lancer.
 */
describe('au salon, l’hôte parti envoyer son invitation', () => {
  const GRACE = 60;
  const LOBBY_GRACE = 500;
  let bench: Bench;
  let alice: BenchPlayer;
  let code: string;

  const seats = () => bench.room(code).state.players.map((p) => p.id);
  const hostId = () => bench.room(code).state.hostId;
  const comeBack = async (pseudo: string) => {
    const player = await bench.player(pseudo);
    ok(await player.emit('room:join', { code }));
    return player;
  };

  beforeEach(async () => {
    bench = await startBench({ ...FAST, disconnectGraceMs: GRACE, lobbyGraceMs: LOBBY_GRACE });
    alice = await bench.player('alice');
    ({ code } = ok(await alice.emit<{ code: string }>('room:create')));
    ok(await alice.emit('room:addBot'));
  });
  afterEach(() => bench.stop());

  it('retrouve sa table et peut la lancer', async () => {
    alice.leave();
    await wait(LOBBY_GRACE + 150);
    expect(seats()).toContain(alice.id);

    const back = await comeBack('alice');
    expect(hostId()).toBe(alice.id);
    ok(await back.emit('game:start'));
  });

  it('un ami arrivé entre-temps n’attend pas après lui', async () => {
    alice.leave();
    await wait(GRACE + 60);
    const bob = await comeBack('bob');
    expect(hostId()).toBe(bob.id);
    // Sa place l'attend toujours : il a dix fois plus de temps qu'en jeu.
    expect(seats()).toContain(alice.id);
    ok(await bob.emit('game:start'));
  });

  it('un ami déjà là prend la barre au bout de la grâce ordinaire', async () => {
    const bob = await comeBack('bob');
    alice.leave();
    expect(await until(() => !bench.room(code).state.players[0].connected)).toBe(true);
    expect(hostId()).toBe(alice.id); // un tunnel ne coûte pas la table
    await bob.nextView((v) => v.hostId === bob.id);
    expect(bob.events.some((e) => e.type === 'host-changed' && e.hostId === bob.id)).toBe(true);
    expect(seats()).toContain(alice.id);
  });

  it('un invité qui ne revient pas finit par libérer son siège', async () => {
    const bob = await comeBack('bob');
    bob.leave();
    await wait(GRACE + 60);
    expect(seats()).toContain(bob.id);
    await alice.nextView((v) => !v.players.some((p) => p.id === bob.id));
  });

  it('un salon relu après un redémarrage libère aussi le siège de qui ne revient pas', async () => {
    await comeBack('bob');
    bench.restart();
    const back = await comeBack('alice');
    await back.nextView((v) => !v.players.some((p) => p.id === 'u_bob'));
  });

  it('une table publique que son hôte a quittée n’est plus proposée aux inconnus', async () => {
    ok(await alice.emit('room:setVisibility', { visibility: 'public' }));
    expect(bench.rooms.openTables()).toHaveLength(1);
    alice.leave();
    expect(await until(() => bench.rooms.openTables().length === 0)).toBe(true);
    expect(seats()).toContain(alice.id);

    await comeBack('alice');
    expect(bench.rooms.openTables()).toHaveLength(1);
  });
});
