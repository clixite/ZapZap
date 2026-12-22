import { useState } from 'react';
import type { PublicUser } from '@zapzap/shared';
import { checkCode, codeShown, useCodeWatch } from '../accountCode';
import { ApiFailure, openAccountCode, peekCode, showCode, type CodePeek } from '../api';
import { useT } from '../i18n';
import { errorText, type ErrorKey } from '../i18n/errors';
import { CodeForm } from './CodeForm';
import { CodeUsed } from './CodeUsed';
import { focusOnce } from './focusOnce';
import { ReplaceAccount } from './ReplaceAccount';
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
        <ReplaceAccount
          user={user}
          opens={t.accountCode.opens(found.opens.pseudo, found.opens.games)}
          found={found}
          mailed={canMail}
          open={() => openAccountCode(found.code)}
          onKeep={back}
        />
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
          <CodeUsed explained />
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
        <SignOutOthers explained onDone={() => setDone(true)} />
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
