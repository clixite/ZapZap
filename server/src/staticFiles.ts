import { join } from 'node:path';
import express, { type Express, type Response } from 'express';

/**
 * Le client compilé, et combien de temps chacun de ses fichiers reste vrai.
 *
 *  - `/assets` porte l'empreinte du contenu dans le nom : un an, sans jamais
 *    redemander. C'est ce qui rend gratuites les ouvertures suivantes, y
 *    compris dans les navigateurs de messagerie où le service worker n'existe
 *    pas.
 *  - `/fonts`, `/icons`, `/sounds` ne changent presque jamais, mais leur nom ne
 *    le dirait pas : une semaine.
 *  - tout le reste — index.html, sw.js, le manifeste, la version — décide de
 *    **quelle** version tourne. `no-cache` : conservé, mais jamais servi sans
 *    revérifier, ce qui coûte un 304. Un de ces fichiers resté en cache, et un
 *    joueur garde l'ancienne application après une mise en ligne.
 */
const YEAR = 'public, max-age=31536000, immutable';
const WEEK = 'public, max-age=604800';
const REVALIDATE = 'no-cache';

const setCache = (value: string) => (res: Response) => void res.setHeader('Cache-Control', value);

/**
 * Ce qui ressemble à un fichier et n'est pas là.
 *
 * Répondre l'application à la place — la réponse de toujours pour une adresse
 * inconnue — donnait du HTML en 200 à qui demandait un module JavaScript. Un
 * client resté sur la version d'avant un déploiement n'avait plus qu'un écran
 * vide, et son service worker rangeait ce HTML sous le nom du module pour
 * quatre-vingt-dix jours. Un 404 se voit, se réessaie, et ne se garde pas.
 *
 * Aucune route de l'application ne finit par l'une de ces extensions.
 */
const FILE =
  /^\/assets\/|\.(?:avif|css|gif|html|ico|jpe?g|js|json|map|mjs|mp3|ogg|png|svg|txt|wasm|wav|webmanifest|webp|woff2?|xml)$/i;

export function serveClient(app: Express, dist: string): void {
  // Ni index ni redirection implicites : l'index a sa route, plus bas.
  const files = (path: string, cache: string) =>
    express.static(join(dist, path), { index: false, redirect: false, setHeaders: setCache(cache) });

  app.use('/assets', files('assets', YEAR));
  for (const folder of ['fonts', 'icons', 'sounds']) app.use(`/${folder}`, files(folder, WEEK));
  app.use(files('', REVALIDATE));

  app.get(/^(?!\/api|\/socket\.io).*/, (req, res) => {
    if (FILE.test(req.path)) {
      res.status(404).set('Cache-Control', 'no-store').type('txt').send('Introuvable');
      return;
    }
    setCache(REVALIDATE)(res);
    res.sendFile(join(dist, 'index.html'));
  });
}
