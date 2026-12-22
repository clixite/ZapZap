import type { Locale } from './index';

const MINUTE_MS = 60_000;

/**
 * « 29 décembre à 20:11 », pour ce qui n'est possible qu'à partir de là.
 *
 * À la minute d'après : la date affichée doit être tenue. L'année ne se dit que
 * si ce n'est pas celle en cours : dans un an, on retombe sur le même jour.
 */
export function dayAndTime(at: number, locale: Locale): string {
  const minute = new Date(Math.ceil(at / MINUTE_MS) * MINUTE_MS);
  const thisYear = minute.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    ...(!thisYear && { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  }).format(minute);
}
