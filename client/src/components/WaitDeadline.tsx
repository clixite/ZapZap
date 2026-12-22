import { useLocale, useT } from '../i18n';

/**
 * Jusqu'à quand la table attend, dans une partie « chacun son heure ».
 *
 * Une heure et non un compte à rebours : il reste des heures, et une ligne qui
 * change toute seule attirerait l'œil pour rien. Le jour suffit à lever le
 * doute, l'échéance est à vingt-quatre heures au plus.
 */
export function WaitDeadline({ at, pseudo }: { at: number; pseudo: string | null }) {
  const t = useT();
  const locale = useLocale();
  const when = new Intl.DateTimeFormat(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(at);
  return (
    <p className={`text-center text-[11px] leading-tight ${pseudo === null ? 'text-paper-100' : 'text-paper-300'}`}>
      {pseudo === null ? t.table.playBefore(when) : t.table.hasUntil(pseudo, when)}
    </p>
  );
}
