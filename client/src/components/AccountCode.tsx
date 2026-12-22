import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PublicUser } from '@zapzap/shared';
import { checkCode, codeShown, useCodeWatch } from '../accountCode';
import { ApiFailure, peekCode, showCode, type CodePeek } from '../api';
import { useHeldUntil } from '../hooks/useHeldUntil';
import { useT } from '../i18n';
import { errorText, type ErrorKey } from '../i18n/errors';
import { useSession } from '../store/session';
import { CodeForm } from './CodeForm';
import { CodeUsed } from './CodeUsed';
import { focusOnce } from './focusOnce';
import { SignOutOthers } from './SignOutOthers';

const linkClass = 'min-h-11 text-sm text-paper-300 underline underline-offset-2';
const failure = (cause: unknown): ErrorKey => (cause instanceof ApiFailure ? cause.code : 'INTERNAL');

/**
 * Le même compte sur un autre appareil, dans les deux sens : montrer un code, ou
 * recopier celui d'ailleurs.
 *
 * Recopier remplace le compte d'ici, et un invité n'a aucune autre clé. On dit
 * donc d'abord lequel arrive et lequel s'en va, et rien n'est consommé avant que
 * le joueur ait choisi.
 */
export function AccountCode({ user, canMail }: { user: PublicUser; canMail: boolean }) {
  const t = useT();
  const [typing, setTyping] = useState(false);
  const [found, setFound] = useState<(CodePeek & { code: string }) | null>(null);
  const back = () => {
    setTyping(false);
    setFound(null);
  };

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-storm-800/70 p-4">
      <h2 className="font-display text-lg font-bold">{typing ? t.accountCode.haveCode : t.accountCode.title}</h2>
      {found ? (
        <Replace user={user} found={found} mailed={canMail} onKeep={back} />
      ) : typing ? (
        <>
          <p className="text-sm text-paper-300">{t.accountCode.where}</p>
          <CodeForm
            fieldClass="bg-storm-900"
            onSubmit={async (code) => {
              const peek = await peekCode(code);
              if (peek.opens.id === user.id) return t.accountCode.same;
              setFound({ ...peek, code });
            }}
          />
          <button type="button" onClick={back} className={linkClass}>
            {t.profile.cancel}
          </button>
        </>
      ) : (
        <>
          <CodeUsed />
          <p className="text-sm text-paper-300">{t.accountCode.intro}</p>
          <Show userId={user.id} />
          <button type="button" onClick={() => setTyping(true)} className={linkClass}>
            {t.accountCode.haveCode}
          </button>
          <Others />
        </>
      )}
    </section>
  );
}

/** Le chemin inverse : refermer ce que des codes ont ouvert. L'avis « un code a servi » le propose déjà. */
function Others() {
  const t = useT();
  const used = useCodeWatch((s) => s.used);
  const [done, setDone] = useState(false);
  if (used) return null;
  return (
    <div className="flex flex-col gap-3 border-t border-storm-600 pt-4">
      {done ? (
        <p ref={focusOnce} tabIndex={-1} className="text-sm text-success">
          {t.devices.done}
        </p>
      ) : (
        <SignOutOthers onDone={() => setDone(true)} />
      )}
    </div>
  );
}

/** Rien avant qu'on le demande : un profil ouvert sous les yeux des autres ne doit rien livrer. */
function Show({ userId }: { userId: string }) {
  const t = useT();
  const live = useCodeWatch((s) => s.live);
  const [shown, setShown] = useState<{ id: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);

  if (shown && live === shown.id) {
    return (
      <>
        <p
          ref={focusOnce}
          tabIndex={-1}
          className="rounded-xl bg-storm-900 py-3 text-center font-display text-2xl font-bold tracking-widest whitespace-nowrap select-all"
        >
          {shown.code.slice(0, 4)} {shown.code.slice(4)}
        </p>
        <p className="text-sm text-paper-300">{t.accountCode.warning}</p>
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            // Le précédent va s'éteindre : savoir d'abord s'il a servi.
            await checkCode();
            const fresh = await showCode();
            codeShown(userId, fresh.id);
            setShown(fresh);
          } catch (cause) {
            setError(failure(cause));
          } finally {
            setBusy(false);
          }
        }}
        className="rounded-xl bg-volt-500 py-3 font-display font-bold text-storm-950 disabled:opacity-40"
      >
        {t.accountCode.show}
      </button>
      {error && (
        <p role="alert" className="text-center text-sm text-danger">
          {errorText(error)}
        </p>
      )}
    </>
  );
}

function Replace({
  user,
  found,
  mailed,
  onKeep,
}: {
  user: PublicUser;
  found: CodePeek & { code: string };
  mailed: boolean;
  onKeep: () => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  const openCode = useSession((s) => s.openCode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [erase, setErase] = useState(false);
  const held = useHeldUntil();
  const { opens, here, code } = found;
  /** Un lien envoyé à son adresse peut encore l'ouvrir. */
  const reopens = user.email !== null && mailed;

  return (
    <>
      <div id="code-replace" className="flex flex-col gap-3 text-sm wrap-anywhere">
        <p>{t.accountCode.opens(opens.pseudo, opens.games)}</p>
        <p>{t.accountCode.here(user.pseudo, here.games)}</p>
        {here.playing && <p className="text-danger">{t.accountCode.playing}</p>}
        {reopens && <p className="text-paper-300">{t.accountCode.kept(user.email!)}</p>}
      </div>
      <button
        type="button"
        autoFocus
        aria-describedby="code-replace code-lost"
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
        <p id="code-lost" className="text-sm text-danger">
          {erase ? t.profile.deleteWarning : t.accountCode.lost}
        </p>
      )}
      <button
        type="button"
        disabled={busy}
        aria-describedby={reopens ? undefined : 'code-lost'}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await openCode(code, { replace: true, erase });
            navigate('/');
          } catch (cause) {
            setError(failure(cause));
          } finally {
            setBusy(false);
          }
        }}
        className="rounded-xl bg-storm-800 px-3 py-3 font-display font-bold wrap-anywhere text-danger disabled:opacity-40"
      >
        {erase ? t.accountCode.eraseAndOpen(user.pseudo, opens.pseudo) : t.accountCode.replace(opens.pseudo)}
      </button>
      {error && (
        <p role="alert" className="text-center text-sm text-danger">
          {errorText(error)}
        </p>
      )}
    </>
  );
}
