import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OpenTable } from '@zapzap/shared';
import { config } from '../src/config';
import { OPEN_TABLES_SHOWN } from '../src/rooms/RoomManager';
import { FAST, ok, startBench, until, type Bench, type BenchPlayer } from './helpers/bench';

/**
 * Les tables proposées aux inconnus, et celles qu'on ne garde pas.
 *
 * Une table ouverte est une promesse : quelqu'un y est, et la partie peut
 * commencer. Un salon sans personne n'est qu'un code de moins pour les autres.
 */
let bench: Bench;
beforeEach(async () => void (bench = await startBench({ ...FAST, disconnectGraceMs: 60_000 })));
afterEach(() => bench.stop());

const openTo = async (player: BenchPlayer) => ok(await player.emit<{ tables: OpenTable[] }>('room:openTables')).tables;

async function publicTable(player: BenchPlayer): Promise<string> {
  const { code } = ok(await player.emit<{ code: string }>('room:create'));
  ok(await player.emit('room:setVisibility', { visibility: 'public' }));
  return code;
}

describe('une table n’est proposée que si quelqu’un y est', () => {
  it('ni quand son hôte vient de se couper, ni avant qu’il ne revienne', async () => {
    const alice = await bench.player('alice');
    const visitor = await bench.player('visiteur');
    const code = await publicTable(alice);
    expect(await openTo(visitor)).toHaveLength(1);

    alice.leave();
    expect(await until(() => !bench.room(code).state.players[0]!.connected)).toBe(true);
    // Sa place l'attend encore ; un inconnu, lui, n'a rien à y faire.
    expect(await openTo(visitor)).toEqual([]);

    const back = await bench.player('alice');
    ok(await back.emit('room:join', { code }));
    expect((await openTo(visitor)).map((t) => t.code)).toEqual([code]);
  });

  it('ni au redémarrage : « partie rapide » n’assoit personne face à un fantôme', async () => {
    const alice = await bench.player('alice');
    const code = await publicTable(alice);
    alice.leave();
    bench.restart();

    const visitor = await bench.player('visiteur');
    expect(await openTo(visitor)).toEqual([]);
    const { created } = ok(await visitor.emit<{ created: boolean }>('room:quickMatch'));
    expect(created).toBe(true);
    // Le salon n'est pas perdu pour autant : son hôte le retrouve.
    expect(bench.room(code).state.players.map((p) => p.id)).toEqual([alice.id]);
  });
});

describe('la liste des tables ouvertes', () => {
  /** Assoit des joueurs sans leur ouvrir de connexion : seule la liste est en cause. */
  function table(name: string, guests: number): string {
    const profile = (id: string) => ({ id: `u_${id}`, pseudo: id, avatar: '⚡' });
    const room = bench.rooms.create(profile(name));
    room.apply({ type: 'SET_VISIBILITY', playerId: `u_${name}`, visibility: 'public' });
    for (let i = 0; i < guests; i++) room.apply({ type: 'ADD_PLAYER', player: profile(`${name}_${i}`) });
    return room.code;
  }

  it('se borne à ce qu’un écran montre, les plus remplies d’abord', async () => {
    const lonely = Array.from({ length: 30 }, (_, i) => table(`seul${i}`, 0));
    const trio = table('trio', 2);
    const duo = table('duo', 1);

    const tables = await openTo(await bench.player('visiteur'));
    expect(tables).toHaveLength(OPEN_TABLES_SHOWN);
    expect(tables.map((t) => t.code)).toEqual([trio, duo, ...lonely.slice(0, OPEN_TABLES_SHOWN - 2)]);
  });

  it('« partie rapide » cherche au-delà de ce qui est montré', async () => {
    const visitor = await bench.player('visiteur');
    // Déjà assis à toutes les tables de la liste, il reste celle d'après.
    for (let i = 0; i < OPEN_TABLES_SHOWN; i++) {
      const room = bench.room(table(`t${i}`, 1));
      room.apply({ type: 'ADD_PLAYER', player: { id: visitor.id, pseudo: 'visiteur', avatar: '⚡' } });
    }
    const last = table('libre', 0);
    const { room, created } = bench.rooms.quickMatch({ id: visitor.id, pseudo: 'visiteur', avatar: '⚡' });
    expect({ code: room.code, created }).toEqual({ code: last, created: false });
  });
});

