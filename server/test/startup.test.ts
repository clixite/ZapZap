import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backupBeforeUpgrade } from '../src/db/backup';
import { openDatabase } from '../src/db/db';
import { killServers, startServer } from './serverProcess';

/**
 * Une base absente en production.
 *
 * Démarrer quand même coûterait leur compte à tous ceux qui ouvrent le jeu : le
 * serveur leur dirait qu'il n'existe pas, et leur appareil l'oublierait.
 */

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zapzap-demarrage-'));
  dbPath = join(dir, 'zapzap.db');
});

afterEach(() => {
  killServers();
  rmSync(dir, { recursive: true, force: true });
});

function launch(): { status: number | null; output: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
    env: { ...process.env, NODE_ENV: 'production', PORT: '0', JWT_SECRET: 'x', MAIL_PROVIDER: 'none', DB_PATH: dbPath },
    encoding: 'utf8',
    timeout: 20_000,
  });
  return { status, output: stdout + stderr };
}

describe('démarrer en production', () => {
  it('sans base : refuse, dit pourquoi, et n’en crée pas', () => {
    const { status, output } = launch();
    expect(status).toBe(1);
    expect(output).toMatch(/database\.missing.*NEW_DATABASE=1/);
    // La créer ferait passer le redémarrage suivant, celui que Docker tente seul.
    expect(existsSync(dbPath)).toBe(false);
  }, 30_000);

  it('avec un fichier vide : refuse aussi', () => {
    writeFileSync(dbPath, '');
    expect(launch().status).toBe(1);
  }, 30_000);

  it('première installation autorisée : démarre et le signale, puis plus besoin d’autorisation', async () => {
    const first = await startServer({ NODE_ENV: 'production', DB_PATH: dbPath, NEW_DATABASE: '1' });
    const health = (at: string) => fetch(`${at}/api/health`).then((r) => r.json());
    expect(await health(first.url)).toMatchObject({ ok: true, concerns: ['new-database'] });
    expect(await first.stop('SIGTERM')).toBe(0);

    const second = await startServer({ NODE_ENV: 'production', DB_PATH: dbPath });
    expect(await health(second.url)).toMatchObject({ ok: true, concerns: [] });
  }, 60_000);
});

describe('la première fois qu’une version ouvre une base', () => {
  const NEUVE = '0.9.0 · 01/01 10:00 · abcdef1';
  const folder = () => join(dir, 'sauvegardes');
  const copies = () => (existsSync(folder()) ? readdirSync(folder()) : []);

  /** La base telle que la laisse la version 0.8.0 en production : sans les tables venues depuis. */
  function oldDatabase(): void {
    openDatabase(dbPath).close();
    const db = new Database(dbPath);
    db.exec('DROP TABLE photos; DROP TABLE live_rooms_aside');
    db.prepare(
      `INSERT INTO users (id, pseudo, avatar, created_at, seen_at) VALUES ('u_1', 'Alice', '⚡', 1, 1)`,
    ).run();
    db.close();
  }
  const tables = (path: string): string[] => {
    const db = new Database(path, { readonly: true });
    const names = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).pluck().all();
    db.close();
    return names as string[];
  };

  it('le serveur la copie avant de la transformer', async () => {
    oldDatabase();
    const server = await startServer({ NODE_ENV: 'production', DB_PATH: dbPath });
    await server.stop('SIGTERM');
    expect(tables(dbPath)).toContain('photos');
    const [copy] = copies();
    expect(copy).toMatch(/^avant-mise-a-jour-.*\.db$/);
    expect(tables(join(folder(), copy))).not.toContain('photos');

    // Un simple redémarrage n'en refait pas une.
    await (await startServer({ NODE_ENV: 'production', DB_PATH: dbPath })).stop('SIGTERM');
    expect(copies()).toEqual([copy]);
  }, 60_000);

  it('sans copie possible, refuse de démarrer et laisse la base intacte', () => {
    oldDatabase();
    // Un fichier à la place du dossier : la copie ne peut pas s'écrire.
    writeFileSync(folder(), '');
    const before = readFileSync(dbPath);
    const { status, output } = launch();
    expect(status).toBe(1);
    expect(output).toContain('upgrade.backup_failed');
    expect(readFileSync(dbPath).equals(before)).toBe(true);
  }, 30_000);

  it('garde la copie d’origine quand la transformation échoue en boucle, et trois en tout', () => {
    oldDatabase();
    const first = backupBeforeUpgrade(dbPath, NEUVE, new Date('2026-01-01T10:00:00Z'));
    expect(first).toBe('avant-mise-a-jour-2026-01-01T100000Z.db');
    expect(backupBeforeUpgrade(dbPath, NEUVE)).toBeNull();
    for (const day of [2, 3, 4]) backupBeforeUpgrade(dbPath, `v${day}`, new Date(`2026-01-0${day}T10:00:00Z`));
    expect(copies().sort()).toEqual([2, 3, 4].map((day) => `avant-mise-a-jour-2026-01-0${day}T100000Z.db`));
  });
});
