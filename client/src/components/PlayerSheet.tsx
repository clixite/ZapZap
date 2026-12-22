import { useEffect, useRef, useState } from 'react';
import { REPORT_REASONS, isBotId, type GameView, type Player, type ReportReason } from '@zapzap/shared';
import { useT } from '../i18n';
import { errorText } from '../i18n/errors';
import { request, type Reply } from '../socket';
import { useGame } from '../store/game';
import { hidePlayer, unhidePlayer, useHidden } from '../store/hidden';
import { Avatar } from './Avatar';
import { BottomSheet, SheetRow } from './BottomSheet';

/** De qui l'on peut se plaindre : un robot n'y est pour rien, un compte supprimé n'a plus de nom. */
export const othersAt = (view: GameView): Player[] =>
  view.players.filter((p) => p.id !== view.you && !isBotId(p.id) && !p.deleted);

/**
 * Masquer un joueur, ou le signaler.
 *
 * `about` : celui qu'on a touché. Sans lui, on vient du menu ou de la fin de
 * partie, et l'on demande d'abord de qui l'on parle — sauf s'il n'y en a qu'un.
 */
export function PlayerSheet({ view, about, onClose }: { view: GameView; about?: string; onClose: () => void }) {
  const t = useT();
  const others = othersAt(view);
  const [chosen, choose] = useState(about ?? (others.length === 1 ? others[0].id : null));
  const player = others.find((p) => p.id === chosen);

  // Reparti du salon pendant qu'on y pensait : la feuille ne parlerait plus de personne.
  const gone = others.length === 0 || (chosen !== null && !player);
  useEffect(() => {
    if (gone) onClose();
    // Le rappel est lu au moment où il part : seul le départ décide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);

  if (gone) return null;
  if (player) return <Gestures player={player} code={view.code} onClose={onClose} />;
  return (
    <BottomSheet label={t.parcours.aboutPlayers} onClose={onClose}>
      <h2 className="px-1 font-display text-lg font-bold">{t.parcours.aboutPlayers}</h2>
      <ul>
        {others.map(({ id, avatar, photo, pseudo }) => (
          <li key={id}>
            <button
              type="button"
              onClick={() => choose(id)}
              className="mt-2 flex min-h-12 w-full items-center gap-3 rounded-xl bg-storm-800 px-4 text-left"
            >
              <Avatar emoji={avatar} photo={photo} size={30} />
              <span className="min-w-0 flex-1 truncate">{pseudo}</span>
            </button>
          </li>
        ))}
      </ul>
      <Close onClick={onClose} />
    </BottomSheet>
  );
}

function Gestures({ player, code, onClose }: { player: Player; code: string; onClose: () => void }) {
  const t = useT();
  const { id, pseudo } = player;
  const hidden = useHidden((s) => s.ids.has(id));
  // Masqué, sa photo a disparu d'ici ; elle reste signalable tant que la table la montre.
  const photo = useGame((s) => s.received?.players.find((p) => p.id === id)?.photo) ?? player.photo;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reported, setReported] = useState(false);

  // Les motifs s'effacent sous le doigt : le focus passe à la réponse, qui se lit alors d'elle-même.
  const thanks = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (reported) thanks.current?.focus();
  }, [reported]);

  const act = async (asking: Promise<Reply>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    const reply = await asking;
    setBusy(false);
    if (!reply.ok) setError(errorText(reply.error.code));
    return reply.ok;
  };
  const report = async (reason: ReportReason) => {
    if (await act(request('player:report', { code, playerId: id, reason }))) setReported(true);
  };

  return (
    <BottomSheet label={pseudo} onClose={onClose}>
      <div className="flex items-center gap-3 px-1">
        <Avatar emoji={player.avatar} photo={player.photo} size={44} />
        {/* Masqué, il change de nom ici même : c'est la confirmation, à l'œil comme à l'oreille. */}
        <h2 className="min-w-0 flex-1 truncate font-display text-lg font-bold">
          <span aria-live="polite">{pseudo}</span>
        </h2>
      </div>

      <SheetRow
        onClick={() => void act(hidden ? unhidePlayer(id) : hidePlayer(code, id))}
        disabled={busy}
        title={hidden ? t.parcours.unhide : t.parcours.hide}
        detail={hidden ? t.parcours.unhideDetail : t.parcours.hideDetail}
      />

      <h3 className="mt-5 px-1 text-sm font-bold">{t.parcours.report}</h3>
      {reported ? (
        <p
          ref={thanks}
          tabIndex={-1}
          className="mt-2 rounded-xl border border-success px-4 py-3 text-sm text-paper-100 outline-none"
        >
          {t.parcours.reported}
        </p>
      ) : (
        <>
          <p className="mt-0.5 px-1 text-xs wrap-anywhere text-paper-300">{t.parcours.reportWhy(pseudo)}</p>
          {REPORT_REASONS.filter((reason) => reason !== 'photo' || photo).map((reason) => (
            <button
              key={reason}
              type="button"
              onClick={() => void report(reason)}
              disabled={busy}
              className="mt-2 min-h-11 w-full rounded-xl bg-storm-800 px-4 py-2 text-left text-sm transition-transform active:scale-[0.99]"
            >
              {t.parcours.reasons[reason]}
            </button>
          ))}
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 px-1 text-sm text-danger">
          {error}
        </p>
      )}
      <Close onClick={onClose} />
    </BottomSheet>
  );
}

function Close({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-2 min-h-11 w-full rounded-xl text-sm text-paper-300 underline underline-offset-4"
    >
      {t.passed.close}
    </button>
  );
}
