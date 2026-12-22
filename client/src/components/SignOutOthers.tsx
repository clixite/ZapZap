import { useState } from 'react';
import { useCodeWatch } from '../accountCode';
import { ApiFailure } from '../api';
import { useHeldUntil } from '../hooks/useHeldUntil';
import { useT } from '../i18n';
import { errorText, type ErrorKey } from '../i18n/errors';
import { say } from '../store/narrator';
import { useSession } from '../store/session';
import { NotYet, WhyNotYet } from './NotYet';

/**
 * « Déconnecter les autres appareils », et ce que ça change.
 *
 * Sans confirmation de plus : rien ne se perd, un code rouvre le compte ailleurs.
 * `explained` : l'écran dit déjà, en tête, pourquoi certains gestes attendent.
 */
export function SignOutOthers({ onDone, explained = false }: { onDone: () => void; explained?: boolean }) {
  const t = useT();
  const signOutOthers = useSession((s) => s.signOutOthers);
  const held = useHeldUntil();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  return (
    <>
      <button
        type="button"
        aria-describedby="sign-out-others"
        disabled={busy || held !== null}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await signOutOthers();
            onDone();
            say(t.devices.done);
            // L'avis « un code a servi » a trouvé sa réponse.
            useCodeWatch.getState().dismiss();
          } catch (cause) {
            setError(cause instanceof ApiFailure ? cause.code : 'INTERNAL');
          } finally {
            setBusy(false);
          }
        }}
        className="rounded-xl bg-storm-700 px-3 py-3 font-display font-bold disabled:opacity-40"
      >
        {t.devices.signOut}
      </button>
      {held !== null ? (
        <div id="sign-out-others" className="flex flex-col gap-1">
          <NotYet until={held} />
          {!explained && <WhyNotYet until={held} />}
        </div>
      ) : (
        <p id="sign-out-others" className="text-sm text-paper-300">
          {t.devices.explain}
        </p>
      )}
      {error && (
        <p role="alert" className="text-center text-sm text-danger">
          {errorText(error)}
        </p>
      )}
    </>
  );
}
