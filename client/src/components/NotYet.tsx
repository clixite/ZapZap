import { useLocale, useT } from '../i18n';
import { dayAndTime } from '../i18n/dayAndTime';

/** Sous un geste qui attend, sur un appareil entré par un code : dès quand il sera possible ici. */
export function NotYet({ until, id }: { until: number; id?: string }) {
  const t = useT();
  const locale = useLocale();
  return (
    <p id={id} className="text-sm text-paper-100">
      {t.devices.from(dayAndTime(until, locale))}
    </p>
  );
}

/** Pourquoi, et où les faire tout de suite. Une fois par écran, quel que soit le nombre de gestes. */
export function WhyNotYet({ until }: { until: number }) {
  const t = useT();
  const locale = useLocale();
  return <p className="text-sm text-paper-100">{t.devices.notYet(dayAndTime(until, locale))}</p>;
}
