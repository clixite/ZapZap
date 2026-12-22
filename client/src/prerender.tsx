import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { DEFAULT_VARIANTS } from '@zapzap/shared';
import { LOCALES, setLocale, t, type Locale } from './i18n';
import { rulesPath } from './i18n/addresses';
import { Rules } from './screens/Rules';

/**
 * Les règles, rendues à la compilation dans chaque langue.
 *
 * C'est l'écran même du jeu, pas une copie : ce qu'on lit sans script est ce que
 * l'application affichera en démarrant. Le serveur les insère dans la page (voir
 * server/src/sitePages.ts) ; ce module n'entre jamais dans le paquet du joueur.
 */
export interface RulesPage {
  path: string;
  title: string;
  description: string;
  body: string;
}

export async function rulesPages(): Promise<Record<Locale, RulesPage>> {
  const pages = {} as Record<Locale, RulesPage>;
  for (const lang of LOCALES) {
    await setLocale(lang, false);
    const { title, subtitle, sections } = t().rules;
    const path = rulesPath(lang);
    pages[lang] = {
      path,
      title: `${title} — ZapZap`,
      description: `${subtitle} ${sections(DEFAULT_VARIANTS)[0].body[0].replace(/\*\*/g, '')}`,
      body: renderToStaticMarkup(
        <StaticRouter location={path}>
          <main className="h-full">
            <Rules />
          </main>
        </StaticRouter>,
      ),
    };
  }
  return pages;
}
