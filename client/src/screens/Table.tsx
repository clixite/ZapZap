import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { GameView, Player } from '@zapzap/shared';
import { buttonClass } from '../components/Button';
import { Centered } from '../components/Centered';
import { DealPicker, DealWaiting } from '../components/DealPicker';
import { FeltOverlays } from '../components/FeltOverlays';
import { HandPanel } from '../components/HandPanel';
import { useEmoteBubbles } from '../components/LiveFeedback';
import { PlayerSeats, orderedOpponents } from '../components/PlayerSeats';
import { PlayerSheet } from '../components/PlayerSheet';
import { RoundRecap } from '../components/RoundRecap';
import { StatusBar } from '../components/StatusBar';
import { TableCentre } from '../components/TableCentre';
import { CardSky, LiveCallout, TableSounds } from '../components/TableEvents';
import {
  FELT_MAX_W,
  STATUS_H,
  dealFits,
  poseRect,
  tableFrame,
  useElementSize,
  useFeltLayout,
  type FeltLayout,
} from '../components/tableLayout';
import { useDealing } from '../hooks/useDealing';
import { useFocusFollow, type Stage } from '../hooks/useFocusFollow';
import { useNarration } from '../hooks/useNarration';
import { useSeatResume } from '../hooks/useSeatResume';
import { useStagedView } from '../hooks/useStagedView';
import { useTableCalls } from '../hooks/useTableCalls';
import { useTableMoves } from '../hooks/useTableMoves';
import { useTurnCues } from '../hooks/useTableSounds';
import { useTitle } from '../hooks/useTitle';
import { useWakeLock } from '../hooks/useWakeLock';
import { useT } from '../i18n';
import { useGame, useGameChannel } from '../store/game';
import { useSession } from '../store/session';

/**
 * La table.
 *
 * L'écran est en deux parties fixes : le tapis en haut, la main en bas. La main
 * ne bouge jamais et n'est pas masquée tant que la manche dure — pas même
 * pendant la donne — parce qu'un joueur qui doit se souvenir de ses cartes pour
 * lire un panneau joue mal. Au décompte, elle est dans la feuille, avec les autres.
 */
