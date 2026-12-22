import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '../src/db/db';
import { ASIDE_RETENTION_MS, PAGE, startHousekeeping, sweepStale } from '../src/db/housekeeping';

/** Ce que la base ne doit pas garder pour toujours : des adresses, et des parties perdues. */
const NOW = Date.UTC(2026, 11, 22);
const HOUR = 60 * 60_000;
let db: Db;
beforeEach(() => void (db = openDatabase(':memory:')));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (db.open) db.close();
});

function link(id: string, expiresAt: number, usedAt: number | null = null): void {
  db.prepare('INSERT INTO magic_links (token_hash, email, expires_at, used_at) VALUES (?, ?, ?, ?)').run(
    id,
    `${id}@exemple.test`,
    expiresAt,
    usedAt,
  );
}
function aside(code: string, at: number): void {
  db.prepare(`INSERT INTO live_rooms_aside VALUES (?, '{}', 0, 'illisible', ?)`).run(code, at);
}
const links = () => db.prepare('SELECT token_hash FROM magic_links ORDER BY token_hash').pluck().all();
const asides = () => db.prepare('SELECT code FROM live_rooms_aside ORDER BY code').pluck().all();

describe('le ménage de la base', () => {
  it('retire les liens de connexion échus, servis ou non, et garde ceux qui marchent encore', () => {
    link('echu', NOW - 1);
    link('servi', NOW - 1, NOW - HOUR);
    link('valable', NOW + 1);
    sweepStale(db, NOW);
    expect(links()).toEqual(['valable']);
  });

  it('laisse un mois pour examiner une partie mise de côté', () => {
    aside('VIEU', NOW - ASIDE_RETENTION_MS - 1);
    aside('NEUF', NOW - ASIDE_RETENTION_MS);
    sweepStale(db, NOW);
    expect(asides()).toEqual(['NEUF']);
  });

  it('avance par petites pages, et trouve chacune par un index', () => {
    for (let i = 0; i < PAGE + 1; i++) link(`l${i}`, NOW - 1);
    expect(sweepStale(db, NOW)).toBe(true);
    expect(links()).toHaveLength(1);
    expect(sweepStale(db, NOW)).toBe(false);
    expect(links()).toEqual([]);

    for (const [table, column] of [['magic_links', 'expires_at'], ['live_rooms_aside', 'aside_at'], ['account_codes', 'expires_at'], ['signed_out_tickets', 'expires_at']]) {
      const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT rowid FROM ${table} WHERE ${column} < 1 LIMIT 5`).all();
      expect(JSON.stringify(plan)).toMatch(/SEARCH .* INDEX/);
    }
  });

  it('tourne tout seul, page après page, jusqu’à ce qu’on l’arrête', () => {
    vi.useFakeTimers({ now: NOW });
    const stop = startHousekeeping(db);
    for (let i = 0; i < 2 * PAGE + 1; i++) link(`l${i}`, NOW - 1);
    vi.advanceTimersByTime(2 * 60_000);
    expect(links()).toEqual([]);

    link('plus-tard', NOW + HOUR / 2);
    vi.advanceTimersByTime(HOUR);
    expect(links()).toEqual([]);

    stop();
    link('jamais', NOW);
    vi.advanceTimersByTime(3 * HOUR);
    expect(links()).toEqual(['jamais']);
  });

  it('une base qui refuse n’arrête pas le ménage pour toujours', () => {
    vi.useFakeTimers({ now: NOW });
    const complaint = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refuse = vi.spyOn(db, 'prepare').mockImplementation(() => {
      throw new Error('database is locked');
    });
    const stop = startHousekeeping(db);
    vi.advanceTimersByTime(2 * 60_000);
    expect(complaint).toHaveBeenCalledTimes(1);
    refuse.mockRestore();
    link('echu', NOW - 1);
    vi.advanceTimersByTime(HOUR);
    expect(links()).toEqual([]);
    stop();
  });
});
