import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGame, type GameState } from '@zapzap/shared';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { recordGameOver } from '../src/rooms/recordGameOver';

/**
 * L'historique dit vrai : une partie reste elle-même, quoi que devienne son code.
 *
 * Il n'y a que 130 321 codes, et chaque partie finie rend le sien. Rangé par
 * code, l'historique mélangeait deux tablées qui ne s'étaient jamais vues — un
 * groupe à cinquante parties y aurait trouvé une vingtaine d'inconnus dès les
 * dix mille parties jouées.
 */

let folder: string;
let path: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'zapzap-historique-'));
  path = join(folder, 'zapzap.db');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Une partie finie entre ces joueurs, du premier au dernier. */
function finished(code: string, ids: string[], seed = `${code}:${Math.random()}`): GameState {
  const players = ids.map((id, i) => ({
    id,
    pseudo: id,
    avatar: '⚡',
    photo: null,
    seat: i,
    connected: true,
    totalScore: 40 + i * 30,
    eliminated: false,
    away: false,
    finishRank: i + 1,
  }));
  return { ...createGame(code, seed, 1, players[0]!), phase: 'game-over', players };
}

function record(db: Db, state: GameState): void {
  recordGameOver(new UsersRepo(db), { state, zapStats: {}, bestRounds: {} });
}

/** L'historique tel que le créait et l'écrivait la version précédente. */
const PREVIOUS_TABLE = `
  CREATE TABLE game_history (
    code         TEXT NOT NULL,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    played_at    INTEGER NOT NULL,
    players_count INTEGER NOT NULL,
    my_score     INTEGER NOT NULL,
    my_rank      INTEGER NOT NULL,
    won          INTEGER NOT NULL,
    standings    TEXT NOT NULL,
    PRIMARY KEY (code, user_id)
  );
  CREATE INDEX idx_game_history_user ON game_history(user_id, played_at DESC);`;
