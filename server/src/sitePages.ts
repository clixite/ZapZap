import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import express, { type Router } from 'express';
import { LANGUAGES, WORDS, homeOf, withHead, type Page } from './pageHead';

/**
 * Ce que le jeu montre aux moteurs de recherche — et rien d'autre.
 *
 * Deux pages par langue, l'accueil et les règles, chacune à son adresse, avec
 * son titre et ses sœurs traduites. Les règles arrivent déjà écrites dans la
 * page : elles se lisent sans exécuter une ligne de script. Tout le reste —
 * salons, tables, invitations, profils — n'est lisible que par ceux qui y sont,
 * et `noindex` le dit (voir `staticFiles.ts`).
 */

interface RulesPage {
  path: string;
  title: string;
  description: string;
  body: string;
}

/** Les règles, écrites par la compilation du client (client/src/prerender.tsx). */
function rulesOf(dist: string): Record<string, RulesPage> {
  try {
    return JSON.parse(readFileSync(join(dist, 'pages.json'), 'utf8')) as Record<string, RulesPage>;
  } catch {
    // Client compilé avant que ce fichier n'existe : l'accueil suffit.
    return {};
  }
}

export function sitePages(dist: string, publicUrl: string): Router {
  const router = express.Router();
  const site = publicUrl.replace(/\/+$/, '');
  const rules = rulesOf(dist);
  const homes = { ...Object.fromEntries(LANGUAGES.map((lang) => [lang, homeOf(lang)])), 'x-default': '/' };
  const allRules = Object.fromEntries(Object.entries(rules).map(([lang, page]) => [lang, page.path]));
  // Une langue qu'on ne parle pas lit les règles en anglais, comme l'application.
  if (allRules.en) allRules['x-default'] = allRules.en;

  const serve = (paths: string[], lang: string, page: Omit<Page, 'lang'>) =>
    router.get(paths, (_req, res, next) => {
      // Relue à chaque fois : gardée d'avant une mise en ligne, elle nommerait
      // des fichiers qui n'existent plus.
      readFile(join(dist, 'index.html'), 'utf8')
        .then((html) => void res.set('Cache-Control', 'no-cache').type('html').send(withHead(html, site, { lang, ...page })))
        .catch(next);
    });

  for (const lang of LANGUAGES) {
    const { title, description } = WORDS[lang];
    serve(lang === 'fr' ? ['/', '/fr'] : [homeOf(lang)], lang, { title, description, path: homeOf(lang), siblings: homes });
  }
  for (const [lang, { path, ...page }] of Object.entries(rules)) {
    // `/regles` est l'ancienne adresse, encore dans les favoris et les vieux clients.
    serve(lang === 'fr' ? [path, '/regles'] : [path], lang, { ...page, path, siblings: allRules });
  }

  /*
   * Rien n'est interdit de lecture hormis l'API : une page défendue ici ne
   * serait pas lue, donc son `noindex` non plus, et un lien d'invitation publié
   * quelque part finirait dans les résultats sans titre ni texte.
   */
  router.get('/robots.txt', (_req, res) => {
    res
      .set('Cache-Control', 'no-cache')
      .type('txt')
      .send(`User-agent: *\nDisallow: /api/\n\nSitemap: ${site}/sitemap.xml\n`);
  });

  const entries = [homes, allRules].flatMap((family) => {
    const links = Object.entries(family)
      .map(([lang, path]) => `    <xhtml:link rel="alternate" hreflang="${lang}" href="${site}${path}"/>`)
      .join('\n');
    return [...new Set(Object.values(family))].map((path) => `  <url>\n    <loc>${site}${path}</loc>\n${links}\n  </url>`);
  });
  router.get('/sitemap.xml', (_req, res) => {
    res
      .set('Cache-Control', 'no-cache')
      .type('application/xml')
      .send(
        '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' +
          `${entries.join('\n')}\n</urlset>\n`,
      );
  });

  return router;
}
