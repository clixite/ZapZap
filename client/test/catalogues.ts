import type { Messages } from '../src/i18n';
import { cs } from '../src/i18n/locales/cs';
import { da } from '../src/i18n/locales/da';
import { de } from '../src/i18n/locales/de';
import { en } from '../src/i18n/locales/en';
import { es } from '../src/i18n/locales/es';
import { fi } from '../src/i18n/locales/fi';
import { fr } from '../src/i18n/locales/fr';
import { it } from '../src/i18n/locales/it';
import { nl } from '../src/i18n/locales/nl';
import { pl } from '../src/i18n/locales/pl';
import { pt } from '../src/i18n/locales/pt';
import { ro } from '../src/i18n/locales/ro';
import { sv } from '../src/i18n/locales/sv';

/** Toutes les langues, chargées d'un bloc : l'application, elle, les charge à la demande. */
export const CATALOGUES = { cs, da, de, en, es, fi, fr, it, nl, pl, pt, ro, sv } satisfies Record<string, Messages>;
