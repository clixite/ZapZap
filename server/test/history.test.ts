import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { botProfile, createGame, type GameState } from '@zapzap/shared';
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

/** Une partie finie entre ces joueurs, dans l'ordre des sièges ; sans totaux donnés, du premier au dernier. */
function finished(code: string, ids: string[], totals = ids.map((_, i) => 40 + i * 30)): GameState {
  const players = ids.map((id, i) => ({
    id,
    pseudo: id,
    avatar: '⚡',
    photo: null,
    seat: i,
    connected: true,
    totalScore: totals[i]!,
    eliminated: false,
    away: false,
    finishRank: 1 + totals.filter((total) => total < totals[i]!).length,
  }));
  return { ...createGame(code, `${code}:${Math.random()}`, 1, players[0]!), phase: 'game-over', players };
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

describe('une victoire partagée', () => {
  let db: Db;
  let users: UsersRepo;
  beforeEach(() => {
    db = openDatabase(path);
    users = new UsersRepo(db);
    accounts(db, 'u_a', 'u_b', 'u_c');
  });
  afterEach(() => db.close());

  const winsOf = (id: string) => users.getLeaderboard('u_c').find((row) => row.userId === id)!.wins;
  const seenBy = (id: string) =>
    users.getHistory(id)[0]!.standings.map(({ pseudo, deleted }) => (deleted ? 'effacé' : pseudo));

  it('compte pour chacun des premiers, même à égalité avec un robot', () => {
    record(db, finished('ABCD', ['bot:1', 'u_a', 'u_c', 'u_b'], [12, 12, 104, 12]));
    for (const id of ['u_a', 'u_b']) {
      expect(users.getStats(id).gamesWon).toBe(1);
      expect(winsOf(id)).toBe(1);
      expect(users.getHistory(id)[0]).toMatchObject({ myRank: 1, won: true });
    }
    expect(users.getStats('u_c').gamesWon).toBe(0);
    expect(winsOf('u_c')).toBe(0);
    expect(users.getHistory('u_c')[0]).toMatchObject({ myRank: 4, won: false });
  });

  it.each([
    ['le premier', 'u_a', ['effacé', 'u_b', 'u_c']],
    ['le second', 'u_b', ['u_a', 'effacé', 'u_c']],
  ])('quand %s des deux supprime son compte après avoir changé de nom, c’est le sien qui part', (_, id, left) => {
    record(db, finished('ABCD', ['u_a', 'u_b', 'u_c'], [12, 12, 104]));
    users.updateProfile(id, 'Un-autre-nom', '⚡');
    users.deleteAccount(id);
    expect(seenBy('u_c')).toEqual(left);
  });

  it('même s’il a pris entre-temps le nom de l’autre', () => {
    record(db, finished('ABCD', ['u_a', 'u_b', 'u_c'], [12, 12, 104]));
    users.updateProfile('u_b', 'u_a', '⚡');
    users.deleteAccount('u_b');
    expect(seenBy('u_c')).toEqual(['u_a', 'effacé', 'u_c']);
  });

  it('ne dit à personne à quelle ligne correspond quel compte', () => {
    record(db, finished('ABCD', ['u_a', 'u_b'], [12, 12]));
    expect(Object.keys(users.getHistory('u_a')[0]!).sort()).toEqual(
      ['code', 'myRank', 'myScore', 'playedAt', 'playersCount', 'standings', 'won'].sort(),
    );
    expect(JSON.stringify(users.getHistory('u_a')[0]!.standings)).not.toMatch(/"(id|userId|line)"/);
  });
});

describe('qui change de pseudo', () => {
  let db: Db;
  let users: UsersRepo;
  beforeEach(() => {
    db = openDatabase(path);
    users = new UsersRepo(db);
    accounts(db, 'u_a', 'u_b', 'u_c');
  });
  afterEach(() => db.close());
  const namesIn = (id: string, game = 0) => users.getHistory(id)[game]!.standings.map(({ pseudo }) => pseudo);

  it('laisse l’ancien derrière lui, dans son historique comme dans celui des autres', () => {
    record(db, finished('ABCD', ['u_a', 'bot:1', 'u_b', 'u_c'], [12, 12, 12, 104]));
    users.updateProfile('u_b', 'Nouveau', '🦊');
    for (const id of ['u_a', 'u_b', 'u_c']) expect(namesIn(id)).toEqual(['u_a', 'bot:1', 'Nouveau', 'u_c']);
    // L'avatar est celui de la partie, et les scores n'ont pas bougé.
    expect(users.getHistory('u_c')[0]!.standings[2]).toEqual({ pseudo: 'Nouveau', avatar: '⚡', score: 12 });
  });

  it('ne coûte rien à écrire, si long que soit son historique', () => {
    for (let game = 0; game < 50; game++) record(db, finished(`G${game}`, ['u_a', 'u_b']));
    const written = () => db.prepare('SELECT total_changes()').pluck().get() as number;
    const before = written();
    users.updateProfile('u_b', 'Nouveau', '⚡');
    expect(written() - before).toBe(1);
    expect(users.getHistory('u_a').every(({ standings }) => standings[1]!.pseudo === 'Nouveau')).toBe(true);
    expect(written() - before).toBe(1);
  });

  it('reste masqué pour qui l’a masqué, et effacé une fois parti', () => {
    record(db, finished('ABCD', ['u_a', 'u_b', 'u_c']));
    users.updateProfile('u_b', 'Nouveau', '⚡');
    users.moderation.hide('u_a', 'u_b');
    expect(namesIn('u_a')).toEqual(['u_a', '—', 'u_c']);
    expect(namesIn('u_c')).toEqual(['u_a', 'Nouveau', 'u_c']);
    users.deleteAccount('u_b');
    expect(users.getHistory('u_c')[0]!.standings[1]).toEqual({ pseudo: '—', avatar: '👤', score: 70, deleted: true });
  });

  it('ne prend pas la ligne d’un autre dans une partie qui ne dit pas laquelle est la sienne', () => {
    record(db, finished('ABCD', ['u_a', 'u_b', 'u_c'], [12, 104, 104]));
    // Les toutes premières versions : ni ligne, ni rang propre à chacun.
    db.prepare('UPDATE game_history SET my_line = NULL').run();
    users.updateProfile('u_b', 'Nouveau', '⚡');
    expect(namesIn('u_a')).toEqual(['u_a', 'Nouveau', 'u_c']);
    users.updateProfile('u_b', 'u_b', '⚡');
    users.updateProfile('u_c', 'Nouveau', '⚡');
    expect(namesIn('u_a')).toEqual(['u_a', 'u_b', 'Nouveau']);
  });

  it('ni celle d’un compte parti, ni celle d’un robot', () => {
    const state = finished('ABCD', ['bot:1', 'u_a', 'u_b'], [50, 50, 50]);
    Object.assign(state.players[0]!, botProfile(0));
    record(db, state);
    users.deleteAccount('u_a');
    db.prepare('UPDATE game_history SET my_line = NULL').run();
    users.updateProfile('u_b', 'Nouveau', '⚡');
    expect(namesIn('u_b')).toEqual(['Volt', '—', 'Nouveau']);
  });
});

describe('la base d’avant', () => {
  it('sans la ligne de chacun, s’en remet au rang : il était unique', () => {
    previousDatabase((db) => {
      accounts(db, 'u_a', 'u_b', 'u_c');
      previousGame(db, 'ABCD', 1_000, ['u_a', 'u_b', 'u_c']);
      // Le moteur d'alors donnait deux rangs à deux totaux égaux.
      const standings = JSON.stringify(['u_a', 'u_b', 'u_c'].map((pseudo) => ({ pseudo, avatar: '⚡', score: 5 })));
      db.prepare('UPDATE game_history SET my_score = 5, standings = ?').run(standings);
    });
    const db = openDatabase(path);
    const users = new UsersRepo(db);
    users.updateProfile('u_b', 'Un-autre-nom', '⚡');
    users.deleteAccount('u_b');
    expect(users.getHistory('u_c')[0]!.standings.map((line) => line.pseudo)).toEqual(['u_a', '—', 'u_c']);
    db.close();
  });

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

  it('gagne la ligne de chacun si elle a déjà ses identifiants', () => {
    let db = openDatabase(path);
    accounts(db, 'u_a', 'u_b');
    record(db, finished('ABCD', ['u_a', 'u_b']));
    db.exec('ALTER TABLE game_history DROP COLUMN my_line');
    const before = rowsOf(db);
    db.close();

    db = openDatabase(path);
    expect(rowsOf(db)).toEqual(before);
    record(db, finished('WXYZ', ['u_a', 'u_b']));
    expect(db.prepare('SELECT my_line FROM game_history ORDER BY code, user_id').pluck().all()).toEqual([null, null, 0, 1]);
    db.close();
  });

  it('apprend quelles tables étaient ouvertes à tous, sans rien supposer des parties d’avant', () => {
    let db = openDatabase(path);
    accounts(db, 'u_a', 'u_b');
    record(db, finished('ABCD', ['u_a', 'u_b']));
    db.exec('ALTER TABLE game_history DROP COLUMN strangers');
    const before = rowsOf(db);
    db.close();

    db = openDatabase(path);
    expect(rowsOf(db)).toEqual(before);
    expect(db.prepare('SELECT DISTINCT strangers FROM game_history').pluck().all()).toEqual([null]);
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
    const users = new UsersRepo(spy);
    asked.length = 0; // Les requêtes de chaque connexion sont préparées d'avance.
    users.getLeaderboard('u_a');
    const plan = planOf(db, asked[0]!, 'u_a', 20);
    expect(plan.filter((step) => /SCAN|AUTOMATIC/.test(step))).toEqual([]);
    expect(plan.join('\n')).toMatch(/SEARCH other USING INDEX idx_game_history_game \(game_id=\?\)/);
  });

  it('ni dans la version précédente, si l’on y revient', () => {
    const plan = planOf(db, PREVIOUS_BOARD, 'u_a');
    expect(plan.filter((step) => /SCAN|AUTOMATIC/.test(step))).toEqual([]);
  });
});
