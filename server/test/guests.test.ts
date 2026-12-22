import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { openDatabase, type Db } from '../src/db/db';
import { GuestPurge, PURGE_MAX_PER_RUN, PURGE_PAGE } from '../src/db/guestPurge';
import { UsersRepo } from '../src/db/users.repo';
import { GUESTS_PER_MINUTE } from '../src/rateLimit';

/**
 * Les comptes invités : combien on en laisse naître, et lesquels on oublie.
 *
 * Un compte coûte cinq secondes au joueur et une ligne à la base. Les deux
 * bornes se répondent : rien ne doit pouvoir naître plus vite que le ménage ne
 * retire, et le ménage ne doit jamais retirer quelqu'un qui a joué.
 */

const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 22);
let db: Db;
let users: UsersRepo;

beforeEach(() => {
  db = openDatabase(':memory:');
  users = new UsersRepo(db);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

function guest(id: string, daysAway: number): string {
  users.create(id, 'Passant', '⚡');
  db.prepare('UPDATE users SET seen_at = ? WHERE id = ?').run(NOW - daysAway * DAY, id);
  return id;
}
const remaining = () => (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;

describe('ménage des comptes jamais utilisés', () => {
  const purge = (seated: string[] = [], days = 180) => new GuestPurge(db, (id) => seated.includes(id), days);

  it('retire l’invité qui n’a jamais joué ni reparu, avec tout ce qui tenait à lui', () => {
    guest('u_passant', 181);
    db.prepare(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES ('e', 'u_passant', 'p', 'a', 0)`,
    ).run();
    expect(purge().page(0, NOW)).toEqual({ removed: 1, next: null });
    expect(users.get('u_passant')).toBeNull();
    for (const table of ['stats', 'push_subscriptions']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });

  it('garde tous les autres', () => {
    guest('u_recent', 179);
    guest('u_assis', 400);
    guest('u_joueur', 400);
    users.recordGameResult('u_joueur', false, 0, 0, 0);
    db.prepare('UPDATE users SET seen_at = ? WHERE id = ?').run(NOW - 400 * DAY, 'u_joueur');
    // Un historique sans statistiques : une base ancienne, ou une écriture interrompue.
    guest('u_historique', 400);
    db.prepare('DELETE FROM stats WHERE user_id = ?').run('u_historique');
    users.addHistoryEntry('u_historique', {
      code: 'ABCD', playedAt: 0, playersCount: 2, myScore: 12, myRank: 1, won: true, standings: [],
    });
    users.createWithEmail('u_email', 'Nico', '⚡', 'nico@exemple.be');
    db.prepare('UPDATE users SET seen_at = 0 WHERE id = ?').run('u_email');
    // Un e-mail suffit, quoi que dise l'autre colonne.
    guest('u_promu', 400);
    db.prepare("UPDATE users SET email = 'p@exemple.be' WHERE id = 'u_promu'").run();

    expect(purge(['u_assis']).page(0, NOW).removed).toBe(0);
    expect(remaining()).toBe(6);
  });

  it('ne fait rien quand la durée est nulle ou absurde', () => {
    guest('u_passant', 10_000);
    for (const days of [0, -1, Number.NaN]) {
      expect(purge([], days).page(0, NOW)).toEqual({ removed: 0, next: null });
    }
    expect(remaining()).toBe(1);
  });

  it('avance par pages, sans jamais tout parcourir d’un coup', () => {
    db.transaction(() => {
      for (let i = 0; i < PURGE_PAGE * 2 + 10; i++) guest(`u_${i}`, i % 2 ? 400 : 1);
    })();
    const job = purge();
    let after = 0;
    const pages: number[] = [];
    for (;;) {
      const { removed, next } = job.page(after, NOW);
      pages.push(removed);
      if (next === null) break;
      after = next;
    }
    expect(pages).toEqual([PURGE_PAGE / 2, PURGE_PAGE / 2, 5]);
    expect(remaining()).toBe(PURGE_PAGE + 5);
  });

  it('passe après le démarrage puis chaque jour, et s’arrête avec le serveur', async () => {
    vi.useFakeTimers({ now: NOW });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const job = purge();
    guest('u_1', 400);
    job.start();
    expect(remaining()).toBe(1);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(remaining()).toBe(0);

    guest('u_2', 400);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(remaining()).toBe(0);

    guest('u_3', 400);
    job.stop();
    await vi.advanceTimersByTimeAsync(3 * DAY);
    expect(remaining()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('se relève d’une base occupée', async () => {
    vi.useFakeTimers({ now: NOW });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const journal = vi.spyOn(console, 'error').mockImplementation(() => {});
    const job = purge();
    guest('u_1', 400);
    vi.spyOn(job, 'page').mockImplementationOnce(() => {
      throw new Error('database is locked');
    });
    job.start();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(journal).toHaveBeenCalledTimes(1);
    expect(remaining()).toBe(1);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(remaining()).toBe(0);
    job.stop();
  });

  it('retire par jour davantage qu’il ne peut en naître', () => {
    expect(PURGE_MAX_PER_RUN).toBeGreaterThan(GUESTS_PER_MINUTE * 60 * 24);
  });
});

describe('POST /api/guest', () => {
  let http: HttpServer;
  let url: string;

  beforeEach(async () => {
    http = createServer(createApp(db));
    await new Promise<void>((resolve) => http.listen(0, resolve));
    url = `http://localhost:${(http.address() as AddressInfo).port}/api/guest`;
  });
  afterEach(() => new Promise<void>((resolve) => http.close(() => resolve())));

  const create = async (from: string, pseudo = 'Nico') =>
    (
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': from },
        body: JSON.stringify({ pseudo, avatar: '⚡' }),
      })
    ).status;

  it('laisse passer une tablée derrière une même adresse, puis arrête', async () => {
    for (let i = 0; i < 30; i++) expect(await create('192.0.2.1')).toBe(200);
    expect(await create('192.0.2.1')).toBe(429);
    expect(await create('192.0.2.2')).toBe(200);
  });

  it('ne se laisse pas contourner en changeant d’adresse dans son propre réseau', async () => {
    for (let i = 0; i < 30; i++) expect(await create(`2001:db8:1:2::${i + 1}`)).toBe(200);
    expect(await create('2001:db8:1:2::99')).toBe(429);
  });

  it('ne compte pas un pseudo refusé', async () => {
    for (let i = 0; i < 40; i++) expect(await create('192.0.2.1', '')).toBe(400);
    expect(await create('192.0.2.1')).toBe(200);
  });
});
