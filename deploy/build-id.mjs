/**
 * L'estampille de version : « 0.8.0 · 11/08 08:06 · 8ec7252 ».
 *
 * Écrite une seule fois, à la construction de l'image, et partagée par le
 * client (affichée sur l'accueil) et par le serveur (rendue par /api/health).
 * La date dit quand, l'empreinte dit quoi : sans elle, savoir quel code tourne
 * demandait de rapprocher des heures.
 *
 * L'empreinte vient de GIT_COMMIT si l'appelant la connaît, sinon des fichiers
 * de .git que .dockerignore laisse passer. Le déployeur du VPS n'est pas dans ce
 * dépôt : on ne peut pas compter sur lui pour transmettre quoi que ce soit.
 * Introuvable, on s'en passe : une version sans empreinte vaut mieux qu'une
 * construction qui échoue.
 */

import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);

function read(path) {
  try {
    return readFileSync(new URL(path, root), 'utf8').trim();
  } catch {
    return '';
  }
}

function commitFromGit() {
  const head = read('.git/HEAD');
  const ref = /^ref: (.+)$/.exec(head)?.[1];
  if (!ref) return head;
  const packed = read('.git/packed-refs')
    .split('\n')
    .find((line) => line.endsWith(` ${ref}`));
  return read(`.git/${ref}`) || (packed?.split(' ')[0] ?? '');
}

const { version } = JSON.parse(read('package.json'));
const commit = (process.env.GIT_COMMIT || commitFromGit()).slice(0, 7);
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const date = `${pad(now.getDate())}/${pad(now.getMonth() + 1)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

process.stdout.write([version, date, ...(/^[0-9a-f]{7}$/.test(commit) ? [commit] : [])].join(' · '));
