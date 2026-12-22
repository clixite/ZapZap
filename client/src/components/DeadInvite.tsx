import { Link } from 'react-router-dom';
import { useT } from '../i18n';
import type { InviteStatus } from '../invite';
import { Button, buttonClass } from './Button';

/**
 * Une invitation qui ne mène pas à une chaise — et quoi faire à la place.
 *
 * Code éteint, table complète, partie commencée : trois raisons différentes, une
 * même personne qui a touché un lien pour jouer. On lui dit laquelle, et elle
 * joue quand même : ouvrir sa table ou en rejoindre une est à un geste, avec ou
 * sans compte — l'accueil le crée au passage et reprend l'action demandée.
 */
export function DeadInvite({
  code,
  status,
  reason,
  onRetry,
}: {
  code: string;
  status: InviteStatus | null;
  /** Ce que le serveur a répondu, quand ce n'est pas l'une des trois raisons. */
  reason?: string;
  onRetry: () => void;
}) {
  const t = useT();
  const p = t.parcours;
  const [title, detail] =
    status === 'unknown'
      ? [p.inviteUnknown(code), p.inviteUnknownDetail]
      : status === 'full'
        ? [p.inviteFull(code), p.inviteFullDetail]
        : status === 'started'
          ? [p.inviteStarted(code), p.inviteStartedDetail]
          : [reason ?? p.inviteUnknown(code), null];

  return (
    <div className="flex flex-col gap-3 text-center">
      <div role="alert">
        <p className="font-display text-xl font-bold text-balance">{title}</p>
        {detail && <p className="mt-1.5 text-sm text-balance text-paper-300">{detail}</p>}
      </div>
      {/* Une place peut se libérer, une connexion revenir ; un code éteint, non. */}
      {status !== 'unknown' && status !== 'started' && (
        <Button tone="secondary" onClick={onRetry}>
          {p.retry}
        </Button>
      )}
      <Link to="/?creer=1" className={buttonClass({ tone: 'primary' })}>
        {t.home.createTable}
      </Link>
      <Link to="/?rapide=1" className={buttonClass({ tone: 'secondary' })}>
        {t.home.playNow}
      </Link>
      <Link to="/" className="inline-flex min-h-11 items-center justify-center text-sm text-paper-300 underline underline-offset-4">
        {t.table.backHome}
      </Link>
    </div>
  );
}
