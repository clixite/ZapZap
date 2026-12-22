import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REPORT_BURST } from '../src/rateLimit';
import { REPORT_RETENTION_MS, sweepStale } from '../src/db/housekeeping';
import { jpeg } from './helpers/jpeg';
import { expectOk, join, refusal, seat, startServer, type TestPlayer, type TestServer } from './support/server';

/** Signaler quelqu'un : l'éditeur l'apprend, la table et l'intéressé non. */

interface Row {
  reporter_id: string | null;
  reported_id: string;
  pseudo: string;
  photo: string;
  code: string;
  reason: string;
  created_at: number;
  handled_at: number | null;
}

let server: TestServer;
let journal: string[];

beforeEach(async () => {
  journal = [];
  vi.spyOn(console, 'warn').mockImplementation((line: string) => void journal.push(line));
  server = await startServer();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.stop();
});

const rows = () => server.db.prepare('SELECT * FROM reports ORDER BY rowid').all() as Row[];
const report = (from: TestPlayer, code: string, playerId: unknown, reason: unknown = 'name') =>
  from.emit('player:report', { code, playerId, reason });

describe('signaler un joueur', () => {
  it('laisse de quoi juger, et rien qui désigne la table à son insu', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    const [alice, bob, carl] = players;
    const packets = () => [bob.received.length, carl.received.length];
    const before = packets();
    expectOk(await report(alice, room.code, bob.id));
    // Une demande de plus : tout ce qui était parti avant elle est arrivé.
    for (const other of [bob, carl]) expectOk(await other.emit('room:openTables'));
    expect(packets()).toEqual(before.map((count) => count + 1));

    expect(rows()).toMatchObject([
      { reporter_id: 'u_alice', reported_id: 'u_bob', pseudo: 'bob', photo: '', code: room.code, reason: 'name', handled_at: null },
    ]);
  });

  it('retient l’empreinte de la photo là où elle se voit, et seulement là', async () => {
    const { players, room } = await seat(server, 'alice');
    const [alice] = players;
    await join(server, 'bob');
    server.users.updatePhoto('u_bob', jpeg(3));
    const hash = /([\w-]+)\.jpg/.exec(server.users.get('u_bob')!.photo!)![1]!;
    room.apply({ type: 'ADD_PLAYER', player: server.users.get('u_bob')! });
    expectOk(await report(alice, room.code, 'u_bob', 'photo'));
    expect(rows()[0]!.photo).toBe(hash);

    expectOk(await alice.emit('room:setVisibility', { visibility: 'public' }));
    expect(refusal(await report(alice, room.code, 'u_bob', 'photo'))).toBe('INVALID_PAYLOAD');
    expectOk(await report(alice, room.code, 'u_bob', 'behaviour'));
    expect(rows()[1]!.photo).toBe('');
  });

  it('ignore un doublon, sans le dire', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    const [alice, , carl] = players;
    for (let i = 0; i < 3; i++) expectOk(await report(alice, room.code, 'u_bob'));
    expect(rows()).toHaveLength(1);
    expectOk(await report(alice, room.code, 'u_bob', 'behaviour'));
    expectOk(await report(carl, room.code, 'u_bob'));
    // Un autre nom est un autre fait.
    room.apply({ type: 'UPDATE_PROFILE', playerId: 'u_bob', pseudo: 'pire', avatar: '⚡' });
    expectOk(await report(alice, room.code, 'u_bob'));
    expect(rows().map((row) => `${row.reporter_id} ${row.pseudo} ${row.reason}`)).toEqual([
      'u_alice bob name',
      'u_alice bob behaviour',
      'u_carl bob name',
      'u_alice pire name',
    ]);
  });

  it('a son propre débit, qui n’empêche pas de jouer', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    const [alice] = players;
    for (let i = 0; i < REPORT_BURST; i++) expectOk(await report(alice, room.code, 'u_bob'));
    expect(refusal(await report(alice, room.code, 'u_bob'))).toBe('RATE_LIMITED');
    expectOk(await alice.emit('game:start'));
  });

  it('seulement quelqu’un de la table, pour un motif connu', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    const [alice] = players;
    const stranger = await join(server, 'zoe');
    expectOk(await alice.emit('room:addBot'));
    expect(refusal(await report(alice, room.code, stranger.id))).toBe('PLAYER_NOT_FOUND');
    expect(refusal(await report(stranger, room.code, 'u_bob'))).toBe('NOT_IN_ROOM');
    expect(refusal(await report(alice, room.code, alice.id))).toBe('INVALID_PAYLOAD');
    expect(refusal(await report(alice, room.code, room.state.players[2]!.id))).toBe('INVALID_PAYLOAD');
    expect(refusal(await report(alice, room.code, 'u_bob', 'il triche'))).toBe('INVALID_PAYLOAD');
    expect(refusal(await alice.emit('player:report', null))).toBe('INVALID_PAYLOAD');
    expect(rows()).toEqual([]);
  });

  it('se voit au journal et dans les mesures, sans dire qui ni pourquoi', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    expect(server.users.moderation.openReports()).toBe(0);
    expectOk(await report(players[0], room.code, 'u_bob'));
    expectOk(await report(players[0], room.code, 'u_bob'));
    expect(server.users.moderation.openReports()).toBe(1);
    const lines = journal.filter((line) => line.includes('report.received'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: 'warn', open: 1 });
    expect(lines[0]).not.toMatch(/bob|alice|name/);
  });
});

describe('la trace d’un signalement', () => {
  const NOW = Date.UTC(2026, 11, 22);

  it('s’efface au bout de trois mois, traitée ou non', async () => {
    await seat(server, 'alice', 'bob');
    const { moderation } = server.users;
    const trace = { reporterId: 'u_alice', reportedId: 'u_bob', pseudo: 'bob', photo: '', reason: 'name' as const };
    moderation.report({ ...trace, code: 'VIEU' }, NOW - REPORT_RETENTION_MS - 1);
    moderation.report({ ...trace, code: 'NEUF' }, NOW - REPORT_RETENTION_MS);
    sweepStale(server.db, NOW);
    expect(rows().map((row) => row.code)).toEqual(['NEUF']);
    const plan = server.db.prepare('EXPLAIN QUERY PLAN SELECT rowid FROM reports WHERE created_at < 1 LIMIT 5').all();
    expect(JSON.stringify(plan)).toMatch(/SEARCH .* INDEX/);
  });

  it('part avec le compte signalé ; sans le compte qui signale, elle reste mais ne dit plus de qui elle vient', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    expectOk(await report(players[0], room.code, 'u_bob'));
    expectOk(await report(players[0], room.code, 'u_carl'));
    server.users.deleteAccount('u_alice');
    expect(rows().map((row) => [row.reporter_id, row.reported_id])).toEqual([[null, 'u_bob'], [null, 'u_carl']]);
    server.users.deleteAccount('u_bob');
    expect(rows().map((row) => row.reported_id)).toEqual(['u_carl']);
  });
});
