import { isLocale, type Locale } from './types';

/**
 * Les adresses que les moteurs de recherche connaissent : l'accueil et les
 * règles, une fois par langue. Les autres écrans n'en ont qu'une, la même pour
 * tous — personne ne les cherche.
 */
const RULES: Record<Locale, string> = {
  cs: 'pravidla',
  da: 'regler',
  de: 'regeln',
  en: 'rules',
  es: 'reglas',
  fi: 'saannot',
  fr: 'regles',
  it: 'regole',
  nl: 'spelregels',
  pl: 'zasady',
  pt: 'regras',
  ro: 'reguli',
  sv: 'regler',
};

export const rulesPath = (lang: Locale): string => `/${lang}/${RULES[lang]}`;

/** Ce qu'une adresse par langue montre, ou `null` si ce n'en est pas une. */
export function pageAt(pathname: string): { lang: Locale; page: 'home' | 'rules' } | null {
  const path = pathname.toLowerCase().replace(/\/$/, '');
  const lang = path.slice(1, 3);
  if (!isLocale(lang)) return null;
  if (path === `/${lang}`) return { lang, page: 'home' };
  return path === rulesPath(lang) ? { lang, page: 'rules' } : null;
}
