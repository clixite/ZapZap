/**
 * Dessine l'image de l'aperçu d'un lien d'invitation, 1200×630.
 *
 * Même parti que `icons.mjs` : elle se dessine dans un vrai navigateur, avec la
 * palette, la police et les cartes du jeu, et se régénère quand elles changent.
 *
 * Sans un mot en dehors du nom : la même image sert treize langues, et le texte
 * de l'aperçu, lui, est traduit. Le nom et le cœur de la main tiennent dans le
 * carré central — les messageries à petite vignette ne gardent que lui.
 *
 * En JPEG : WhatsApp ignore une image trop lourde, et ces dégradés pèsent
 * plusieurs fois plus en PNG.
 *
 * Usage : node scripts/invitation.mjs
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { chromium } from 'playwright';

const PRESET_CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const launchOptions = existsSync(PRESET_CHROME) ? { executablePath: PRESET_CHROME } : {};

const OUT = new URL('../client/public/icons/invitation.jpg', import.meta.url).pathname;
const font = readFileSync(new URL('../client/public/fonts/outfit-latin.woff2', import.meta.url)).toString('base64');

const RED = '#c0343f';
const BLACK = '#1c1b26';
const BOLT =
  'M13.6 1.5 4.2 13.4a.6.6 0 0 0 .47.98h5.1l-1.4 8.1a.6.6 0 0 0 1.07.46l9.4-11.9a.6.6 0 0 0-.47-.98h-5.1l1.4-8.1a.6.6 0 0 0-1.07-.46Z';
/** Les familles en tracé : un glyphe changerait de dessin avec la police du système. */
const SUITS = {
  heart: 'M12 21C5 15.5 2 12 2 8.2 2 5.2 4.3 3 7.1 3 9.2 3 11 4.2 12 6c1-1.8 2.8-3 4.9-3C19.7 3 22 5.2 22 8.2c0 3.8-3 7.3-10 12.8Z',
  spade: 'M12 2c1.5 3.5 9 7.3 9 12.2 0 2.6-1.9 4.3-4.2 4.3-1.5 0-2.8-.7-3.6-1.9.1 2 .8 3.7 2.1 5.4H8.7c1.3-1.7 2-3.4 2.1-5.4-.8 1.2-2.1 1.9-3.6 1.9C4.9 18.5 3 16.8 3 14.2 3 9.3 10.5 5.5 12 2Z',
  diamond: 'M12 2 20 12 12 22 4 12Z',
};
const suit = (name, size, colour) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24"><path fill="${colour}" d="${SUITS[name]}"/></svg>`;

/** Une main faible, puisque c'est elle qui gagne. */
const HAND = [
  { rank: 'A', name: 'heart', colour: RED },
  { rank: '2', name: 'spade', colour: BLACK },
  { back: true },
  { rank: 'A', name: 'spade', colour: BLACK },
  { rank: '2', name: 'diamond', colour: RED },
];

const card = (c, i) => {
  const step = i - (HAND.length - 1) / 2;
  const place = `transform:translateX(${step * 98}px) translateY(${step * step * 12}px) rotate(${step * 9}deg)`;
  if (c.back) {
    return `<div class="card back" style="${place}"><svg width="112" height="112" viewBox="0 0 24 24"><path fill="url(#bolt)" d="${BOLT}"/></svg></div>`;
  }
  const corner = `<b>${c.rank}</b>${suit(c.name, 30, c.colour)}`;
  return `<div class="card" style="${place};color:${c.colour}"><i>${corner}</i>${suit(c.name, 84, c.colour)}<i class="low">${corner}</i></div>`;
};

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  @font-face{font-family:Outfit;font-weight:100 900;src:url(data:font/woff2;base64,${font}) format('woff2')}
  *{box-sizing:border-box;margin:0}
  body{width:1200px;height:630px;overflow:hidden;position:relative;font-family:Outfit;color:#fbfcff;
    background:radial-gradient(ellipse 70% 90% at 50% 46%,#4b3bb0 0%,#392c8a 26%,#1c1547 62%,#110c2e 100%)}
  h1{position:absolute;top:44px;width:100%;text-align:center;font-size:148px;line-height:1;font-weight:700;letter-spacing:-.03em}
  h1 span{color:#3fd9f5}
  .hand{position:absolute;left:510px;top:252px}
  .card{position:absolute;width:180px;height:262px;border-radius:18px;background:#fbfcff;transform-origin:50% 100%;
    display:grid;place-items:center;box-shadow:0 14px 34px rgb(8 5 28/.5),0 0 0 1px rgb(8 5 28/.14)}
  .card i{position:absolute;top:12px;left:13px;display:grid;justify-items:center;gap:2px;font-style:normal}
  .card b{font-size:42px;line-height:1;font-weight:700}
  .card .low{top:auto;left:auto;right:13px;bottom:12px;transform:rotate(180deg)}
  .back{background:linear-gradient(160deg,#392c8a,#1c1547);box-shadow:0 14px 34px rgb(8 5 28/.5),inset 0 0 0 7px #fbfcff,inset 0 0 0 9px #3fd9f5}
</style></head><body>
  <svg width="0" height="0" style="position:absolute"><defs><linearGradient id="bolt" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#3fd9f5"/><stop offset="100%" stop-color="#ffd34d"/></linearGradient></defs></svg>
  <h1>Zap<span>Zap</span></h1>
  <div class="hand">${HAND.map(card).join('')}</div>
</body></html>`;

const browser = await chromium.launch(launchOptions);
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: OUT, type: 'jpeg', quality: 88 });
await browser.close();
console.log(`invitation.jpg — 1200×630, ${Math.round(statSync(OUT).size / 1024)} Ko`);