export function Table() {
  const t = useT();
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  // Sélecteurs unitaires : `send` bascule `busy` deux fois par coup, et
  // prendre le store entier faisait re-rendre tout le tapis à chaque bascule.
  const error = useGame((s) => s.error);
  const busy = useGame((s) => s.busy);
  const send = useGame((s) => s.send);
  const setError = useGame((s) => s.setError);
  // Les réactions seulement : les autres événements ne changent rien au dessin de
  // la table, et ceux qu'ils concernent les écoutent. Voir `TableEvents`.
  const reaction = useGame((s) => (s.lastEvent?.type === 'emote' ? s.lastEvent : null));
  const inFlight = useGame((s) => s.pending);
  // Pendant une annonce, `view` retarde sur le serveur : voir `useStagedView`.
  const { view, caller } = useStagedView(
    useGame((s) => s.serverView),
    inFlight,
  );
  const user = useSession((s) => s.user);
  const bubbles = useEmoteBubbles(reaction);
  /** L'adversaire qu'on vient de toucher : le masquer, le signaler. */
  const [about, setAbout] = useState<string | null>(null);

  useGameChannel();
  useNarration();

  // L'écran reste allumé tant qu'on est à table : regarder les autres jouer,
  // c'est ne pas toucher son téléphone.
  useWakeLock(view !== null && view.phase !== 'game-over');

  const iAmAway = useSeatResume(code, view);
  const markCards = useRef<() => void>(null);
  const moves = useTableMoves(view, markCards);
  useTurnCues(view);
  const dealing = useDealing(view);

  useEffect(() => {
    if (view?.phase === 'game-over') navigate(`/fin/${view.code}`, { replace: true });
  }, [view?.phase, view?.code, navigate]);

  useTableCalls(code, view !== null && awaitsMe(view), view?.pace === 'async');
  useFocusFollow(stageOf(view, caller !== null), !busy);
  useTitle(view && caller === null && awaitsMe(view) ? t.home.yourTurn : t.spoken.table(code ?? ''));

  const [screenRef, screen] = useElementSize({ width: 360, height: 640 });
  const frame = tableFrame(screen.width, screen.height);
  const [feltRef, layout] = useFeltLayout(Math.max(0, (view?.players.length ?? 1) - 1), frame.centreMax);
  const drawing = inFlight?.kind === 'draw' ? inFlight : null;

  if (!view || !user) {
    return (
      <>
        {/* Écoutés dès l'attente : montés avec la vue, ils rejoueraient un vieil événement. */}
        <TableSounds you={null} />
        <Centered>
          <p>{error ?? t.table.connecting}</p>
          {/* Même porte de sortie qu'au salon : un message d'erreur seul enferme. */}
          {error && (
            <Link to="/" className={buttonClass({ tone: 'secondary', size: 'sm' })}>
              {t.table.backHome}
            </Link>
          )}
        </Centered>
      </>
    );
  }

  const round = view.round;
  const pendingSeat = view.phase === 'dealing' ? round?.dealerSeat : round?.currentSeat;
  const pending = view.players.find((p) => p.seat === pendingSeat) ?? null;
  const myTurn = pending?.id === view.you && caller === null;
  const shortDeal = frame.side || !dealFits(layout, view.players.length);
  /** Le pseudo d'un joueur, ou trois points si la vue ne le connaît plus. */
  const pseudoOf = (id: string) => view.players.find((p) => p.id === id)?.pseudo ?? '…';

  return (
    <>
      <TableSounds you={view.you} />
      <div
        ref={screenRef}
        // Couché, l'encoche passe sur les côtés et la barre d'accueil sous le
        // tapis : le panneau de la main ne les absorbe plus à lui seul.
        className={`flex h-full ${
          frame.side
            ? 'flex-row pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]'
            : 'flex-col'
        }`}
      >
        <h1 className="sr-only">{t.spoken.table(view.code)}</h1>
        {/*
          Le feutre remplit l'écran, la table tient dedans.

          Il a sa propre matière, distincte du fond de l'application : sans elle, la
          table n'était qu'une zone du dégradé général. Et sur un ordinateur, c'est
          lui qui s'étend jusqu'aux bords, pas les joueurs : au-delà de 960 px, la
          table garde sa taille et reste au milieu.
        */}
        <div className="relative min-h-0 min-w-0 flex-1 bg-[radial-gradient(ellipse_75%_60%_at_50%_42%,var(--color-storm-800),transparent_72%)] shadow-[inset_0_0_70px_rgba(0,0,0,0.3)]">
          <div
            ref={feltRef}
            // Couché, la ligne d'état borde l'écran : elle s'en écarte, sauf si la
            // barre d'accueil l'a déjà fait.
            className={`relative mx-auto ${
              frame.side ? 'h-[calc(100%-max(0px,0.625rem-env(safe-area-inset-bottom)))]' : 'h-full'
            }`}
            style={{ maxWidth: FELT_MAX_W }}
          >
            <FeltOverlays view={view} />
            {about && <PlayerSheet view={view} about={about} onClose={() => setAbout(null)} />}

            {/*
              Au décompte, la feuille des scores couvre tout le tapis. Les sièges
              restaient dessous : un lecteur d'écran les lisait avant elle, et le
              clavier s'arrêtait sur leurs boutons sans que rien ne se voie.
            */}
            {round && view.phase !== 'dealing' && view.phase !== 'round-scoring' && (
              <PlayerSeats view={view} layout={layout} bubbles={bubbles} onPlayer={setAbout} />
            )}
            {round && view.phase === 'playing' && (
              <TableCentre
                layout={layout}
                stockCount={round.stockCount}
                discardPileCount={round.discardPileCount}
                lastDiscard={round.lastDiscard}
                author={authorOf(view, round.lastDiscard?.playerId)}
                pose={poseOf(view, layout)}
                taken={drawing?.cardId}
                drawOptions={round.drawOptions}
                onDrawStock={() => void moves.draw({ source: 'stock' })}
                onDrawDiscard={(id) => void moves.draw({ source: 'discard', cardId: id })}
                busy={busy}
                openRuns={view.variants.pickMiddle === true}
              />
            )}

            {view.phase === 'dealing' && <DealStage view={view} dealer={pending} short={shortDeal} />}

            <StatusBar view={view} pending={pending} myTurn={myTurn} caller={caller} />
          </div>

          {view.phase === 'round-scoring' && round && (
            <div className="zz-scroll absolute inset-0 overflow-y-auto bg-storm-900">
              {/* Sur un ordinateur, un nom et ses points se lisaient à 1 200 px l'un de l'autre. */}
              <div className="mx-auto min-h-full max-w-md">
                <RoundRecap
                  view={view}
                  onNext={() => void send('game:nextRound')}
                  canAdvance={view.pace === 'async' || view.hostId === view.you}
                  busy={busy}
                />
              </div>
            </div>
          )}

          {/*
            L'annonce, en grand, sur le tapis.

            Elle s'affiche par-dessus le feutre et non par-dessus la main : le
            joueur doit pouvoir regarder ses cartes pendant qu'on lui dit que la
            manche s'arrête. C'est aussi ce qui la distingue du tutoriel et du
            menu, qui eux couvrent tout parce qu'ils attendent un geste.
          */}
          <LiveCallout nameOf={pseudoOf} />
        </div>

        {/*
          La main, toujours visible, coiffée du bandeau de tour — sauf au
          décompte. La manche est finie, ma main est déjà abattue dans la feuille
          avec les autres, et le panneau lui prenait un tiers de l'écran. Il ne
          reste que si je suis en pause : c'est là que se trouve le bouton qui
          l'arrête.
        */}
        {(view.phase !== 'round-scoring' || iAmAway) && (
          <HandPanel
            view={view}
            myTurn={myTurn}
            pending={pending}
            caller={caller}
            paused={iAmAway}
            dealing={dealing}
            frame={frame}
            moves={moves.hand}
          />
        )}

        <CardSky view={view} drawing={drawing?.from === 'stock'} layout={layout} mark={markCards} />

        {error && <Refusal text={error} onClose={() => setError(null)} />}
      </div>
    </>
  );
}

