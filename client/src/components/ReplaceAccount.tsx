import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PublicUser } from '@zapzap/shared';
import { ApiFailure, type CodePeek, type Opened } from '../api';
import { useHeldUntil } from '../hooks/useHeldUntil';
import { useT } from '../i18n';
import { errorText, type ErrorKey } from '../i18n/errors';
import { useSession } from '../store/session';

/**
 * Quitter le compte de cet appareil pour celui d'un code ou d'un lien.
 *
 * Un invité n'a pas d'autre clé que celle d'ici : rien ne se fait avant que le
 * joueur l'ait choisi, en sachant ce qu'il perd. `open` ouvre l'autre, et lève
 * si ce n'est pas possible.
 */
export function ReplaceAccount({
  user,
  opens,
  found,
  mailed,
  open,
  onKeep,
}: {
  user: PublicUser;
  opens: string;
  found: CodePeek;
  mailed: boolean;
  open: () => Promise<Opened>;
  onKeep: () => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  const replaceWith = useSession((s) => s.replaceWith);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [erase, setErase] = useState(false);
  const held = useHeldUntil();
  const theirs = found.opens.pseudo;
  /** Un lien envoyé à son adresse peut encore l'ouvrir. */
  const reopens = user.email !== null && mailed;

  return (
    <>
      <div id="account-replace" className="flex flex-col gap-3 text-sm wrap-anywhere">
        <p>{opens}</p>
        <p>{t.accountCode.here(user.pseudo, found.here.games)}</p>
        {found.here.playing && <p className="text-danger">{t.accountCode.playing}</p>}
        {reopens && <p className="text-paper-300">{t.accountCode.kept(user.email!)}</p>}
      </div>
      <button
        type="button"
        autoFocus
        aria-describedby="account-replace account-lost"
        onClick={onKeep}
        className="rounded-xl bg-volt-500 px-3 py-3 font-display font-bold wrap-anywhere text-storm-950"
      >
        {t.accountCode.keep(user.pseudo)}
      </button>
      {/* Après ce geste, plus personne n'aura sa clé : pas même pour le supprimer. */}
      {!reopens && held === null && (
        <label className="flex min-h-11 items-center gap-3 text-sm wrap-anywhere">
          <input
            type="checkbox"
            checked={erase}
            disabled={busy}
            onChange={(e) => setErase(e.target.checked)}
            className="h-5 w-5 shrink-0 accent-volt-500"
          />
          {t.accountCode.erase(user.pseudo)}
        </label>
      )}
      {/* Sous la case, pour qu'elle ne bouge pas sous le doigt quand la phrase change. */}
      {!reopens && (
        <p id="account-lost" className="text-sm text-danger">
          {erase ? t.profile.deleteWarning : t.accountCode.lost}
        </p>
      )}
      <button
        type="button"
        disabled={busy}
        aria-describedby={reopens ? undefined : 'account-lost'}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await replaceWith(open, erase);
            navigate('/');
          } catch (cause) {
            setError(cause instanceof ApiFailure ? cause.code : 'INTERNAL');
          } finally {
            setBusy(false);
          }
        }}
        className="rounded-xl bg-storm-800 px-3 py-3 font-display font-bold wrap-anywhere text-danger disabled:opacity-40"
      >
        {erase ? t.accountCode.eraseAndOpen(user.pseudo, theirs) : t.accountCode.replace(theirs)}
      </button>
      {error && (
        <p role="alert" className="text-center text-sm text-danger">
          {errorText(error)}
        </p>
      )}
    </>
  );
}
