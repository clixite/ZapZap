import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
