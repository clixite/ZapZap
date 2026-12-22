import { useCodeWatch } from '../accountCode';
import { useT } from '../i18n';

/** « Un code a servi » — chez celui qui l'avait affiché, jusqu'à ce qu'il l'ait lu. */
export function CodeUsed() {
  const t = useT();
  const { used, dismiss } = useCodeWatch();
  if (!used) return null;
  return (
    <section className="flex items-center gap-3 rounded-2xl border border-flash-400/40 bg-storm-800/80 p-3">
      <p role="alert" className="min-w-0 flex-1 text-sm">
        {t.accountCode.used}
      </p>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t.passed.close}
        className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center text-lg text-paper-300"
      >
        ×
      </button>
    </section>
  );
}
