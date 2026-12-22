import { cookiesFollowInstall, expectsHandoff } from '../handoff';
import { useT } from '../i18n';
import { isIos } from '../install';

/**
 * « Votre compte est resté dans Safari » — avant d'en créer un autre.
 *
 * Ce formulaire, dans l'application installée, veut dire que la reprise n'a rien
 * donné. Pour qui n'a jamais joué, c'est normal ; pour qui a un compte, c'est le
 * dernier moment de le savoir.
 */
export function LeftInSafari() {
  const t = useT();
  if (!isIos() || !expectsHandoff()) return null;
  return (
    <p className="rounded-lg bg-storm-800 px-3 py-2 text-sm text-paper-300">
      {cookiesFollowInstall() ? t.session.leftInSafari : t.session.leftInOldSafari}
    </p>
  );
}
