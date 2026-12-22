import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { verifyMagicLink } from '../api';
import { useTitle } from '../hooks/useTitle';
import { useT } from '../i18n';
import { keepTrying, type Retrying } from '../retry';
import { useSession } from '../store/session';
import { IconBolt } from '../components/icons';
import { Reconnecting } from '../components/Reconnecting';

/**
 * L'atterrissage du lien magique.
 *
 * Le joueur arrive ici depuis sa boîte mail, souvent sur un autre appareil que
 * celui de la demande : on vérifie le jeton, on adopte l'identité, et on
 * l'emmène à l'accueil — ses parties en cours l'y attendent.
 *
 * « Lien expiré » est un verdict du serveur, jamais une déduction : sur une
 * panne, on attend et on réessaie. Sans quoi le joueur jetterait un lien encore
 * bon, qui est parfois son seul chemin vers son compte.
 */
export function VerifyEmail() {
  const t = useT();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const adopt = useSession((s) => s.adopt);
  const [state, setState] = useState<'pending' | 'unreachable' | 'refused'>('pending');
  const verifying = useRef<Retrying | null>(null);
  useTitle(state === 'refused' ? t.verify.invalid : t.verify.checking);

  useEffect(() => {
    const token = params.get('t');
    if (!token) {
      setState('refused');
      return;
    }
    verifying.current = keepTrying(
      () => verifyMagicLink(token),
      (reply) => {
        if (reply.kind === 'known') {
          adopt(reply.token, reply.user);
          navigate('/', { replace: true });
          return true;
        }
        setState(reply.kind);
        return reply.kind === 'refused';
      },
    );
    return () => verifying.current?.stop();
  }, [params, adopt, navigate]);

  if (state === 'unreachable') {
    return (
      <Reconnecting
        title={t.session.linkWaiting}
        detail={t.session.linkWaitingDetail}
        onRetry={() => verifying.current?.now()}
      />
    );
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      {state === 'pending' ? (
        <>
          <IconBolt size={30} className="text-volt-300" />
          <h1 className="text-paper-300">{t.verify.checking}</h1>
        </>
      ) : (
        <>
          <h1 className="font-display text-xl font-bold">{t.verify.invalid}</h1>
          <p className="text-sm text-paper-300">
            {t.verify.invalidDetail}
          </p>
          <Link to="/" className="mt-2 inline-flex min-h-11 items-center px-2 text-sm underline underline-offset-4">
            {t.verify.home}
          </Link>
        </>
      )}
    </div>
  );
}
