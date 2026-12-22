import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AVATARS } from '@zapzap/shared';
import { ApiFailure } from '../api';
import { useTitle } from '../hooks/useTitle';
import { useT } from '../i18n';
import { errorText, type ErrorKey } from '../i18n/errors';
import { useInviteStatus } from '../invite';
import { AvatarPicker } from './AvatarPicker';
import { CodeForm } from './CodeForm';
import { DeadInvite } from './DeadInvite';
import { LocalePicker } from './LocalePicker';
import { NotKept } from './NotKept';
import { SignedOut } from './SignedOut';
import { useSession } from '../store/session';

/**
 * Le compte, en cinq secondes.
 *
 * Un pseudo, un avatar, et c'est tout. Demander une inscription pour une partie
 * de cartes, c'est perdre la moitié de la table avant le premier coup.
 *
 * Le même formulaire sert à l'accueil et à l'arrivée sur une invitation — d'où
 * `intro`, qui remplace la phrase d'accroche par le contexte : quelqu'un qui
 * ouvre un lien reçu par WhatsApp doit lire « vous êtes invité à la table
 * ABCD », pas une présentation du jeu.
 *
 * Et si cette table n'a plus de chaise à offrir, il l'apprend **ici**, avant de
 * s'être choisi un nom pour rien.
 */
export function SignIn({
  onSubmit,
  intro,
}: {
  onSubmit: (pseudo: string, avatar: string) => Promise<void>;
  intro?: React.ReactNode;
}) {
  const t = useT();
  useTitle('');
  const [pseudo, setPseudo] = useState('');
  const [avatar, setAvatar] = useState<string>(() => AVATARS[Math.floor(Math.random() * AVATARS.length)]);
  const [busy, setBusy] = useState(false);
  /** « J'ai déjà un compte » : recopier un code plutôt que choisir un nom. */
  const [returning, setReturning] = useState(false);
  const openCode = useSession((s) => s.openCode);
  const signedOut = useSession((s) => s.signedOut) !== null;
  const [error, setError] = useState<ErrorKey | null>(null);
  const { code } = useParams<{ code: string }>();
  const { status, recheck } = useInviteStatus(code);
  const field = useRef<HTMLInputElement>(null);
  // Refusé : la main revient dans le champ, là où l'on corrige.
  useEffect(() => {
    if (error) field.current?.focus();
  }, [error]);

  // Déconnecté depuis un autre appareil, c'est peut-être à sa propre table qu'il
  // était : lui dire qu'elle a commencé sans lui serait faux.
  if (code && !signedOut && status !== null && status !== 'open') {
    return (
      <div className="zz-safe mx-auto flex min-h-full w-full max-w-sm flex-col justify-center gap-6 pb-10">
        <Wordmark />
        <DeadInvite code={code.toUpperCase()} status={status} onRetry={recheck} />
        <LocalePicker />
      </div>
    );
  }

  if (returning) {
    return (
      <div className="zz-safe mx-auto flex min-h-full w-full max-w-sm flex-col justify-center gap-5 pb-10">
        <Wordmark />
        <p className="text-center text-sm text-paper-300">{t.accountCode.where}</p>
        <CodeForm onSubmit={(typed) => openCode(typed)} fieldClass="bg-storm-800" />
        <button type="button" onClick={() => setReturning(false)} className={linkClass}>
          {t.accountCode.createInstead}
        </button>
        <LocalePicker />
      </div>
    );
  }

  return (
    <form
      className="zz-safe mx-auto flex min-h-full w-full max-w-sm flex-col justify-center gap-5 pb-10"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!pseudo.trim()) return;
        setBusy(true);
        setError(null);
        try {
          await onSubmit(pseudo.trim(), avatar);
        } catch (cause) {
          // L'API dit ce qui a manqué quand elle le sait — « trop de comptes
          // depuis cette connexion » se répare en attendant, « impossible de
          // créer le compte » non : les confondre, c'est faire abandonner.
          setError(cause instanceof ApiFailure ? cause.code : 'ACCOUNT_FAILED');
        } finally {
          setBusy(false);
        }
      }}
    >
      <Wordmark />
      {(!signedOut || status === 'open') &&
        (intro ?? <p className="text-center text-sm text-paper-300">{t.signIn.intro}</p>)}
      <NotKept />
      <SignedOut />

      <input
        ref={field}
        aria-invalid={error !== null}
        aria-describedby={error ? 'signin-error' : undefined}
        value={pseudo}
        onChange={(e) => setPseudo(e.target.value)}
        placeholder={t.signIn.pseudo}
        maxLength={20}
        autoFocus
        aria-label={t.signIn.pseudo}
        className="rounded-xl bg-storm-800 px-4 py-3 text-center text-lg"
      />

      <AvatarPicker
        avatar={avatar}
        label={t.signIn.avatar}
        nameOf={t.signIn.avatarNamed}
        onChange={setAvatar}
        className="justify-center"
      />

      {error && (
        <p id="signin-error" role="alert" className="text-center text-sm text-danger">
          {errorText(error)}
        </p>
      )}

      <button
        type="submit"
        disabled={busy || !pseudo.trim()}
        className="rounded-xl bg-volt-500 py-3 font-display text-lg font-bold text-storm-950 disabled:opacity-40"
      >
        {t.signIn.go}
      </button>
      <button type="button" onClick={() => setReturning(true)} className={linkClass}>
        {t.accountCode.haveAccount}
      </button>

      {/*
        Le choix de la langue est proposé dès l'inscription, replié.
        
        La langue de l'appareil s'applique d'office, mais elle se trompe assez
        souvent — un téléphone acheté à l'étranger, un système en anglais chez
        quelqu'un qui ne le lit pas — et c'est précisément avant d'avoir compris
        un seul mot de l'écran qu'on a besoin de la corriger.
      */}
      <LocalePicker />
    </form>
  );
}

const linkClass = 'min-h-11 text-sm text-paper-300 underline underline-offset-2';

function Wordmark() {
  return (
    <h1 className="text-center font-display text-4xl font-bold">
      Zap<span className="text-volt-400">Zap</span>
    </h1>
  );
}
