import { useLocale, useT } from '../i18n';
import { dayAndTime } from '../i18n/dayAndTime';

/** Pourquoi ce geste attend, sur un appareil entré par un code, où le faire tout de suite, et dès quand ici. */
export function NotYet({ until, id }: { until: number; id?: string }) {
  const t = useT();
  const locale = useLocale();
  return (
    <p id={id} className="text-sm text-paper-100">
      {t.devices.notYet(dayAndTime(until, locale))}
    </p>
  );
}
