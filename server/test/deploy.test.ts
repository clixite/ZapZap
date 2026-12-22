import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Le script de mise en ligne, face à de faux GitHub, Hostinger et site.
 *
 * Il n'a pas d'autre banc d'essai que la production : ce qu'il refuse doit donc
 * être vérifié ici, et en particulier qu'il refuse *avant* d'appuyer.
 */

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';

let server: Server;
let url: string;
let world: {
  runs: { name: string; status: string; conclusion: string | null }[];
  restarts: number;
  /** Ce que sert le site une fois le déployeur relancé. */
  health: Record<string, unknown>;
  stamp: string;
};

beforeEach(async () => {
  world = {
    runs: [{ name: 'Tests', status: 'completed', conclusion: 'success' }],
    restarts: 0,
    health: { ok: true, commit: SHA.slice(0, 7), uptimeS: 9_999, concerns: [] },
    stamp: '0.8.0 · 02/01 10:00 · abcdef1',
  };
  server = createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? '');
    const json = (body: unknown) => res.setHeader('content-type', 'application/json').end(JSON.stringify(body));
    if (path.includes('/check-runs')) return json({ check_runs: world.runs });
    if (path.includes('/commits/')) return json({ sha: SHA });
    if (path.endsWith('/restart')) {
      world.restarts += 1;
      return json({});
    }
    if (path.endsWith('/logs')) return json([{ entries: [{ line: 'construction…' }] }]);
    if (path === '/api/health') return json(world.health);
    if (path === '/api/auth/mail-status') return json({ enabled: false, provider: 'none' });
    if (path.endsWith('.js')) return res.end(`v="${world.restarts > 0 ? world.stamp : '0.8.0 · 01/01 10:00'}"`);
    return res.end('<script src="/assets/index-abc.js"></script>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise((resolve) => server.close(resolve)));

function deploy(...args: string[]): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, ['scripts/deploy.mjs', ...args], {
    env: {
      PATH: process.env.PATH,
      HOSTINGER_API_TOKEN: 'jeton',
      HOSTINGER_API: url,
      GITHUB_API: url,
      PUBLIC_URL: url,
      DEPLOY_POLL_MS: '20',
    },
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return new Promise((resolve) => child.once('exit', (code) => resolve({ code, output })));
}

describe('npm run deploy', () => {
  it('déploie un commit vert et confirme que c’est bien lui qui tourne', async () => {
    const { code, output } = await deploy();
    expect(output).toContain('✓ En ligne');
    expect(code).toBe(0);
    expect(world.restarts).toBe(1);
  });

  it.each([
    ['rouge', [{ name: 'Navigateur', status: 'completed', conclusion: 'failure' }], 'Navigateur : failure'],
    ['encore en test', [{ name: 'Navigateur', status: 'in_progress', conclusion: null }], 'Navigateur : en cours'],
    ['jamais testé', [], 'aucun contrôle'],
  ])('refuse un commit %s sans toucher au serveur', async (_nom, runs, reason) => {
    world.runs = runs;
    const { code, output } = await deploy();
    expect(output).toContain(reason);
    expect(code).toBe(1);
    expect(world.restarts).toBe(0);
  });

  it('passe outre sur demande explicite', async () => {
    world.runs = [{ name: 'Navigateur', status: 'completed', conclusion: 'failure' }];
    const { code, output } = await deploy('--ignore-ci');
    expect(output).toContain('Navigateur : failure');
    expect(code).toBe(0);
    expect(world.restarts).toBe(1);
  });

  it('sonne l’alarme si le serveur repart sur une base neuve', async () => {
    world.health = { ...world.health, concerns: ['new-database'] };
    const { code, output } = await deploy();
    expect(output).toContain('base VIDE');
    expect(code).toBe(1);
  });

  it('signale une version servie qui n’est pas celle demandée', async () => {
    world.health = { ...world.health, commit: '1234567' };
    const { code, output } = await deploy();
    expect(output).toContain('vient de 1234567');
    expect(code).toBe(1);
  });
});