/** La donne : à moi de choisir combien de cartes, ou à attendre qu'un autre choisisse. */
function DealStage({ view, dealer, short }: { view: GameView; dealer: Player | null; short: boolean }) {
  const send = useGame((s) => s.send);
  const busy = useGame((s) => s.busy);
  return (
    <div
      className="zz-scroll absolute inset-0 overflow-y-auto"
      // Ce qui défile s'arrête à la ligne d'état, au lieu de passer dessous.
      style={short ? { bottom: STATUS_H } : undefined}
    >
      {view.round?.dealChoices ? (
        <DealPicker
          view={view}
          onDeal={(handSize) => void send('game:deal', { handSize })}
          busy={busy}
          compact={short}
        />
      ) : (
        <DealWaiting dealerPseudo={dealer?.pseudo ?? '…'} />
      )}
    </div>
  );
}

/**
 * Le refus d'un coup, qui doit s'entendre autant que se voir.
 *
 * Un joueur qui pose une combinaison illégale regarde sa main, pas le bas
 * de l'écran : le bandeau apparaissait derrière son pouce et il retapait
 * le même coup. `role="alert"` le fait lire à voix haute par le lecteur
 * d'écran, la vibration d'échec le signale sans regarder, et la secousse
 * attire l'œil là où le message est.
 */
function Refusal({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div role="alert" className="zz-fade-up zz-shake fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md">
      <button
        type="button"
        onClick={onClose}
        className="w-full rounded-xl bg-danger-solid px-4 py-3 text-sm font-medium text-white shadow-lg"
      >
        {text}
      </button>
    </div>
  );
}

/** La table m'attend : à moi de donner ou de jouer. En pause, le serveur joue pour moi. */
function awaitsMe(view: GameView): boolean {
  const me = view.players.find((p) => p.id === view.you);
  if (!me || me.away || !view.round) return false;
  if (view.phase === 'dealing') return view.round.dealerSeat === me.seat;
  return view.phase === 'playing' && view.round.currentSeat === me.seat;
}

/** Ce qu'on attend de moi, pour que le focus sache où aller : voir `useFocusFollow`. */
function stageOf(view: GameView | null, suspense: boolean): Stage {
  const round = view?.round;
  if (!view || !round) return null;
  if (view.phase === 'round-scoring') return 'recap';
  const mine = !suspense && awaitsMe(view);
  if (view.phase === 'dealing') return mine && round.dealChoices ? 'deal' : null;
  if (view.phase !== 'playing') return null;
  if (!mine) return 'watch';
  if (round.turnStep === 'discard') return 'discard';
  // Le talon ne s'allume qu'avec la vue du serveur, un instant après la pose.
  return round.drawOptions ? 'draw' : null;
}

/** Qui a posé les cartes visibles au centre — `null` pour la carte de la donne. */
/** Où se lit la pose qu'un adversaire vient de faire, tant qu'il n'a pas pioché. */
function poseOf(view: GameView, layout: FeltLayout) {
  const pose = view.round?.pendingDiscard;
  const seat = orderedOpponents(view).findIndex((p) => p.id === pose?.playerId);
  return pose && layout.seats[seat] ? poseRect(layout, seat, pose.combo.cards.length) : null;
}

function authorOf(view: GameView, playerId: string | undefined) {
  if (!playerId) return null;
  const player = view.players.find((p) => p.id === playerId);
  if (!player) return null;
  return { avatar: player.avatar, photo: player.photo, pseudo: player.pseudo, isMe: player.id === view.you };
}
