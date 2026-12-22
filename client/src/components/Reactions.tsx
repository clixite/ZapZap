import { useEffect, useRef, useState } from 'react';
import { EMOTES, type EmoteId } from '@zapzap/shared';
import { isMuted, setMuted } from '../audio';
import { useT } from '../i18n';
import { IconMuted, IconSound } from './icons';
import { EMOTE_GLYPHS } from './LiveFeedback';
import { STATUS_H } from './tableLayout';

/**
 * Les réactions, et le son.
 *
 * Des boutons dans un groupe, pas un menu : ce rôle promet des flèches et un
 * focus qui entre tout seul, et n'admet pas l'interrupteur du son.
 */
export function Reactions({ onSend, onClose }: { onSend: (id: EmoteId) => void; onClose: () => void }) {
  const t = useT();
  const [muted, setMutedState] = useState(isMuted);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div
      className="zz-fade-up absolute inset-x-3 z-20 mx-auto flex max-w-lg flex-wrap justify-center gap-1 rounded-2xl bg-storm-950/95 p-2"
      style={{ bottom: STATUS_H + 4 }}
      role="group"
      aria-label={t.table.reactions}
    >
      {EMOTES.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => onSend(id)}
          aria-label={t.table.reactionNamed(EMOTE_GLYPHS[id])}
          className="flex h-11 w-11 items-center justify-center rounded-xl text-2xl transition-transform active:scale-90"
        >
          {EMOTE_GLYPHS[id]}
        </button>
      ))}
      {/* Le silence se décide d'un geste, sans quitter la table. */}
      <button
        type="button"
        onClick={() => {
          setMuted(!muted);
          setMutedState(!muted);
        }}
        aria-label={muted ? t.table.unmute : t.table.mute}
        className="flex h-11 w-11 items-center justify-center rounded-xl bg-storm-800 text-paper-300"
      >
        {muted ? <IconMuted /> : <IconSound />}
      </button>
    </div>
  );
}
