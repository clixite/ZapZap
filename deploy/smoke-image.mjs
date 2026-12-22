/**
 * Dernière étape de la construction : l'image sait-elle démarrer ?
 *
 * Le déploiement remplace le conteneur dès que la construction réussit. Une
 * dépendance manquante ou une erreur au chargement se découvrait donc une fois
 * l'ancienne version arrêtée. Ici, elle fait échouer la construction, et
 * l'ancien conteneur continue de servir.
 *
 * La base est un vrai fichier, jeté ensuite : c'est ainsi qu'on vérifie aussi
 * que le module natif de SQLite est là et qu'il écrit.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 3999;
const dir = mkdtempSync(join(tmpdir(), 'zapzap-'));
const child = spawn(process.execPath, ['server/dist/index.js'], {
  env: {
    ...process.env,
    PORT: String(PORT),
    DB_PATH: join(dir, 'zapzap.db'),
    NEW_DATABASE: '1',
    JWT_SECRET: 'construction',
    BACKUP_DAILY: '0',
  },
  stdio: 'inherit',
});
const exited = new Promise((resolve) => child.once('exit', resolve));

let health = null;
for (let i = 0; i < 60 && !health?.ok && child.exitCode === null; i++) {
  await new Promise((resolve) => setTimeout(resolve, 250));
  health = await fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.json(), () => null);
}
const page = await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.text(), () => '');
child.kill('SIGTERM');
const code = await exited;
rmSync(dir, { recursive: true, force: true });

const problem = !health?.ok
  ? 'le serveur ne démarre pas'
  : !page.includes('assets/index-')
    ? 'le client compilé n’est pas servi'
    : code !== 0
      ? `l’arrêt n’est pas propre (code ${code})`
      : null;
if (problem) {
  console.error(`✗ Image refusée : ${problem}.`);
  process.exit(1);
}
console.log(`✓ L’image démarre : ${health.version}`);
