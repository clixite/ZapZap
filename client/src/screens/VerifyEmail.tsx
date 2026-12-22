import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiFailure, followLink, verifyMagicLink, type LinkPeek } from '../api';
import { useTitle } from '../hooks/useTitle';
import { useT } from '../i18n';
import { keepTrying, type Retrying } from '../retry';
import { useSession } from '../store/session';
import { buttonClass } from '../components/Button';
import { IconBolt } from '../components/icons';
import { Reconnecting } from '../components/Reconnecting';
import { ReplaceAccount } from '../components/ReplaceAccount';

/**
 * L'atterrissage du lien magique.
 *
 * Le joueur arrive ici depuis sa boîte mail, souvent sur un autre appareil que
 * celui de la demande : on vérifie le jeton, on adopte l'identité, et on
 * l'emmène à l'accueil — ses parties en cours l'y attendent. Sauf si cet appareil
 * a déjà un autre compte : c'est à lui de dire s'il le quitte.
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
  const user = useSession((s) => s.user);
  const [state, setState] = useState<'pending' | 'unreachable' | 'refused'>('pending');
  const [another, setAnother] = useState<LinkPeek | null>(null);
  const verifying = useRef<Retrying | null>(null);
  const token = params.get('t');
  const asking = state !== 'refused' && another !== null && user !== null;
  useTitle(asking ? t.verify.another : state === 'refused' ? t.verify.invalid : t.verify.checking);

  useEffect(() => {
    if (!token) {
      setState('refused');
      return;
    }
    verifying.current = keepTrying(
      () => followLink(token),
      (reply) => {
        if (reply.kind === 'known') {
          adopt(reply.token, reply.user);
          navigate('/', { replace: true });
          return true;
        }
        if (reply.kind === 'another') {
          setAnother(reply);
          setState('pending');
          return true;
        }
        setState(reply.kind);
        return reply.kind === 'refused';
      },
    );
    return () => verifying.current?.stop();
  }, [token, adopt, navigate]);

  if (state === 'unreachable') {
    return (
      <Reconnecting
        title={t.session.linkWaiting}
        detail={t.session.linkWaitingDetail}
        onRetry={() => verifying.current?.now()}
      />
    );
  }

  if (asking && token) {
    return (
      // Calé en haut : centré, tout remonterait sous le doigt qui coche la case.
      <div className="zz-safe mx-auto flex w-full max-w-sm flex-col gap-3 pb-10">
        <h1 className="mt-16 font-display text-xl font-bold">{t.verify.another}</h1>
        <ReplaceAccount
          user={user}
          opens={t.verify.opens(another.opens.pseudo, another.opens.games)}
          found={another}
          // Ce lien vient d'arriver par e-mail : ce serveur en envoie.
          mailed
          open={async () => {
            const reply = await verifyMagicLink(token);
            if (reply.kind === 'known') return reply;
            if (reply.kind === 'refused') setState('refused');
            throw new ApiFailure('OFFLINE');
          }}
          onKeep={() => navigate('/', { replace: true })}
        />
      </div>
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
          <Link to="/" className={buttonClass({ tone: 'quiet', className: 'mt-2' })}>
            {t.verify.home}
          </Link>
        </>
      )}
    </div>
  );
}
