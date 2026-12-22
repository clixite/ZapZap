/**
 * La politique de sécurité laisse-t-elle vivre tout le jeu ?
 *
 * Une CSP trop stricte ne casse pas à la compilation, ni dans un test : elle
 * casse chez le joueur, sur l'écran qu'on n'a pas ouvert, et parfois sans rien
 * afficher — une police qui ne vient pas, un son qui ne part pas. Ce script
 * ouvre donc tous les écrans, joue une partie entière jusqu'au partage du
 * résultat, et relève chaque refus que le navigateur prononce.
 *
 * Il vérifie aussi que chaque chose surveillée a **vraiment eu lieu** : zéro
 * violation sur une page où le son n'a jamais été demandé ne prouverait rien.
 * Et il commence par en provoquer une, pour s'assurer que l'alarme sonne.
 *
 * Usage — le joueur se met en pause, et les robots mènent la partie à sa fin :
 *   PORT=3111 DB_PATH=:memory: BOT_DELAY_MS=20 SCORING_AUTO_ADVANCE_MS=500 npx tsx server/src/index.ts
 *   BASE_URL=http://localhost:3111 node scripts/csp-check.mjs
 *   BROWSER=webkit BASE_URL=… node scripts/csp-check.mjs   # ou firefox
 *
 * Pas de capture d'écran ici : Playwright pose une feuille de style en ligne
 * pour les prendre, que la politique refuse — à raison.
 */

import { readFileSync } from 'node:fs';
import * as playwright from 'playwright';
import { launchBrowser } from './browser.mjs';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3111';
const ENGINE = process.env.BROWSER ?? 'chromium';
const GAME_MS = 8 * 60_000;

let failures = 0;
function check(condition, description) {
  if (!condition) failures += 1;
  console.log(`  ${condition ? '✓' : '✗'} ${description}`);
}

const browser = ENGINE === 'chromium' ? await launchBrowser() : await playwright[ENGINE].launch();
const context = await browser.newContext({
  baseURL: BASE_URL,
  locale: 'fr-BE',
  viewport: { width: 390, height: 844 },
  acceptDownloads: true,
});

/** Tout refus, d'où qu'il vienne : l'événement du document, et la console. */
const violations = [];
await context.exposeBinding('__violation', (_source, detail) => violations.push(detail));
await context.addInitScript(() => {
  if (localStorage.getItem('zapzap.locale') === null) localStorage.setItem('zapzap.locale', 'fr');
  document.addEventListener('securitypolicyviolation', (e) =>
    window.__violation(`${e.effectiveDirective} — ${e.blockedURI || 'en ligne'} (${location.pathname})`),
  );
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => {
  if (/content.security.policy|refused to/i.test(message.text())) violations.push(`console — ${message.text()}`);
});

const loaded = new Map();
page.on('response', (response) => loaded.set(new URL(response.url()).pathname, response.status()));
let realtime = '';
page.on('websocket', (socket) => {
  socket.on('framereceived', () => (realtime = socket.url()));
});

const button = (name) => page.getByRole('button', { name });
const shown = (locator) => locator.first().isVisible().catch(() => false);
const tap = (locator) => locator.first().click({ timeout: 2_000 }).catch(() => {});

console.log(`▸ ${ENGINE} — ${BASE_URL}`);

/* -- L'alarme sonne-t-elle ? ---------------------------------------- */
const response = await page.goto('/');
check(Boolean(response.headers()['content-security-policy']), 'la page porte une politique');
const ran = await page.evaluate(() => {
  const script = document.createElement('script');
  script.textContent = 'window.__enLigne = true';
  document.head.append(script);
  return window.__enLigne === true;
});
await page.waitForTimeout(300);
check(!ran && violations.length > 0, 'un script en ligne est refusé, et le refus est vu');
violations.length = 0;

/* -- Compte, langue, photo ------------------------------------------ */
await page.getByLabel('Votre pseudo').fill('Témoin');
await button('C’est parti').click();
await button(/Jouer maintenant/).waitFor({ timeout: 30_000 });

await page.goto('/profil');
await button(/Langue/).click();
await page.locator('[data-locale="nl"]').click();
await page.waitForFunction(() => document.documentElement.lang === 'nl', null, { timeout: 10_000 });
await button(/Taal/).click();
await page.locator('[data-locale="fr"]').click();
await page.waitForFunction(() => document.documentElement.lang === 'fr', null, { timeout: 10_000 });
check(true, 'une langue se charge à la demande');

await page.locator('input[type="file"]').setInputFiles({
  name: 'photo.png',
  mimeType: 'image/png',
  buffer: readFileSync(new URL('../client/public/icons/icon-192.png', import.meta.url)),
});
const photo = page.locator('button img').first();
await photo.waitFor({ timeout: 10_000 }).catch(() => {});
check(await photo.evaluate((img) => img.naturalWidth > 0).catch(() => false), 'la photo se recadre, part et s’affiche');

/* -- Les autres écrans ----------------------------------------------- */
for (const path of ['/regles', '/historique', '/verify?t=essai', '/j/ZZZZ', '/adresse-inconnue', '/']) {
  await page.goto(path);
  await page.waitForTimeout(700);
}

/* -- Installation : service worker, manifeste, polices ---------------- */
const installed = await page.evaluate(async () => {
  if (!('serviceWorker' in navigator)) return null;
  const ready = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 10_000))]);
  return ready ? { state: ready.active?.state, caches: await caches.keys() } : false;
});
check(installed?.caches?.some((name) => name.includes('precache')), 'le service worker s’installe et précharge');
if (ENGINE === 'chromium') {
  const devtools = await context.newCDPSession(page);
  const manifest = await devtools.send('Page.getAppManifest');
  check(manifest.url.endsWith('/manifest.webmanifest') && manifest.errors.length === 0, 'le manifeste est lu sans erreur');
}
check(
  await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].some((font) => font.family.includes('Outfit') && font.status === 'loaded');
  }),
  'la police du jeu est chargée',
);

