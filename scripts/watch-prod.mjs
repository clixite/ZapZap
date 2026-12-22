/**
 * La production répond-elle, vue de l'extérieur ?
 *
 * Lancé par .github/workflows/surveillance.yml. Échouer suffit : GitHub prévient.
 * Lit une adresse, n'écrit rien, n'a besoin d'aucun secret.
 *
 *   node scripts/watch-prod.mjs
 */

import { request } from 'node:https';

const HEALTH_URL = process.env.HEALTH_URL ?? 'https://zapzap.clixite-prod.cloud/api/health';
/**
 * Une mise en ligne coupe quelques secondes, et un retour automatique jusqu'à une
 * minute et demie. On ne sonne qu'après trois minutes sans une seule bonne réponse.
 */
const TRIES = 5;
const PAUSE_MS = Number(process.env.WATCH_PAUSE_MS ?? 45_000);
const TIMEOUT_MS = Number(process.env.WATCH_TIMEOUT_MS ?? 10_000);
/** Traefik renouvelle à trente jours : à quatorze, c'est qu'il n'y arrive plus. */
const CERT_DAYS = 14;

function read() {
  return new Promise((resolve, reject) => {
    const req = request(HEALTH_URL, { agent: false, signal: AbortSignal.timeout(TIMEOUT_MS) }, (res) => {
      const daysLeft = (Date.parse(res.socket.getPeerCertificate().valid_to) - Date.now()) / 86_400_000;
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body, daysLeft }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Ce qui ne va pas, en une phrase ; vide si tout va bien. */
async function problem() {
  let answer;
  try {
    answer = await read();
  } catch (error) {
    return error.name === 'AbortError' || error.name === 'TimeoutError'
      ? `pas de réponse en ${TIMEOUT_MS / 1000} s`
      : `injoignable (${error.code ?? error.message})`;
  }
  if (answer.status !== 200) return `code ${answer.status}`;
  let concerns;
  try {
    ({ concerns } = JSON.parse(answer.body));
  } catch {
    // Pas du JSON : `concerns` reste absent, et c'est dit juste après.
  }
  if (!Array.isArray(concerns)) return 'réponse illisible : est-ce bien ZapZap qui répond ?';
  if (concerns.length > 0) return `le serveur signale ${JSON.stringify(concerns)}`;
  // Une date illisible compte comme un problème, pas comme un certificat éternel.
  if (!(answer.daysLeft >= CERT_DAYS)) return `le certificat expire dans ${Math.floor(answer.daysLeft)} jours`;
  return '';
}

for (let attempt = 1; ; attempt++) {
  const found = await problem();
  if (!found) {
    console.log(`✓ ${HEALTH_URL} répond, rien à signaler.`);
    break;
  }
  console.log(`  essai ${attempt}/${TRIES} : ${found}`);
  if (attempt === TRIES) {
    // « ::error:: » affiche la raison en tête de la page du workflow.
    console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : '✗ '}${found}. Que faire : deploy/INCIDENT.md`);
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
}
