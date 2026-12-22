import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inviteRoutes } from '../src/invitePreview';
import { serveClient } from '../src/staticFiles';

/**
 * Ce qu'un moteur de recherche trouve, et ce qu'il ne doit pas garder.
 *
 * Toute adresse répondait la même page en 200, titre français compris : les
 * règles, seul texte utile à qui cherche un jeu de cartes, n'étaient trouvables
 * dans aucune langue, et une table l'était autant qu'elles.
 */

const SITE = 'https://jeu.example';
const root = join(import.meta.dirname, '../..');
const RULES = {
  en: { path: '/en/rules', title: 'How to play — ZapZap', description: '2 to 6 players.', body: '<h1>How to play</h1>' },
  fr: { path: '/fr/regles', title: 'Comment on joue — ZapZap', description: 'De 2 à 6.', body: '<h1>Comment on joue</h1>' },
  nl: { path: '/nl/spelregels', title: 'Zo speel je — ZapZap', description: 'Met 2 tot 6.', body: '<h1>Zo speel je</h1><p>$& "x"</p>' },
};

let dist: string;
let http: Server;
let base: string;

beforeAll(async () => {
  dist = mkdtempSync(join(tmpdir(), 'zapzap-site-'));
  copyFileSync(join(root, 'client/index.html'), join(dist, 'index.html'));
  writeFileSync(join(dist, 'pages.json'), JSON.stringify(RULES));
  const app = express();
  app.use(inviteRoutes(() => null, { dist, publicUrl: `${SITE}/` }));
  serveClient(app, dist, `${SITE}/`);
  http = createServer(app);
  await new Promise<void>((ready) => http.listen(0, ready));
  base = `http://localhost:${(http.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((done) => http.close(done));
  rmSync(dist, { recursive: true });
});

const read = async (path: string) => {
  const res = await fetch(base + path);
  return { status: res.status, type: res.headers.get('content-type') ?? '', robots: res.headers.get('x-robots-tag'), text: await res.text() };
};
const links = (html: string) =>
  Object.fromEntries([...html.matchAll(/rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]));

describe('les pages à trouver', () => {
  it('l’accueil a son adresse, sa langue et ses mots dans chacune des 13 langues', async () => {
    const { text } = await read('/');
    const homes = links(text);
    expect(Object.keys(homes)).toHaveLength(14);
    expect(homes).toMatchObject({ fr: `${SITE}/`, nl: `${SITE}/nl`, 'x-default': `${SITE}/` });
    const titles = new Set<string>();
    for (const [lang, address] of Object.entries(homes)) {
      if (lang === 'x-default') continue;
      const page = await read(address.slice(SITE.length));
      expect([page.status, page.robots]).toEqual([200, null]);
      expect(page.text).toContain(`<html lang="${lang}"`);
      expect(page.text).toContain(`<link rel="canonical" href="${address}" />`);
      expect(page.text.match(/<meta name="description"/g)).toHaveLength(1);
      expect(links(page.text)).toEqual(homes);
      titles.add(/<title>(.*)<\/title>/.exec(page.text)![1]);
    }
    expect(titles.size).toBe(13);
  });

  it('les règles se lisent en néerlandais sans exécuter de script', async () => {
    const { status, text, robots } = await read('/nl/spelregels');
    expect([status, robots]).toEqual([200, null]);
    expect(text).toContain('<html lang="nl"');
    expect(text).toContain('<title>Zo speel je — ZapZap</title>');
    expect(text).toContain('<div id="root"><h1>Zo speel je</h1><p>$& "x"</p></div>');
    expect(text).toContain(`<link rel="canonical" href="${SITE}/nl/spelregels" />`);
    expect(links(text)).toEqual({
      en: `${SITE}/en/rules`,
      fr: `${SITE}/fr/regles`,
      nl: `${SITE}/nl/spelregels`,
      'x-default': `${SITE}/en/rules`,
    });
  });

  it('l’ancienne adresse des règles renvoie les moteurs vers la nouvelle', async () => {
    const { status, text } = await read('/regles');
    expect(status).toBe(200);
    expect(text).toContain(`<link rel="canonical" href="${SITE}/fr/regles" />`);
  });

  it('robots.txt est du texte, et mène au plan du site', async () => {
    const { status, type, text } = await read('/robots.txt');
    expect(status).toBe(200);
    expect(type).toContain('text/plain');
    expect(text).toContain(`Sitemap: ${SITE}/sitemap.xml`);
    // Défendre leur lecture empêcherait d'y lire `noindex`.
    expect(text).not.toMatch(/Disallow: \/(j|salon|table|fin|$)/m);
  });

  it('le plan du site nomme chaque page une fois, et aucune table', async () => {
    const { type, text } = await read('/sitemap.xml');
    expect(type).toContain('xml');
    const pages = [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(pages).toHaveLength(13 + 3);
    expect(new Set(pages).size).toBe(pages.length);
    for (const page of pages) expect((await read(page.slice(SITE.length))).status).toBe(200);
    expect(text).not.toMatch(/salon|table|\/j\/|\/fin/);
  });
});

describe('ce qui ne doit pas être gardé', () => {
  it.each(['/j/KRTL', '/j/KRTL?l=nl', '/salon/KRTL', '/table/KRTL', '/fin/KRTL', '/profil', '/historique', '/verify?t=abc'])(
    '%s s’ouvre, mais reste hors des résultats',
    async (path) => {
      const { status, robots, text } = await read(path);
      expect([status, robots]).toEqual([200, 'noindex']);
      expect(text).not.toContain('rel="canonical"');
      expect(text).toContain('id="root"');
    },
  );

  it.each(['/nulle-part', '/xx', '/nl/nulle-part', '/salon', '/salon/KRTL/plus'])(
    '%s n’existe pas : 404, avec l’application pour ramener à l’accueil',
    async (path) => {
      const { status, robots, text } = await read(path);
      expect([status, robots]).toEqual([404, 'noindex']);
      expect(text).toContain('id="root"');
    },
  );
});

it('le serveur connaît toutes les routes de l’application', async () => {
  const app = readFileSync(join(root, 'client/src/App.tsx'), 'utf8');
  const routes = [...app.matchAll(/path="([^"*]+)"/g)].map((m) => m[1].replace(':code', 'KRTL'));
  expect(routes.length).toBeGreaterThan(7);
  for (const route of routes) expect([route, (await read(route)).status]).toEqual([route, 200]);
});
