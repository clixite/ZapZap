import { useEffect, useRef, useState } from 'react';
import { ApiFailure } from '../api';
import { useT } from '../i18n';
import { errorText } from '../i18n/errors';

/** Huit signes, hors espaces et tirets : le serveur accepte les deux. */
const complete = (typed: string): boolean => typed.replace(/[\s-]/g, '').length >= 8;

/**
 * Recopier le code d'un autre appareil.
 *
 * Le champ garde ce qui est tapé, sans y glisser d'espace : reformater en cours
 * de route enverrait le curseur à la fin de qui corrige une lettre au milieu.
 *
 * `onSubmit` rend ce qui ne va pas, ou rien ; un échec du serveur se dit seul.
 */
export function CodeForm({
  onSubmit,
  fieldClass,
}: {
  onSubmit: (code: string) => Promise<string | void>;
  fieldClass: string;
}) {
  const t = useT();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (problem) field.current?.focus();
  }, [problem]);

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !complete(code)) return;
        setBusy(true);
        setProblem(null);
        try {
          setProblem((await onSubmit(code)) ?? null);
        } catch (cause) {
          setProblem(errorText(cause instanceof ApiFailure ? cause.code : 'INTERNAL'));
        } finally {
          setBusy(false);
        }
      }}
    >
      <input
        ref={field}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        aria-label={t.accountCode.field}
        aria-invalid={problem !== null}
        aria-describedby={problem ? 'code-problem' : undefined}
        placeholder="XXXX XXXX"
        maxLength={20}
        autoFocus
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        className={`min-w-0 rounded-xl px-4 py-3 text-center font-display text-2xl tracking-widest uppercase ${fieldClass}`}
      />
      {problem && (
        <p id="code-problem" role="alert" className="text-center text-sm text-danger">
          {problem}
        </p>
      )}
      <button
        type="submit"
        disabled={busy || !complete(code)}
        className="rounded-xl bg-volt-500 py-3 font-display font-bold text-storm-950 disabled:opacity-40"
      >
        {t.accountCode.open}
      </button>
    </form>
  );
}
