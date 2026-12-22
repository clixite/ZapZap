import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type RoomsPort } from '../src/app';
import { openDatabase } from '../src/db/db';
import { inviteRoutes } from '../src/invitePreview';

/** Trois tables connues ; tout autre code ne mène nulle part. */
const TABLES: Record<string, { phase: string; seats: number }> = {
  KRTL: { phase: 'lobby', seats: 2 },
  PLEX: { phase: 'lobby', seats: 6 },
  JEYS: { phase: 'playing', seats: 3 },
  FXRT: { phase: 'game-over', seats: 3 },
};

const rooms = {
  gamesOf: () => [],
  get: (code: string) => {
    const table = TABLES[code];
    if (!table) return undefined;
    const players = Array.from({ length: table.seats }, (_, i) => ({ pseudo: `Camille${i}` }));
    return { state: { phase: table.phase, players, maxPlayers: 6 } };
  },
} as unknown as RoomsPort;

let http: Server;
let base: string;

beforeEach(async () => {
  http = createServer(createApp(openDatabase(':memory:'), () => rooms));
  await new Promise<void>((ready) => http.listen(0, ready));
  base = `http://localhost:${(http.address() as AddressInfo).port}`;
});
afterEach(() => new Promise((done) => http.close(done)));

describe('l’état d’une invitation, avant toute inscription', () => {
  const statusOf = async (code: string) => (await fetch(`${base}/api/invite/${code}`)).json();

  it('dit si la table attend du monde, est pleine, a commencé ou n’existe pas', async () => {
    expect(await statusOf('KRTL')).toEqual({ status: 'open' });
    expect(await statusOf('PLEX')).toEqual({ status: 'full' });
    expect(await statusOf('JEYS')).toEqual({ status: 'started' });
    expect(await statusOf('ZZZZ')).toEqual({ status: 'unknown' });
  });

  it('tient une partie finie pour disparue : la revanche ouvre un autre code', async () => {
    expect(await statusOf('FXRT')).toEqual({ status: 'unknown' });
  });

  it('accepte un code recopié en minuscules, et ne casse pas sur n’importe quoi', async () => {
    expect(await statusOf('krtl')).toEqual({ status: 'open' });
    expect(await statusOf('%3Cscript%3E')).toEqual({ status: 'unknown' });
  });

  it('ne donne aucun nom et ne se laisse pas interroger en rafale', async () => {
    const answers = await Promise.all(Array.from({ length: 60 }, () => fetch(`${base}/api/invite/KRTL`)));
    const bodies = await Promise.all(answers.map((r) => r.text()));
    expect(bodies.join()).not.toContain('Camille');
    expect(answers.some((r) => r.status === 429)).toBe(true);
  });
});

describe('l’aperçu du lien dans les messageries', () => {
  let dist: string;
  let site: Server;
  let origin: string;

  beforeEach(async () => {
    dist = mkdtempSync(join(tmpdir(), 'zapzap-dist-'));
    copyFileSync(new URL('../../client/index.html', import.meta.url), join(dist, 'index.html'));
    const app = express();
    app.use(inviteRoutes(() => rooms, { dist, publicUrl: 'https://jeu.example/' }));
    app.use((_req, res) => void res.status(404).send('suite'));
    site = createServer(app);
    await new Promise<void>((ready) => site.listen(0, ready));
    origin = `http://localhost:${(site.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise((done) => site.close(done));
    rmSync(dist, { recursive: true, force: true });
  });

  const page = async (path: string) => (await fetch(origin + path)).text();
  const meta = (html: string, name: string) =>
    html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];

  it('nomme la table et donne tout en adresses absolues', async () => {
    const html = await page('/j/KRTL');
    expect(meta(html, 'og:title')).toBe('Rejoignez la table KRTL sur ZapZap');
    expect(meta(html, 'og:description')).toContain('rien à installer');
    expect(meta(html, 'og:url')).toBe('https://jeu.example/j/KRTL');
    expect(meta(html, 'og:image')).toBe('https://jeu.example/icons/invitation.jpg');
    expect([meta(html, 'og:image:width'), meta(html, 'og:image:height')]).toEqual(['1200', '630']);
    expect(meta(html, 'og:locale')).toBe('fr_FR');
    expect(meta(html, 'twitter:card')).toBe('summary_large_image');
    expect(html).toContain('<title>Rejoignez la table KRTL sur ZapZap</title>');
  });

  it('reste la page du jeu : un humain y joue comme avant', async () => {
    const html = await page('/j/KRTL');
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('type="module"');
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html.match(/name="description"/g)).toHaveLength(1);
  });

  it('parle la langue de celui qui invite', async () => {
    const html = await page('/j/KRTL?l=nl');
    expect(meta(html, 'og:locale')).toBe('nl_NL');
    expect(meta(html, 'og:title')).toBe('Schuif aan bij tafel KRTL op ZapZap');
    // Le robot relit l'adresse canonique : sans la langue, il reviendrait au français.
    expect(meta(html, 'og:url')).toBe('https://jeu.example/j/KRTL?l=nl');
    expect(meta(await page('/j/KRTL?l=constructor'), 'og:locale')).toBe('fr_FR');
    expect(meta(await page('/j/KRTL?l=nl&l=de'), 'og:locale')).toBe('fr_FR');
  });

  it('reste neutre quand le code ne mène à aucune chaise', async () => {
    for (const code of ['ZZZZ', 'JEYS', 'PLEX', 'FXRT']) {
      const html = await page(`/j/${code}`);
      expect(meta(html, 'og:title')).toBe('ZapZap, le jeu de cartes où le plus bas gagne');
      expect(meta(html, 'og:url')).toBe('https://jeu.example/');
      expect(html).not.toContain(code);
    }
  });

  it('ne laisse rien passer de l’adresse, ni aucun nom', async () => {
    const html = await page(`/j/${encodeURIComponent('"><script>alert(1)</script>')}?l=${encodeURIComponent('"><b>')}`);
    expect(html).not.toContain('alert(1)');
    expect(html).not.toContain('"><b>');
    expect(await page('/j/KRTL')).not.toContain('Camille');
  });

  it('échappe aussi ce qui vient de la configuration', async () => {
    const app = express();
    app.use(inviteRoutes(() => rooms, { dist, publicUrl: 'https://jeu.example/"$&<x>' }));
    const odd = createServer(app);
    await new Promise<void>((ready) => odd.listen(0, ready));
    const html = await (await fetch(`http://localhost:${(odd.address() as AddressInfo).port}/j/KRTL`)).text();
    await new Promise((done) => odd.close(done));
    expect(meta(html, 'og:url')).toBe('https://jeu.example/&quot;$&amp;&lt;x&gt;/j/KRTL');
  });

  it('s’efface si le client n’est pas compilé', async () => {
    rmSync(join(dist, 'index.html'));
    expect(await page('/j/KRTL')).toBe('suite');
  });
});
