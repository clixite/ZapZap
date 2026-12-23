import { useEffect, useRef, useState } from 'react';
import type { HiddenPlayer } from '@zapzap/shared';
import { fetchHiddenPlayers } from '../api';
import { useT } from '../i18n';
import { errorText } from '../i18n/errors';
import { unhidePlayer, useHidden } from '../store/hidden';
import { Avatar } from './Avatar';
import { Button } from './Button';

/**
 * Démasquer quelqu'un qu'on ne croise plus.
 *
 * Repliée : leurs vrais noms ne s'affichent que si on les demande. Et absente
 * tant qu'on n'a masqué personne, comme pour la plupart des joueurs.
 */
export function HiddenPlayers() {
  const t = useT();
  const count = useHidden((s) => s.ids.size);
  const [open, setOpen] = useState(false);
  const [players, setPlayers] = useState<HiddenPlayer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const title = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void fetchHiddenPlayers().then((fresh) => {
      if (!alive) return;
      setPlayers(fresh ?? []);
      setError(fresh ? null : t.session.unknownError);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (count === 0 && !open) return null;

  const unhide = async (id: string) => {
    const reply = await unhidePlayer(id);
    setError(reply.ok ? null : errorText(reply.error.code));
    if (!reply.ok) return;
    // Sa ligne s'en va avec le bouton : le focus remonte au titre au lieu de se perdre.
    title.current?.focus();
    setPlayers((all) => all.filter((p) => p.id !== id));
  };

  return (
    <section className="flex flex-col gap-2">
      <button
        ref={title}
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl bg-storm-800 px-4 text-left text-sm"
      >
        <span className="min-w-0 flex-1">{t.parcours.hiddenPlayers}</span>
        <span className="shrink-0 text-paper-300 tabular-nums">{count}</span>
      </button>
      {open && count === 0 && <p className="px-1 text-sm text-paper-300">{t.parcours.nobodyHidden}</p>}
      {open && players.length > 0 && (
        <ul className="flex flex-col gap-2">
          {players.map(({ id, avatar, pseudo }) => (
            <li key={id} className="flex items-center gap-3 rounded-xl bg-storm-800 pl-4">
              <Avatar emoji={avatar} size={30} />
              <span className="min-w-0 flex-1 truncate">{pseudo}</span>
              <Button
                tone="quiet"
                size="sm"
                onClick={() => void unhide(id)}
                aria-label={t.parcours.unhideNamed(pseudo)}
                className="mr-2 min-h-12 shrink-0"
              >
                {t.parcours.unhide}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="px-1 text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
