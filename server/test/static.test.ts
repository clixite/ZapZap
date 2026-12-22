import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { openDatabase, type Db } from '../src/db/db';
import { securityHeaders } from '../src/security';
import { serveClient } from '../src/staticFiles';

/**
 * Ce que le serveur dit au navigateur autour de chaque fichier.
 *
 * Le client compilé n'existe pas forcément quand les tests tournent : on sert
 * un faux dossier de même forme. Que la politique ne casse rien dans un vrai
 * navigateur est l'affaire de scripts/csp-check.mjs.
 */

let dist: string;
let db: Db;
let http: HttpServer;
let url: string;
/** L'application entière, pour ce qui ne dépend pas du client compilé. */
let api: HttpServer;
let apiUrl: string;

async function listen(app: express.Express): Promise<{ server: HttpServer; url: string }> {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return { server, url: `http://localhost:${(server.address() as AddressInfo).port}` };
}

beforeAll(async () => {
  dist = mkdtempSync(join(tmpdir(), 'zapzap-dist-'));
  for (const dir of ['assets', 'fonts', 'icons', 'sounds']) mkdirSync(join(dist, dir));
  for (const file of [
    'index.html',
    'sw.js',
    'push-sw.js',
    'manifest.webmanifest',
    'version.json',
    'assets/index-Ab12Cd34.js',
    'fonts/outfit-latin.woff2',
    'icons/icon-192.png',
    'sounds/zapzap.mp3',
  ])
    writeFileSync(join(dist, file), file === 'index.html' ? '<!doctype html><div id="root"></div>' : '{}');

  const app = express();
  app.use(securityHeaders());
  serveClient(app, dist);
  ({ server: http, url } = await listen(app));

  db = openDatabase(':memory:');
  ({ server: api, url: apiUrl } = await listen(createApp(db)));
});

afterAll(async () => {
  for (const server of [http, api]) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  rmSync(dist, { recursive: true });
});

const cacheOf = async (path: string) => (await fetch(`${url}${path}`)).headers.get('cache-control');

describe('mise en cache', () => {
  it('fige pour un an ce dont le nom porte l’empreinte', async () => {
    expect(await cacheOf('/assets/index-Ab12Cd34.js')).toBe('public, max-age=31536000, immutable');
  });

  it.each(['/', '/index.html', '/sw.js', '/push-sw.js', '/manifest.webmanifest', '/version.json', '/table/ABCD'])(
    'fait toujours revérifier %s',
    async (path) => {
      expect(await cacheOf(path)).toBe('no-cache');
    },
  );

  it.each(['/fonts/outfit-latin.woff2', '/icons/icon-192.png', '/sounds/zapzap.mp3'])(
    'garde %s sans le figer : son nom ne changera pas avec son contenu',
    async (path) => {
      expect(await cacheOf(path)).toBe('public, max-age=604800');
    },
  );

  it('ne laisse pas conserver une réponse de l’API', async () => {
    expect((await fetch(`${apiUrl}/api/me`)).headers.get('cache-control')).toBe('no-store');
  });
});

describe('fichiers absents', () => {
  it.each([
    '/assets/index-Ancien00.js',
    '/assets/fr-Ancien00',
    '/workbox-ancien.js',
    '/favicon.ico',
    '/icons/disparue.png',
    '/robots.txt',
    '/salon/style.css',
  ])('répond un vrai 404 pour %s', async (path) => {
    const res = await fetch(`${url}${path}`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).not.toContain('html');
  });

  it.each(['/', '/salon/ABCD', '/table/ABCD', '/j/ABCD', '/profil', '/verify?t=abc.js'])(
    'sert l’application pour %s',
    async (path) => {
      const res = await fetch(`${url}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(await res.text()).toContain('id="root"');
    },
  );
});

describe('en-têtes de sécurité', () => {
  it.each(['/', '/assets/index-Ab12Cd34.js', '/sw.js', '/assets/absent.js', '/api/me'])('sur %s', async (path) => {
    const { headers } = await fetch(`${path.startsWith('/api') ? apiUrl : url}${path}`);
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('referrer-policy')).toBe('same-origin');
    expect(headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(headers.get('permissions-policy')).toContain('camera=()');
    const csp = headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('unsafe');
  });

  it('nomme l’hôte de la connexion temps réel, que certains Safari ne déduisent pas', async () => {
    const csp = (await fetch(url)).headers.get('content-security-policy') ?? '';
    const host = new URL(url).host;
    expect(csp).toContain(`connect-src 'self' ws://${host} wss://${host};`);
  });

  it('ne recopie pas un nom d’hôte qui n’en est pas un', async () => {
    const csp = await new Promise<string>((resolve, reject) => {
      get(`${url}/`, { headers: { host: "x; script-src 'unsafe-inline'" } }, (res) => {
        res.resume();
        resolve(String(res.headers['content-security-policy']));
      }).on('error', reject);
    });
    expect(csp).toContain("connect-src 'self';");
    expect(csp).not.toContain('unsafe');
  });

  it('n’impose HTTPS qu’en production, et pas aux voisins du domaine', async () => {
    expect((await fetch(url)).headers.has('strict-transport-security')).toBe(false);
    const production = express();
    production.use(securityHeaders({ hsts: true }));
    const { server, url: productionUrl } = await listen(production);
    const hsts = (await fetch(productionUrl)).headers.get('strict-transport-security');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(hsts).toBe('max-age=31536000');
  });
});
