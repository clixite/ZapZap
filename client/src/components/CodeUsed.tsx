import { useState } from 'react';
import { useCodeWatch } from '../accountCode';
import { useT } from '../i18n';
import { focusOnce } from './focusOnce';
import { SignOutOthers } from './SignOutOthers';

/**
 * « Un code a servi » — chez celui qui l'avait affiché, jusqu'à ce qu'il l'ait lu.
 *
 * Avec de quoi y remédier sur place : prévenir sans rien proposer ne sert à rien.
 */
export function CodeUsed({ explained }: { explained?: boolean }) {
  const t = useT();
  const { used, dismiss } = useCodeWatch();
  const [done, setDone] = useState(false);
  if (!used && !done) return null;
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-flash-400/40 bg-storm-800/80 p-3">
      <div className="flex items-center gap-3">
        <p role="alert" ref={done ? focusOnce : undefined} tabIndex={-1} className="min-w-0 flex-1 text-sm">
          {done ? t.devices.done : t.accountCode.used}
        </p>
        <button
          type="button"
          onClick={() => {
            dismiss();
            setDone(false);
          }}
          aria-label={t.passed.close}
          className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center text-lg text-paper-300"
        >
          ×
        </button>
      </div>
      {!done && <SignOutOthers explained={explained} onDone={() => setDone(true)} />}
    </section>
  );
}
