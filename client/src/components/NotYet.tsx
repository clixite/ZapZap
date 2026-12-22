import { useLocale, useT } from '../i18n';

const MINUTE_MS = 60_000;

/** Pourquoi ce geste attend, sur un appareil entré par un code, où le faire tout de suite, et dès quand ici. */
export function NotYet({ until, id }: { until: number; id?: string }) {
  const t = useT();
  const locale = useLocale();
  // À la minute d'après : la date affichée doit être tenue.
  const when = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(
    Math.ceil(until / MINUTE_MS) * MINUTE_MS,
  );
  return (
    <p id={id} className="text-sm text-paper-100">
      {t.devices.notYet(when)}
    </p>
  );
}
