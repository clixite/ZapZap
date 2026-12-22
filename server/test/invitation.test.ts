import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type RoomsPort } from '../src/app';
import { openDatabase } from '../src/db/db';

/** Trois tables connues ; tout autre code ne mène nulle part. */
const TABLES: Record<string, { phase: string; seats: number }> = {
  KRTL: { phase: 'lobby', seats: 2 },
  PLEX: { phase: 'lobby', seats: 6 },
  JEYS: { phase: 'playing', seats: 3 },
  FXRT: { phase: 'game-over', seats: 3 },
};

const rooms = {
  gamesOf: () => [],
  get: (code: string) => {
    const table = TABLES[code];
    if (!table) return undefined;
    const players = Array.from({ length: table.seats }, (_, i) => ({ pseudo: `Camille${i}` }));
    return { state: { phase: table.phase, players, maxPlayers: 6 } };
  },
} as unknown as RoomsPort;

let http: Server;
let base: string;

beforeEach(async () => {
  http = createServer(createApp(openDatabase(':memory:'), () => rooms));
  await new Promise<void>((ready) => http.listen(0, ready));
  base = `http://localhost:${(http.address() as AddressInfo).port}`;
});
afterEach(() => new Promise((done) => http.close(done)));

describe('l’état d’une invitation, avant toute inscription', () => {
  const statusOf = async (code: string) => (await fetch(`${base}/api/invite/${code}`)).json();

  it('dit si la table attend du monde, est pleine, a commencé ou n’existe pas', async () => {
    expect(await statusOf('KRTL')).toEqual({ status: 'open' });
    expect(await statusOf('PLEX')).toEqual({ status: 'full' });
    expect(await statusOf('JEYS')).toEqual({ status: 'started' });
    expect(await statusOf('ZZZZ')).toEqual({ status: 'unknown' });
  });

  it('tient une partie finie pour disparue : la revanche ouvre un autre code', async () => {
    expect(await statusOf('FXRT')).toEqual({ status: 'unknown' });
  });

  it('accepte un code recopié en minuscules, et ne casse pas sur n’importe quoi', async () => {
    expect(await statusOf('krtl')).toEqual({ status: 'open' });
    expect(await statusOf('%3Cscript%3E')).toEqual({ status: 'unknown' });
  });

  it('ne donne aucun nom et ne se laisse pas interroger en rafale', async () => {
    const answers = await Promise.all(Array.from({ length: 60 }, () => fetch(`${base}/api/invite/KRTL`)));
    const bodies = await Promise.all(answers.map((r) => r.text()));
    expect(bodies.join()).not.toContain('Camille');
    expect(answers.some((r) => r.status === 429)).toBe(true);
  });
});