/* -- Une partie entière ------------------------------------------------ */
await button(/Créer une table/).click();
await page.waitForURL(/\/salon\//, { timeout: 30_000 });
for (let i = 0; i < 3; i++) {
  await tap(button('+ Ajouter un robot'));
  await page.waitForTimeout(250);
}
await button('Commencer').click();
await page.waitForURL(/\/table\//, { timeout: 30_000 });
await page.waitForTimeout(1_000);
await tap(button('Passer'));
check(
  await page
    .locator('[data-card]')
    .first()
    .waitFor({ timeout: 20_000 })
    .then(() => page.locator('[style]').count())
    .then((n) => n > 0),
  'le tapis se dessine, styles posés par React compris',
);

// Seul face à des robots, personne ne joue à notre place : le minuteur de tour ne
// court que si un autre humain attend. En pause, un robot tient le siège.
await button('Menu de la partie').click();
await button(/Faire une pause/).click();

const started = Date.now();
while (!page.url().includes('/fin/') && Date.now() - started < GAME_MS) {
  if (await shown(button(/Manche suivante|Voir le résultat/))) await tap(button(/Manche suivante|Voir le résultat/));
  await page.waitForTimeout(250);
}
check(page.url().includes('/fin/'), 'la partie va jusqu’à son terme');
check(/^wss?:/.test(realtime), `le temps réel passe par WebSocket (${realtime.split('?')[0]})`);
check(loaded.get('/sounds/launch.mp3') === 200 && loaded.get('/sounds/zapzap.mp3') === 200, 'les sons sont chargés');

/* -- L'image de résultat ----------------------------------------------- */
const download = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
await tap(button(/Partager le résultat/));
const file = await download;
const bytes = file ? readFileSync(await file.path()) : Buffer.alloc(0);
check(bytes.subarray(1, 4).toString() === 'PNG', `l’image du résultat est produite (${bytes.length} octets)`);

/* -- Bilan --------------------------------------------------------------- */
await page.waitForTimeout(500);
check(errors.length === 0, `aucune erreur JavaScript${errors.length ? ` — ${errors.join(' | ')}` : ''}`);
check(violations.length === 0, 'aucun refus de la politique de sécurité');
for (const violation of new Set(violations)) console.log(`    ${violation}`);
await browser.close();
process.exit(failures > 0 ? 1 : 0);
