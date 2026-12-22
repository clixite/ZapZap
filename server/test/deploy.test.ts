import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Le script de mise en ligne, face à de faux GitHub, Hostinger et site.
 *
 * Il n'a pas d'autre banc d'essai que la production : ce qu'il refuse doit donc
 * être vérifié ici, et en particulier qu'il refuse *avant* d'appuyer.
 */

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';

const STAMP_BEFORE = '0.8.0 · 01/01 10:00';
let server: Server;
let url: string;
let world: {
  runs: { name: string; status: string; conclusion: string | null }[];
  restarts: number;
  /** Journal du déployeur, avant puis après qu'on l'a relancé. */
  log: [string[], string[]];
  /** Ce que sert le site une fois le déployeur relancé. */
  health: Record<string, unknown>;
  stamp: string;
  /** Requêtes reçues par Hostinger, et les rangs auxquels il répond 500. */
  calls: number;
  outages: number[];
  /** Rang à partir duquel la nouvelle version est servie. */
  servedFrom: number;
  /** Deux requêtes se sont croisées : la vraie API y répond par des 500. */
  overlapped: boolean;
  /** Ce que Hostinger a reçu comme autorisation. */
  tokens: Set<string | undefined>;
};

beforeEach(async () => {
  world = {
    runs: [{ name: 'Tests', status: 'completed', conclusion: 'success' }],
    restarts: 0,
    log: [['construction…'], ['construction…']],
    health: { ok: true, commit: SHA.slice(0, 7), uptimeS: 9_999, concerns: [] },
    stamp: '0.8.0 · 02/01 10:00 · abcdef1',
    calls: 0,
    outages: [],
    servedFrom: 0,
    overlapped: false,
    tokens: new Set(),
  };
  let pending = 0;
  server = createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? '');
    const json = (body: unknown) => res.setHeader('content-type', 'application/json').end(JSON.stringify(body));
    if (path.includes('/check-runs')) return json({ check_runs: world.runs });
    if (path.includes('/commits/')) return json({ sha: SHA });
    if (path.startsWith('/api/vps/')) {
      world.tokens.add(req.headers.authorization);
      world.calls += 1;
      if (pending > 0) world.overlapped = true;
      pending += 1;
      // Un 500 ne dit pas que la relance n'a pas eu lieu : la requête a pu aboutir.
      if (path.endsWith('/restart')) world.restarts += 1;
      const failed = world.outages.includes(world.calls);
      const lines = world.log[Math.min(world.restarts, 1)].map((line) => ({ line }));
      return setTimeout(() => {
        pending -= 1;
        if (failed) return res.writeHead(500).end('{"message":"Server Error"}');
        return json(path.endsWith('/logs') ? [{ entries: lines }] : {});
      }, 5);
    }
    if (path === '/api/health') return json(world.health);
    if (path === '/api/auth/mail-status') return json({ enabled: false, provider: 'none' });
    if (path.endsWith('.js')) return res.end(`v="${world.restarts > 0 && world.calls >= world.servedFrom ? world.stamp : STAMP_BEFORE}"`);
    return res.end('<script src="/assets/index-abc.js"></script>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise((resolve) => server.close(resolve)));

function deploy(...args: string[]): Promise<{ code: number | null; output: string }> {
  return run(args);
}

function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, ['scripts/deploy.mjs', ...args], {
    env: {
      PATH: process.env.PATH,
      HOSTINGER_API_TOKEN: 'jeton',
      HOSTINGER_API: url,
      GITHUB_API: url,
      PUBLIC_URL: url,
      DEPLOY_POLL_MS: '20',
      ...env,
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

  it('accepte une image qui ne connaît pas son commit, en le disant', async () => {
    world.health = { ok: true };
    const { code, output } = await deploy();
    expect(output).toContain('ne connaît pas son commit');
    expect(output).toContain('✓ En ligne');
    expect(code).toBe(0);
  });

  it('s’arrête dès que le déployeur renonce, même si l’ancienne version est revenue', async () => {
    const failed = (at: string) => ['✗ La construction a échoué.', `ZAPZAP_DEPLOY_ECHEC 2026-01-01T${at}:00Z`];
    world.log = [failed('10:00'), [...failed('10:00'), ...failed('11:00')]];
    world.health = { ...world.health, uptimeS: 0 };
    const { code, output } = await deploy();
    expect(output).toContain('La construction a échoué');
    expect(code).toBe(1);
  });

  it('ne prend pas l’échec d’un passage précédent pour le sien', async () => {
    const old = ['ZAPZAP_DEPLOY_ECHEC 2026-01-01T10:00:00Z'];
    world.log = [old, old];
    expect((await deploy()).code).toBe(0);
  });

  it('croit le déployeur quand il n’y avait rien à changer', async () => {
    world.stamp = STAMP_BEFORE;
    world.health = { ...world.health, uptimeS: 9_999 };
    world.log = [[], ['ZAPZAP_DEPLOY_OK 2026-01-01T10:00:00Z']];
    expect((await deploy()).code).toBe(0);
  });

  describe('quand l’API de l’hébergeur répond 500', () => {
    const ECHEC = 'ZAPZAP_DEPLOY_ECHEC 2026-01-01T10:00:00Z';

    it('patiente, sans jamais envoyer deux requêtes à la fois', async () => {
      world.outages = [3, 4, 5];
      world.servedFrom = 6;
      expect((await deploy()).code).toBe(0);
      expect(world.calls).toBeGreaterThanOrEqual(6);
      expect(world.overlapped).toBe(false);
    });

    it('à la relance, suit quand même le déployeur, sans le relancer', async () => {
      world.outages = [2];
      const { code, output } = await deploy();
      expect(output).toContain('✓ En ligne');
      expect(code).toBe(0);
      expect(world.restarts).toBe(1);
    });

    it('avant la relance, reconnaît encore l’échec du déployeur', async () => {
      world.outages = [1];
      world.stamp = STAMP_BEFORE;
      world.health = { ...world.health, uptimeS: 9_999 };
      world.log = [[], [ECHEC]];
      const { code, output } = await deploy();
      expect(output).toContain('Le déployeur a échoué');
      expect(code).toBe(1);
    });

    it('ne prend pas l’ancienne version remise en service pour la nouvelle', async () => {
      world.outages = [3];
      world.stamp = STAMP_BEFORE;
      world.health = { ok: true, uptimeS: 0 };
      world.log = [[], [ECHEC]];
      // Assez lent pour que le serveur paraisse plus jeune que la demande.
      const { code, output } = await run([], { DEPLOY_POLL_MS: '600' });
      expect(output).toContain('Le déployeur a échoué');
      expect(code).toBe(1);
    });
  });

  it('passe par le proxy de l’environnement, jeton transmis tel quel', async () => {
    let tunnels = 0;
    const proxy = createServer().on('connect', (_req, socket, head) => {
      tunnels += 1;
      const target = connect(Number(new URL(url).port), '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 OK\r\n\r\n');
        target.write(head);
        target.pipe(socket).pipe(target);
      });
      for (const end of [socket, target]) end.on('error', () => {});
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    // Des noms qui n'existent pas : seul le proxy peut mener quelque part.
    const { code, output } = await run([], {
      NODE_USE_ENV_PROXY: '1',
      HTTP_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
      HOSTINGER_API_TOKEN: 'proxy-injected',
      HOSTINGER_API: 'http://hostinger.invalid',
      GITHUB_API: 'http://github.invalid',
      PUBLIC_URL: 'http://zapzap.invalid',
    });
    proxy.closeAllConnections();
    proxy.close();
    expect(output).toContain('✓ En ligne');
    expect(code).toBe(0);
    expect(tunnels).toBeGreaterThan(0);
    expect(world.tokens).toEqual(new Set(['Bearer proxy-injected']));
  });
});