describe('un salon sans personne', () => {
  const stored = () => (bench.db.prepare('SELECT count(*) AS n FROM live_rooms').get() as { n: number }).n;
  /** Salons gardés, comptés par la base : une table fermée n'y laisse rien non plus. */
  const kept = (codes: string[]) => codes.filter((code) => bench.rooms.get(code)).length;

  it('se ferme au départ du dernier : créer et quitter cent fois n’occupe aucun code', async () => {
    const host = await bench.player('hote');
    await publicTable(host);
    const players = await Promise.all(Array.from({ length: 10 }, (_, i) => bench.player(`p${i}`)));

    const opened: string[] = [];
    for (let round = 0; round < 10; round++) {
      await Promise.all(
        players.map(async (player, i) => {
          const { code } = ok(await player.emit<{ code: string }>('room:create'));
          opened.push(code);
          // Quitter et abandonner reviennent au même tant que rien n'est lancé.
          ok(await player.emit(i % 2 ? 'room:forfeit' : 'room:leave', { code }));
        }),
      );
    }
    expect(opened).toHaveLength(100);
    expect(kept(opened)).toBe(0);
    bench.rooms.stop();
    expect(stored()).toBe(1);
  });

  it('se ferme même s’il y reste des robots', async () => {
    const alice = await bench.player('alice');
    const code = await publicTable(alice);
    ok(await alice.emit('room:addBot'));
    ok(await alice.emit('room:leave', { code }));
    expect(bench.rooms.get(code)).toBeUndefined();
  });

  it('se ferme aussi quand son joueur l’avait ouvert dans deux onglets', async () => {
    const [phone, laptop] = [await bench.player('alice'), await bench.player('alice')];
    const code = await publicTable(phone);
    ok(await laptop.emit('room:join', { code }));
    ok(await phone.emit('room:leave', { code }));
    expect(bench.rooms.get(code)).toBeUndefined();

    // Par « abandonner », l'autre onglet reste branché : le balayage s'en charge.
    const other = await publicTable(phone);
    ok(await laptop.emit('room:join', { code: other }));
    ok(await phone.emit('room:forfeit', { code: other }));
    bench.rooms.sweep();
    expect(bench.rooms.get(other)).toBeUndefined();
  });

  it('reste ouvert pour qui s’est seulement coupé : l’hôte parti envoyer son invitation', async () => {
    const alice = await bench.player('alice');
    const bob = await bench.player('bob');
    const { code } = ok(await alice.emit<{ code: string }>('room:create'));
    ok(await bob.emit('room:join', { code }));

    alice.leave();
    expect(await until(() => !bench.room(code).state.players[0]!.connected)).toBe(true);
    // L'ami arrivé entre-temps s'en va : le siège d'Alice compte toujours.
    ok(await bob.emit('room:leave', { code }));
    bench.rooms.sweep();
    expect(bench.room(code).state.players.map((p) => p.id)).toEqual([alice.id]);

    const back = await bench.player('alice');
    ok(await back.emit('room:join', { code }));
    expect(back.view().hostId).toBe(alice.id);
  });

  it('ne revient pas d’une sauvegarde faite avant cette règle', async () => {
    const alice = await bench.player('alice');
    const code = await publicTable(alice);
    ok(await alice.emit('room:addBot'));
    const { state } = bench.room(code);
    const alone = { ...state, players: state.players.filter((p) => p.id !== alice.id) };
    bench.rooms.stop();
    bench.db.prepare('UPDATE live_rooms SET state = ?').run(JSON.stringify(alone));
    bench.restart();
    expect(bench.rooms.get(code)).toBeUndefined();
    expect(stored()).toBe(0);
  });
});

describe('le nombre de tables a un plafond', () => {
  const { maxRooms } = config;
  const setMax = (value: number) => Object.assign(config, { maxRooms: value });
  afterEach(() => setMax(maxRooms));

  it('au-delà, on le dit ; on peut encore rejoindre, et une place rendue resert', async () => {
    setMax(1);
    const alice = await bench.player('alice');
    const bob = await bench.player('bob');
    const code = await publicTable(alice);

    expect(await bob.emit('room:create')).toMatchObject({ ok: false, error: { code: 'SERVER_FULL' } });
    expect(ok(await bob.emit<{ code: string }>('room:quickMatch')).code).toBe(code);
    ok(await bob.emit('room:leave', { code }));

    ok(await alice.emit('room:setVisibility', { visibility: 'private' }));
    expect(await bob.emit('room:quickMatch')).toMatchObject({ ok: false, error: { code: 'SERVER_FULL' } });
    ok(await alice.emit('room:leave', { code }));
    ok(await bob.emit('room:create'));
  });
});
