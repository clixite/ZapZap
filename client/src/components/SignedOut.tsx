import { useT } from '../i18n';
import { useSession } from '../store/session';
import { LeftInSafari } from './LeftInSafari';

/**
 * Pourquoi l'on arrive à l'inscription alors qu'on avait un compte.
 *
 * Une seule explication : celle du joueur qui a déconnecté cet appareil depuis un
 * autre passe devant celle de l'application fraîchement installée.
 */
export function SignedOut() {
  const t = useT();
  const signedOut = useSession((s) => s.signedOut);
  if (!signedOut) return <LeftInSafari />;
  return (
    <p role="alert" className="rounded-lg bg-storm-800 px-3 py-2 text-sm text-paper-100">
      {t.devices.away}
      {signedOut === 'mail' && ` ${t.devices.awayMail}`}
    </p>
  );
}