const PREVIOUS_INSERT = `INSERT OR REPLACE INTO game_history
   (code, user_id, played_at, players_count, my_score, my_rank, won, standings)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
const PREVIOUS_BOARD = `SELECT other.user_id FROM game_history mine
  JOIN game_history other ON other.code = mine.code WHERE mine.user_id = ? GROUP BY other.user_id`;

function previousGame(db: Db, code: string, playedAt: number, ids: string[]): void {
  const standings = JSON.stringify(ids.map((id, i) => ({ pseudo: id, avatar: '⚡', score: i })));
  ids.forEach((id, i) => db.prepare(PREVIOUS_INSERT).run(code, id, playedAt, ids.length, i, i + 1, i === 0 ? 1 : 0, standings));
}

/** Une base telle que la version précédente la laisse derrière elle. */
function previousDatabase(fill: (db: Db) => void): void {
  openDatabase(path).close();
  const db = new Database(path);
  db.exec(`DROP TABLE game_history; ${PREVIOUS_TABLE}`);
  fill(db);
  db.close();
}

function accounts(db: Db, ...ids: string[]): void {
  const users = new UsersRepo(db);
  for (const id of ids) users.create(id, id, '⚡');
}

const rivals = (db: Db, id: string) =>
  new UsersRepo(db)
    .getLeaderboard(id)
    .map((row) => row.userId)
    .sort();
const columns = 'code, user_id, played_at, players_count, my_score, my_rank, won, standings';
const rowsOf = (db: Db) => db.prepare(`SELECT ${columns} FROM game_history ORDER BY user_id, played_at`).all();

describe('un code de table resservi', () => {
  let db: Db;
  beforeEach(() => {
    db = openDatabase(path);
    accounts(db, 'u_a', 'u_b', 'u_c', 'u_d');
  });
  afterEach(() => db.close());

  it('garde les deux parties d’un joueur qui retombe sur le même', () => {
    record(db, finished('ABCD', ['u_a', 'u_b']));
    record(db, finished('ABCD', ['u_c', 'u_a']));
    expect(new UsersRepo(db).getHistory('u_a').map((g) => g.myRank).sort()).toEqual([1, 2]);
  });

  it('n’amène pas d’inconnus au classement', () => {
    record(db, finished('ABCD', ['u_a', 'u_b']));
    record(db, finished('ABCD', ['u_c', 'u_d']));
    expect(rivals(db, 'u_a')).toEqual(['u_a', 'u_b']);
    expect(rivals(db, 'u_c')).toEqual(['u_c', 'u_d']);
  });

  it('mais la même partie, enregistrée deux fois, ne compte qu’une ligne', () => {
    const state = finished('ABCD', ['u_a', 'u_b']);
    record(db, state);
    record(db, state);
    expect(new UsersRepo(db).getHistory('u_a')).toHaveLength(1);
  });
});

describe('la base d’avant', () => {
  it('passe au nouvel historique sans perdre une ligne, et sépare les tablées', () => {
    let before: unknown[] = [];
    previousDatabase((db) => {
      accounts(db, 'u_a', 'u_b', 'u_c', 'u_d');
      previousGame(db, 'ABCD', 1_000, ['u_a', 'u_b']);
      previousGame(db, 'ABCD', 2_000, ['u_c', 'u_d']);
      previousGame(db, 'WXYZ', 3_000, ['u_a', 'u_c']);
      before = rowsOf(db);
      expect(db.prepare(PREVIOUS_BOARD).all('u_b')).toHaveLength(4); // le défaut, tel qu'il était
    });

    const db = openDatabase(path);
    expect(rowsOf(db)).toEqual(before);
    expect(rivals(db, 'u_b')).toEqual(['u_a', 'u_b']);
    expect(rivals(db, 'u_a')).toEqual(['u_a', 'u_b', 'u_c']);
    db.close();
  });

  it('ne refait rien au démarrage suivant', () => {
    previousDatabase((db) => {
      accounts(db, 'u_a');
      previousGame(db, 'ABCD', 1_000, ['u_a']);
    });
    const dump = () => {
      const db = openDatabase(path);
      const all = db.prepare('SELECT rowid, * FROM game_history').all();
      db.close();
      return all;
    };
    const once = dump();
    expect(once).toHaveLength(1);
    expect(dump()).toEqual(once);
  });

  it('garde aussi la ligne d’un compte disparu, plutôt que de refuser de démarrer', () => {
    previousDatabase((db) => {
      db.pragma('foreign_keys = OFF');
      previousGame(db, 'ABCD', 1_000, ['u_orphelin']);
    });
    const db = openDatabase(path);
    expect(rowsOf(db)).toHaveLength(1);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
  });

  it('supporte un retour à la version précédente, puis le retour à celle-ci', () => {
    let db = openDatabase(path);
    accounts(db, 'u_a', 'u_b', 'u_c');
    record(db, finished('ABCD', ['u_a', 'u_b']));
    db.close();

    // La version précédente ne connaît pas l'identifiant : elle écrit sans.
    db = new Database(path);
    previousGame(db, 'WXYZ', 5_000, ['u_a', 'u_c']);
    expect(db.prepare(PREVIOUS_BOARD).all('u_a')).toHaveLength(3);
    db.close();

    db = openDatabase(path);
    expect(rivals(db, 'u_a')).toEqual(['u_a', 'u_b', 'u_c']);
    expect(rivals(db, 'u_c')).toEqual(['u_a', 'u_c']);
    expect(new UsersRepo(db).getHistory('u_a')).toHaveLength(2);
    db.close();
  });
});

describe('le classement ne parcourt jamais tout l’historique', () => {
  /** Comment SQLite s'y prend : SCAN quand il lit tout, AUTOMATIC quand il se fabrique un index à chaque appel. */
  function planOf(db: Db, sql: string, ...params: unknown[]): string[] {
    return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((step) => step.detail);
  }
  let db: Db;
  beforeEach(() => void (db = openDatabase(path)));
  afterEach(() => db.close());

  it('ici', () => {
    const asked: string[] = [];
    const spy = { prepare: (sql: string) => (asked.push(sql), db.prepare(sql)) } as unknown as Db;
    new UsersRepo(spy).getLeaderboard('u_a');
    const plan = planOf(db, asked[0]!, 'u_a', 20);
    expect(plan.filter((step) => /SCAN|AUTOMATIC/.test(step))).toEqual([]);
    expect(plan.join('\n')).toMatch(/SEARCH other USING INDEX idx_game_history_game \(game_id=\?\)/);
  });

  it('ni dans la version précédente, si l’on y revient', () => {
    const plan = planOf(db, PREVIOUS_BOARD, 'u_a');
    expect(plan.filter((step) => /SCAN|AUTOMATIC/.test(step))).toEqual([]);
  });
});
