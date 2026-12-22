import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * L'estampille de l'image, écrite à la construction (voir deploy/Dockerfile).
 *
 * C'est la même que celle affichée sur l'accueil : le client et le serveur
 * viennent d'une seule image, les lire tous les deux dit si l'appareil d'un
 * joueur est resté sur une version en cache. Hors d'une image, il n'y en a pas.
 */
const file = resolve(dirname(fileURLToPath(import.meta.url)), '../../BUILD_ID');

export const buildId = existsSync(file) ? readFileSync(file, 'utf8').trim() : 'dev';

/** L'empreinte du commit, si la construction a pu la lire. */
export const commit = / · ([0-9a-f]{7,40})$/.exec(buildId)?.[1] ?? null;
