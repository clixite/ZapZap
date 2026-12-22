import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/** Le guetteur de la production, face à un faux site en HTTPS. */

const FINE = { ok: true, version: '0.8.0 · 02/01 10:00 · abcdef1', concerns: [] };
const DAY = 86_400_000;
const LONG = 60;

// `openssl req` ne sait pas dater un certificat dans le passé ; `openssl ca`, si.
const AUTHORITY = `[ca]
default_ca = here
[here]
database = index.txt
new_certs_dir = .
rand_serial = yes
unique_subject = no
default_md = sha256
policy = any
x509_extensions = names
[any]
commonName = supplied
[names]
subjectAltName = DNS:localhost
`;

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'zapzap-guet-'));
  const openssl = (...args: string[]) => {
    const { status, stderr } = spawnSync('openssl', args, { cwd: dir, encoding: 'utf8' });
    if (status !== 0) throw new Error(stderr);
  };
  writeFileSync(join(dir, 'ca.cnf'), AUTHORITY);
  writeFileSync(join(dir, 'index.txt'), '');
  for (const days of [LONG, 5, -1]) {
    const end = new Date(Date.now() + days * DAY + DAY / 24).toISOString().replace(/[-:T]|\.\d+/g, '');
    openssl('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', '/CN=localhost',
      '-keyout', `${days}.key`, '-out', 'request');
    openssl('ca', '-config', 'ca.cnf', '-batch', '-notext', '-selfsign', '-keyfile', `${days}.key`, '-in', 'request',
      '-startdate', '20200101000000Z', '-enddate', end, '-out', `${days}.pem`);
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let site: Server | undefined;
let asked: string[];
afterEach(() => {
  site?.closeAllConnections();
  site?.close();
});

/** Le guetteur devant ce site, qui répond ce qu'on veut à chaque essai. */
async function watch(answer: (res: ServerResponse, attempt: number) => void, { certDays = LONG, timeoutMs = 5_000 } = {}) {
  asked = [];
  site = createServer(
    { key: readFileSync(join(dir, `${certDays}.key`)), cert: readFileSync(join(dir, `${certDays}.pem`)) },
    (req, res) => {
      asked.push(`${req.method} ${req.url}`);
      answer(res, asked.length);
    },
  );
  await new Promise<void>((resolve) => site!.listen(0, 'localhost', resolve));
  const child = spawn(process.execPath, ['scripts/watch-prod.mjs'], {
    env: {
      PATH: process.env.PATH,
      HEALTH_URL: `https://localhost:${(site.address() as AddressInfo).port}/api/health`,
      NODE_EXTRA_CA_CERTS: join(dir, `${certDays}.pem`),
      WATCH_PAUSE_MS: '10',
      WATCH_TIMEOUT_MS: String(timeoutMs),
    },
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const code = await new Promise((resolve) => child.once('close', resolve));
  return { code, output };
}

const json = (body: unknown, status = 200) => (res: ServerResponse) => void res.writeHead(status).end(JSON.stringify(body));

describe('la surveillance de la production', () => {
  it('se tait quand tout va bien, après une seule lecture', async () => {
    const { code, output } = await watch(json(FINE));
    expect(output).toContain('✓');
    expect(code).toBe(0);
    expect(asked).toEqual(['GET /api/health']);
  });

  it.each([
    ['la base ne répond plus', json({ ok: false, concerns: [] }, 503), 'code 503'],
    ['le serveur signale quelque chose', json({ ...FINE, concerns: ['backup-late'] }), 'backup-late'],
    ['une autre page répond à sa place', (res: ServerResponse) => void res.end('<html>Bienvenue</html>'), 'illisible'],
    ['la réponse ne dit rien des soucis', json({ ok: true }), 'illisible'],
    ['la connexion est coupée', (res: ServerResponse) => void res.socket?.destroy(), 'ECONNRESET'],
  ])('sonne quand %s, après plusieurs essais', async (_nom, answer, reason) => {
    const { code, output } = await watch(answer);
    expect(output).toContain(reason);
    expect(code).toBe(1);
    expect(asked).toHaveLength(5);
  });

  it('sonne quand le serveur accepte la connexion sans jamais répondre', async () => {
    const { code, output } = await watch(() => {}, { timeoutMs: 100 });
    expect(output).toContain('pas de réponse en 0.1 s');
    expect(code).toBe(1);
  });

  it('ne sonne pas pour les quelques secondes d’une mise en ligne', async () => {
    const { code, output } = await watch((res, attempt) => json(FINE, attempt < 4 ? 502 : 200)(res));
    expect(output).toContain('code 502');
    expect(code).toBe(0);
    expect(asked).toHaveLength(4);
  });

  it.each([
    ['bientôt expiré', 5, 'expire dans 5 jours'],
    ['expiré', -1, 'CERT_HAS_EXPIRED'],
  ])('sonne pour un certificat %s', async (_nom, certDays, reason) => {
    const { code, output } = await watch(json(FINE), { certDays });
    expect(output).toContain(reason);
    expect(code).toBe(1);
  });
});

describe('son workflow', () => {
  const workflow = readFileSync('.github/workflows/surveillance.yml', 'utf8');
  const triggers = /^on:\n((?: .*\n|\n)+)/m.exec(workflow)?.[1] ?? '';

  it('ne part jamais avec un commit, sinon une panne bloquerait son correctif', () => {
    // deploy.mjs ne compte que les contrôles lancés par la publication.
    expect([...triggers.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name)).toEqual(['schedule', 'workflow_dispatch']);
    expect(readFileSync('.github/workflows/ci.yml', 'utf8')).toMatch(/^on:\n {2}push:/m);
  });

  it('ne sait que lire, sans secret, et finit toujours', () => {
    expect([...workflow.matchAll(/^ *permissions:\n(?: +.*\n)+/gm)].map(([block]) => block)).toEqual(['permissions:\n  contents: read\n']);
    expect(workflow).not.toMatch(/secrets\.|github\.token/i);
    expect(workflow).toMatch(/^ {4}timeout-minutes: \d$/m);
  });
});
