/**
 * Aucune faille connue, élevée ou critique, dans ce qui part en production.
 *
 * C'est `npm audit --omit=dev --audit-level=high`, avec la seule chose que npm
 * ne sait pas faire : admettre un avis précis, pour une raison écrite et jusqu'à
 * une date. Sans cela, le premier avis sans conséquence rend le contrôle rouge
 * pour des semaines, on apprend à passer outre, et le suivant — le vrai — passe
 * avec lui.
 *
 * Une exception vise un avis, jamais un paquet : une nouvelle faille du même
 * paquet arrête la CI. Passé sa date, elle l'arrête aussi.
 *
 * Usage :
 *   npm run audit:prod
 */

import { spawnSync } from 'node:child_process';

const EXCEPTIONS = {
  'GHSA-x8j4-g9rr-8j87': {
    until: '2027-03-31',
    why:
      'react-router 6, sans correctif avant la version 7 : une adresse faite de milliers de barres ' +
      'obliques fige l’onglet de celui qui l’ouvre (0,1 s à 16 000, 0,7 s à 60 000). ' +
      'Rien n’atteint le serveur ni les autres joueurs. Se règle en montant react-router-dom en 7.',
  },
};

const BLOCKING = new Set(['high', 'critical']);

// `npm audit` sort en erreur dès qu'il trouve quelque chose : c'est son rapport
// qui fait foi, pas son code de retour.
const run = spawnSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  report = {};
}
if (!report.vulnerabilities) {
  // Registre injoignable : « je n'ai pas pu vérifier » ne vaut pas « rien à signaler ».
  console.error('✗ npm audit n’a pas rendu de rapport :', report.message ?? run.stderr ?? run.error);
  process.exit(1);
}

const advisories = new Map();
for (const { name, via } of Object.values(report.vulnerabilities)) {
  for (const advisory of via) {
    if (typeof advisory === 'string' || !BLOCKING.has(advisory.severity)) continue;
    advisories.set(advisory.url.split('/').pop(), { name, ...advisory });
  }
}

const today = new Date().toISOString().slice(0, 10);
let failed = false;
for (const [id, { name, severity, title, url }] of advisories) {
  const exception = EXCEPTIONS[id];
  if (exception && today <= exception.until) {
    console.log(`· ${name} — ${id} admis jusqu’au ${exception.until}\n    ${exception.why}`);
    continue;
  }
  failed = true;
  console.error(`✗ ${name} (${severity}) — ${title}\n    ${url}`);
  if (exception) console.error(`    exception expirée le ${exception.until} : à corriger, ou à justifier de nouveau`);
}
for (const id of Object.keys(EXCEPTIONS)) {
  if (!advisories.has(id)) console.log(`· ${id} ne concerne plus rien : son exception peut être retirée`);
}

if (failed) process.exit(1);
console.log('✓ Aucune faille élevée ou critique en production, hors exceptions ci-dessus.');
