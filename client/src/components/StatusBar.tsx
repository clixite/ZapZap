import { useRef, useState } from 'react';
import type { EmoteId, GameView, Player } from '@zapzap/shared';
import { useT } from '../i18n';
import { useGame } from '../store/game';
import { IconHistory, IconSmile } from './icons';
import { TurnCountdown } from './LiveFeedback';
import { PassedCards } from './PassedCards';
import { Reactions } from './Reactions';
import { LiveTicker } from './TableEvents';
import { STATUS_H } from './tableLayout';
import { WaitDeadline } from './WaitDeadline';

/** Le bas du tapis : la ligne d'état, l'annonce au-dessus, et ce que ses boutons ouvrent. */
export function StatusBar({
  view,
  pending,
  myTurn,
  caller,
}: {
  view: GameView;
  /** Celui qu'on attend. */
  pending: Player | null;
  myTurn: boolean;
  /** Quelqu'un vient d'annoncer, le verdict n'est pas tombé. */
  caller: string | null;
}) {
  const t = useT();
  const send = useGame((s) => s.send);
  const [showLog, setShowLog] = useState(false);
  const [showEmotes, setShowEmotes] = useState(false);
  const react = useRef<HTMLButtonElement>(null);
  const round = view.round;

  // Les réactions disparaissent avec le bouton touché : le focus retourne à celui
  // qui les a ouvertes, pas en haut de page.
  const closeEmotes = () => {
    react.current?.focus();
    setShowEmotes(false);
  };
  const emote = async (id: EmoteId) => {
    closeEmotes();
    await send('game:emote', { emote: id });
  };

  return (
    <>
      {showLog && round && <PassedCards view={view} onClose={() => setShowLog(false)} />}

      {/*
        La ligne d'annonce, juste au-dessus de la ligne d'état — sauf pendant
        le décompte, où elle passait par-dessus la feuille des scores et
        barrait le nom d'un joueur au moment précis où on lisait sa main. Et
        sauf pendant le suspense : elle dirait le verdict avant le verdict.

        Elle laisse passer le doigt, elle aussi : sur un écran bas, sa place
        réservée couvre le bas des piles, même quand il n'y a rien à lire.
      */}
      {view.phase !== 'round-scoring' && caller === null && (
        <div className="pointer-events-none absolute inset-x-0" style={{ bottom: STATUS_H }}>
          <LiveTicker view={view} />
        </div>
      )}

      {/*
        Ligne d'état : réservée, rien ne descend dessus.

        Elle est transparente et large comme le tapis : elle laisse donc passer
        le doigt, et seuls ses boutons le retiennent. Sur un écran bas, c'est
        elle qui interceptait la pioche. Au décompte, elle n'a rien à dire.
      */}
      <div
        className={`pointer-events-none absolute inset-x-0 bottom-0 items-center gap-1 px-3 [&>button]:pointer-events-auto ${
          view.phase === 'round-scoring' ? 'hidden' : 'flex'
        }`}
        style={{ height: STATUS_H }}
      >
        {round && view.phase === 'playing' && (
          <button
            type="button"
            onClick={() => setShowLog(true)}
            aria-label={t.table.seenCards}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-storm-800/80 text-paper-300"
          >
            <IconHistory />
          </button>
        )}

        {/*
          La ligne d'état a quitté cette barre pour le bandeau au-dessus de la
          main : à mi-hauteur de l'écran, en petit, entre deux icônes, « au
          tour de… » se lisait rarement. Ne reste ici que le décompte, qui est
          une jauge et non un texte.
        */}
        <div className="flex min-w-0 flex-1 flex-col items-center justify-center">
          {view.turnDeadline != null && view.phase !== 'round-scoring' && (
            <TurnCountdown deadline={view.turnDeadline} mine={myTurn} />
          )}
          {view.expelsAt != null && pending && (
            <WaitDeadline at={view.expelsAt} pseudo={myTurn ? null : pending.pseudo} />
          )}
        </div>

        {round && view.phase !== 'round-scoring' && (
          <button
            ref={react}
            type="button"
            onClick={() => setShowEmotes((s) => !s)}
            aria-label={t.table.react}
            aria-expanded={showEmotes}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-storm-800/80 text-paper-300"
          >
            <IconSmile />
          </button>
        )}
      </div>

      {/* La rangée d'émotes, au-dessus de la ligne d'état */}
      {showEmotes && view.phase !== 'round-scoring' && (
        <Reactions onSend={(id) => void emote(id)} onClose={closeEmotes} />
      )}
    </>
  );
}
