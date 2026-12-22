import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ELIMINATION_SCORE, handValue, type EmoteId, type GameView, type Player } from '@zapzap/shared';
import { play } from '../audio';
import { Avatar } from '../components/Avatar';
import { MiniCards } from '../components/CardFace';
import { DealPicker, DealWaiting } from '../components/DealPicker';
import { FirstTimeTutorial, tutorialSeen } from '../components/FirstTimeTutorial';
import { HandFan, HINT_ID } from '../components/HandFan';
import { useT } from '../i18n';
import { TurnCountdown, useEmoteBubbles } from '../components/LiveFeedback';
import { IconBack, IconHistory, IconSmile } from '../components/icons';
import { PassedCards } from '../components/PassedCards';
import { PlayerSeats } from '../components/PlayerSeats';
import { Reactions } from '../components/Reactions';
import { RoundRecap } from '../components/RoundRecap';
import { TableCentre } from '../components/TableCentre';
import { CardSky, LiveCallout, LiveTicker, TableSounds } from '../components/TableEvents';
import { TableMenu } from '../components/TableMenu';
import { WaitDeadline } from '../components/WaitDeadline';
import {
  FELT_MAX_W,
  STATUS_H,
  dealFits,
  tableFrame,
  useElementSize,
  useFeltLayout,
  type TableFrame,
} from '../components/tableLayout';
import { vibrate } from '../haptics';
import { useFocusFollow, type Stage } from '../hooks/useFocusFollow';
import { useNarration } from '../hooks/useNarration';
import { useStagedView } from '../hooks/useStagedView';
import { useTitle } from '../hooks/useTitle';
import { useWakeLock } from '../hooks/useWakeLock';
import { useGame, useGameChannel } from '../store/game';
import { say } from '../store/narrator';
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
  const playMove = useGame((s) => s.play);
  const setError = useGame((s) => s.setError);
  const join = useGame((s) => s.join);
  const denied = useGame((s) => s.denied);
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
  const connected = useSession((s) => s.connected);
  const [selected, setSelected] = useState<string[]>([]);
  /**
   * Premier tap sur ZapZap : armé, pour ce temps-là. Deuxième : envoyé. Un raté
   * coûte 30 points.
   */
  const [zapArmed, setZapArmed] = useState(0);
  const [showLog, setShowLog] = useState(false);
  const [showEmotes, setShowEmotes] = useState(false);
  const react = useRef<HTMLButtonElement>(null);
  const [showMenu, setShowMenu] = useState(false);
  /*
   * Le tutoriel s'ouvre tout seul à la toute première partie.
   *
   * ZapZap ne ressemble à aucun jeu que le joueur connaît déjà : lâché sur le
   * tapis sans rien savoir, il défausse au hasard et croit que le jeu ne veut
   * rien dire. On ne le montre qu'une fois par appareil — celui qui connaît le
   * jeu ne doit pas avoir à le subir — et il se ferme d'un geste.
   */
  const [showTutorial, setShowTutorial] = useState(() => !tutorialSeen());
  const bubbles = useEmoteBubbles(reaction);
  /** Vrai pendant la seconde qui suit la donne : la main entre carte par carte. */
  const [dealing, setDealing] = useState(false);

  useGameChannel();
  useNarration();

  // L'écran reste allumé tant qu'on est à table : regarder les autres jouer,
  // c'est ne pas toucher son téléphone.
  useWakeLock(view !== null && view.phase !== 'game-over');

  // On ne demande à s'asseoir qu'une fois la connexion établie : au chargement
  // direct de l'écran, la session est encore en train de se rétablir, et une
  // demande partie trop tôt n'aboutit nulle part. Et on demande la table que
  // l'URL nomme : sur `!view`, passer d'une partie à l'autre gardait la
  // première à l'écran, puisqu'une vue était déjà là.
  useEffect(() => {
    if (connected && code && view?.code !== code && denied !== code) void join(code);
  }, [connected, code, view?.code, join, denied]);

  // Retiré de la table, ou table close : on repart de l'accueil plutôt que de
  // rester devant un tapis qui ne se remplira plus.
  useEffect(() => {
    if (denied === code) navigate('/', { replace: true });
  }, [denied, code, navigate]);

  /*
   * Revenir à table, c'est reprendre sa place.
   *
   * Quitter vers le menu principal met la place en pause — un robot joue
   * l'intervalle. Rouvrir la table doit donc la rendre, sans un geste de plus :
   * personne ne pense à « reprendre » avant de jouer, et découvrir qu'un robot
   * a joué son tour alors qu'on regardait l'écran serait insupportable.
   *
   * Une seule fois par arrivée : sinon la pause demandée depuis cet écran même
   * serait annulée dans la seconde.
   */
  const resumed = useRef(false);
  const iAmAway = view?.players.find((p) => p.id === view.you)?.away ?? false;
  useEffect(() => {
    if (!view || resumed.current) return;
    resumed.current = true;
    if (iAmAway) void send('game:away', { away: false });
  }, [view, iAmAway, send]);

  // Ni la sélection ni l'annonce armée ne survivent au tour : garder l'une
  // ferait poser autre chose que ce qu'on croit, garder l'autre ferait annoncer
  // sur un simple tap au tour suivant.
  const step = view?.round?.turnStep;
  const seat = view?.round?.currentSeat;
  useEffect(() => {
    // Déjà vide, la vider en crée une autre : la table se redessinait pour rien.
    setSelected((now) => (now.length === 0 ? now : []));
    setZapArmed(0);
  }, [step, seat, view?.phase]);

  // « C'est à toi » s'entend : le joueur a souvent l'écran dans la poche.
  const pendingSeatNow = view?.phase === 'dealing' ? view.round?.dealerSeat : view?.round?.currentSeat;
  const pendingIsMe =
    view !== null && view.players.find((p) => p.seat === pendingSeatNow)?.id === view.you;
  useEffect(() => {
    if (pendingIsMe) {
      play('yourTurn');
      vibrate('nudge');
    }
  }, [pendingIsMe]);

  /*
   * Le coup d'envoi : une fois, à la toute première donne de la partie.
   *
   * Le son existait dans la banque et n'était joué nulle part. C'est pourtant le
   * moment qui manquait le plus : on passait du salon au tapis sans que rien ne
   * marque que la partie venait de commencer.
   */
  const firstDeal = view?.phase === 'dealing' && view.roundIndex === 0;
  useEffect(() => {
    if (firstDeal) play('gameStart');
  }, [firstDeal]);

  // La distribution s'anime une fois par manche, au passage en jeu.
  const roundIndex = view?.round?.roundIndex;
  const inPlay = view?.phase === 'playing';
  useEffect(() => {
    if (!inPlay) return;
    setDealing(true);
    const timer = setTimeout(() => setDealing(false), 900);
    return () => clearTimeout(timer);
  }, [inPlay, roundIndex]);

  useEffect(() => {
    if (!zapArmed) return;
    const timer = setTimeout(() => setZapArmed(0), zapArmed);
    return () => clearTimeout(timer);
  }, [zapArmed]);

  useEffect(() => {
    if (view?.phase === 'game-over') navigate(`/fin/${view.code}`, { replace: true });
  }, [view?.phase, view?.code, navigate]);

  useFocusFollow(stageOf(view, caller !== null), !busy);
  useTitle(view && caller === null && awaitsMe(view) ? t.home.yourTurn : t.spoken.table(code ?? ''));

  const [screenRef, screen] = useElementSize({ width: 360, height: 640 });
  const frame = tableFrame(screen.width, screen.height);
  const [feltRef, layout] = useFeltLayout(Math.max(0, (view?.players.length ?? 1) - 1), frame.centreMax);
  const drawing = inFlight?.kind === 'draw' ? inFlight : null;
  const markCards = useRef<() => void>(null);

  if (!view || !user) {
    return (
      <>
        {/* Écoutés dès l'attente : montés avec la vue, ils rejoueraient un vieil événement. */}
        <TableSounds you={null} />
        <Centered error={error}>{error ?? t.table.connecting}</Centered>
      </>
    );
  }

  const round = view.round;
  const pendingSeat = view.phase === 'dealing' ? round?.dealerSeat : round?.currentSeat;
  const pending = view.players.find((p) => p.seat === pendingSeat) ?? null;
  const myTurn = pending?.id === view.you && caller === null;
  const shortDeal = frame.side || !dealFits(layout, view.players.length);
  const canDiscard = view.phase === 'playing' && myTurn && round?.turnStep === 'discard';

  const hand = round?.myHand ?? [];
  const total = handValue(hand);
  const me = view.players.find((p) => p.id === view.you) ?? null;
  /** Le pseudo d'un joueur, ou trois points si la vue ne le connaît plus. */
  const pseudoOf = (id: string) => view.players.find((p) => p.id === id)?.pseudo ?? '…';

  const toggle = (id: string) => {
    vibrate('tap');
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  };

  const discard = async () => {
    if (selected.length === 0) return;
    // Le son et l'haptique partent avec le geste, pas avec la réponse : c'est
    // le doigt qui doit être récompensé, pas le réseau.
    play('discard');
    vibrate('play');
    markCards.current?.();
    setSelected([]);
    await playMove('game:discard', { cardIds: selected }, { kind: 'discard', cardIds: selected });
  };

  const draw = async (from: { source: 'stock' } | { source: 'discard'; cardId: string }) => {
    play('draw');
    vibrate('play');
    markCards.current?.();
    await playMove('game:draw', from, {
      kind: 'draw',
      from: from.source,
      cardId: from.source === 'discard' ? from.cardId : undefined,
    });
  };

  const zap = async (event: MouseEvent) => {
    if (!zapArmed) {
      // `detail` compte les clics d'un pointeur : zéro, c'est le clavier ou un
      // lecteur d'écran. Entendre la question prend déjà les trois secondes.
      setZapArmed(event.detail === 0 ? 12_000 : 3_000);
      say(t.spoken.confirmZap);
      return;
    }
    setZapArmed(0);
    await playMove('game:zap', undefined, { kind: 'zap' });
  };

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
            {/*
              Le menu : la porte de sortie, et tout ce qui n'est pas un coup de jeu.

              Décalé sous l'encoche, et douze pixels plus loin. `viewport-fit=cover`
              fait monter la page jusqu'au bord physique de l'écran : sur un iPhone,
              ce bouton — la seule sortie de la table — passait dessous ; ailleurs,
              à quatre pixels du bord, il semblait tomber de l'écran.
            */}
            <div className="absolute top-[var(--zz-edge-top)] left-3 z-20">
              <button
                type="button"
                onClick={() => setShowMenu(true)}
                aria-label={t.table.menu}
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-storm-950/60 text-paper-300"
              >
                <IconBack />
              </button>
            </div>

            {/*
              Mon score, et ce qui me sépare de la sortie.

              Il n'apparaissait nulle part pendant le jeu : on ne le voyait qu'à la
              donne, et seulement quand c'était à soi de donner. Or c'est le chiffre
              qui commande la décision centrale du jeu — annoncer à 5, c'est risquer
              +30. À 60 points le pari est ordinaire ; à 85, il est mortel, et il
              faut le savoir **au moment de le prendre**, pas au décompte.

              En face du menu, dans l'autre coin : deux repères fixes qui encadrent
              le tapis, et rien au milieu où se jouent les cartes.
            */}
            {me && !me.eliminated && view.phase !== 'lobby' && (
              <div
                className="absolute top-[var(--zz-edge-top)] right-3 z-20 flex flex-col items-end"
              >
                {/*
                  Lisible, mais pas annoncé.

                  Un `role="status"` en aurait fait une région vivante, relue à
                  chaque rendu — soit plusieurs fois par tour pour un chiffre qui ne
                  bouge qu'une fois par manche. C'est du bruit pour un lecteur
                  d'écran, et cela entrait en concurrence avec le bandeau de tour,
                  qui est la seule chose qui doive vraiment s'annoncer ici. Le
                  libellé porte donc la phrase complète, et on la lit quand on va
                  la chercher.
                */}
                <span
                  // Un `span` nu n'a pas droit à un libellé : les lecteurs d'écran l'ignorent.
                  role="img"
                  aria-label={t.table.myScoreSpoken(me.totalScore, ELIMINATION_SCORE - me.totalScore)}
                  className={`flex h-11 items-center rounded-xl px-2.5 font-display text-sm font-bold tabular-nums ${
                    ELIMINATION_SCORE - me.totalScore <= 15
                      ? 'zz-alert bg-danger-solid text-white'
                      : ELIMINATION_SCORE - me.totalScore <= 30
                        ? 'bg-storm-950/60 text-flash-300'
                        : 'bg-storm-950/60 text-paper-300'
                  }`}
                >
                  {t.table.myScore(me.totalScore, ELIMINATION_SCORE)}
                </span>
              </div>
            )}

            {showTutorial && view.phase !== 'game-over' && (
              <FirstTimeTutorial variants={view.variants} onClose={() => setShowTutorial(false)} />
            )}

            {showMenu && (
              <TableMenu
                view={view}
                onClose={() => setShowMenu(false)}
                onPause={async (away) => {
                  setShowMenu(false);
                  await send('game:away', { away });
                }}
                onMenu={async () => {
                  setShowMenu(false);
                  // On garde sa place, on la met en pause : la table continue de
                  // tourner à son rythme au lieu d'attendre trente secondes par tour.
                  if (view.phase !== 'game-over') await send('game:away', { away: true });
                  setError(null);
                  navigate('/');
                }}
                onQuit={async () => {
                  setShowMenu(false);
                  // Un départ définitif ne se suppose pas : sans l'accord du
                  // serveur, on reste à table et le bandeau dit pourquoi.
                  if (!(await send('room:forfeit'))) return;
                  setError(null);
                  navigate('/');
                }}
              />
            )}

            {round && view.phase !== 'dealing' && <PlayerSeats view={view} layout={layout} bubbles={bubbles} />}
            {round && view.phase === 'playing' && (
              <TableCentre
                layout={layout}
                stockCount={round.stockCount}
                discardPileCount={round.discardPileCount}
                lastDiscard={round.lastDiscard}
                author={authorOf(view, round.lastDiscard?.playerId)}
                taken={drawing?.cardId}
                drawOptions={round.drawOptions}
                onDrawStock={() => void draw({ source: 'stock' })}
                onDrawDiscard={(id) => void draw({ source: 'discard', cardId: id })}
                busy={busy}
                openRuns={view.variants.pickMiddle === true}
              />
            )}

            {view.phase === 'dealing' && (
              <div
                className="zz-scroll absolute inset-0 overflow-y-auto"
                // Ce qui défile s'arrête à la ligne d'état, au lieu de passer dessous.
                style={shortDeal ? { bottom: STATUS_H } : undefined}
              >
                {round?.dealChoices ? (
                  <DealPicker
                    view={view}
                    onDeal={(handSize) => void send('game:deal', { handSize })}
                    busy={busy}
                    compact={shortDeal}
                  />
                ) : (
                  <DealWaiting dealerPseudo={pending?.pseudo ?? '…'} />
                )}
              </div>
            )}

            {showLog && round && <PassedCards view={view} onClose={() => setShowLog(false)} />}

            {/*
              La ligne d'annonce, juste au-dessus de la ligne d'état — sauf pendant
              le décompte, où elle passait par-dessus la feuille des scores et
              barrait le nom d'un joueur au moment précis où on lisait sa main. Et
              sauf pendant le suspense : elle dirait le verdict avant le verdict.
            */}
            {view.phase !== 'round-scoring' && caller === null && (
              <div className="absolute inset-x-0" style={{ bottom: STATUS_H }}>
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
          <div
            data-side={frame.side}
            className={`zz-hand shrink-0 bg-storm-800/80 ${
              frame.side
                ? 'flex flex-col overflow-y-auto rounded-l-2xl pb-3'
                : 'rounded-t-2xl pb-[max(0.75rem,env(safe-area-inset-bottom))]'
            } ${myTurn && !iAmAway ? 'zz-hand-live' : ''}`}
            style={frame.side ? { width: frame.panelW } : undefined}
          >
            {/*
              Ma propre pause passe avant tout le reste : tant qu'elle dure, savoir
              de qui c'est le tour n'a aucun intérêt — mes tours ne m'attendent pas.
            */}
            {iAmAway ? (
              <button
                type="button"
                onClick={() => void send('game:away', { away: false })}
                // Plein largeur et ambre vif : le bandeau est déjà maximalement
                // visible, une pulsation par-dessus n'ajoutait qu'un signal de plus
                // à un écran qui en comptait déjà cinq.
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-t-2xl bg-flash-400 px-3 py-1.5 text-sm font-bold text-storm-950"
              >
                {t.table.pausedBanner} · <span className="underline">{t.table.resume}</span>
              </button>
            ) : (
              /*
                Le bandeau se tait quand l'écran le dit déjà.

                Pendant ma propre donne, « À vous de donner » s'écrivait deux fois :
                en titre du choix, au milieu du tapis, et de nouveau ici trois cents
                pixels plus bas. Le bandeau existe pour nommer ce qu'on ne voit pas —
                le tour d'un autre, l'étape en cours. Face à un écran qui ne parle
                que de ça, il ne fait que répéter, et une interface qui se répète
                apprend au joueur à ne plus la lire.
              */
              !(view.phase === 'dealing' && myTurn) && (
                <TurnBanner view={view} myTurn={myTurn} pending={pending} caller={caller} />
              )
            )}
            {view.phase !== 'round-scoring' && (
              <HandArea
                view={view}
                selected={selected}
                onToggle={toggle}
                interactive={canDiscard && !busy}
                onDiscard={discard}
                onZap={zap}
                zapArmed={zapArmed > 0}
                busy={busy}
                total={total}
                dealing={dealing}
                frame={frame}
              />
            )}
          </div>
        )}

        <CardSky view={view} drawing={drawing?.from === 'stock'} layout={layout} mark={markCards} />

        {/*
          Le refus d'un coup doit s'entendre autant que se voir.

          Un joueur qui pose une combinaison illégale regarde sa main, pas le bas
          de l'écran : le bandeau apparaissait derrière son pouce et il retapait
          le même coup. `role="alert"` le fait lire à voix haute par le lecteur
          d'écran, la vibration d'échec le signale sans regarder, et la secousse
          attire l'œil là où le message est.
        */}
        {error && (
          <div role="alert" className="zz-fade-up zz-shake fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md">
            <button
              type="button"
              onClick={() => setError(null)}
              className="w-full rounded-xl bg-danger-solid px-4 py-3 text-sm font-medium text-white shadow-lg"
            >
              {error}
            </button>
          </div>
        )}
      </div>
    </>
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

function HandArea({
  view,
  selected,
  onToggle,
  interactive,
  onDiscard,
  onZap,
  zapArmed,
  busy,
  total,
  dealing,
  frame,
}: {
  view: GameView;
  selected: string[];
  onToggle: (id: string) => void;
  interactive: boolean;
  onDiscard: () => void;
  onZap: (event: MouseEvent) => void;
  zapArmed: boolean;
  busy: boolean;
  total: number;
  dealing: boolean;
  frame: TableFrame;
}) {
  const t = useT();
  const round = view.round;
  const hand = round?.myHand ?? [];
  const canZap = round?.canZap ?? false;

  return (
    <div className={`mx-auto flex w-full flex-col gap-2 ${frame.side ? 'my-auto' : ''}`} style={{ maxWidth: frame.handW }}>
      <HandFan
        hand={hand}
        selected={selected}
        onToggle={onToggle}
        interactive={interactive}
        variants={view.variants}
        width={frame.handW}
        cardMax={frame.cardMax}
        compact={frame.side}
        dealing={dealing}
      />

      {/*
        Hauteur fixe : le tapis prend ce que ce panneau lui laisse. Armé, ZapZap
        passait sur trois lignes et toute la table remontait entre les deux appuis
        — le pari le plus cher du jeu se confirmait sur une cible mouvante.
      */}
      <div className={`mx-auto flex w-full max-w-[480px] gap-3 px-3 ${view.phase === 'playing' ? 'h-[52px]' : ''}`}>
        {/*
          L'annonce est à part, en ambre, et en deux temps : un raté coûte 30
          points, un pari pareil ne se déclenche pas d'un pouce qui glisse. Le
          premier tap arme, le second confirme, et tout se désarme en trois
          secondes ou au changement de tour.
        */}
        {canZap && (
          <button
            type="button"
            onClick={onZap}
            disabled={busy}
            className={`zz-zap flex w-32 flex-none flex-col items-center justify-center rounded-xl font-display leading-tight font-bold transition-transform active:scale-[0.98] disabled:opacity-50 ${
              zapArmed ? 'bg-danger-solid text-white' : 'bg-flash-400 text-storm-950'
            }`}
          >
            {zapArmed ? (
              <>
                <span>{t.felt.confirm}</span>{' '}
                <span className="text-[11px] whitespace-nowrap">{t.felt.atStake(total)}</span>
              </>
            ) : (
              t.table.zap(total)
            )}
          </button>
        )}
        {/*
          Hors du temps de jeu — la donne, le décompte —, le bouton disparaît au
          lieu de rester grisé. Un bouton éteint invite quand même à appuyer, et
          on l'appuie : pendant le décompte, « Défausser » était le geste le plus
          visible de l'écran alors qu'il n'y avait rien à défausser.
        */}
        {view.phase === 'playing' && (
          <button
            type="button"
            onClick={onDiscard}
            disabled={!interactive || selected.length === 0 || busy}
            aria-describedby={selected.length > 0 ? HINT_ID : undefined}
            className="flex-1 rounded-xl bg-volt-500 font-display text-lg font-bold text-storm-950 transition-transform active:scale-[0.98] disabled:opacity-40"
          >
            {t.table.discardAction}
          </button>
        )}
      </div>
    </div>
  );
}

/** Qui a posé les cartes visibles au centre — `null` pour la carte de la donne. */
function authorOf(view: GameView, playerId: string | undefined) {
  if (!playerId) return null;
  const player = view.players.find((p) => p.id === playerId);
  if (!player) return null;
  return { avatar: player.avatar, photo: player.photo, pseudo: player.pseudo, isMe: player.id === view.you };
}

/**
 * Le bandeau de tour : qui joue, et ce qu'il doit faire.
 *
 * Il est collé au-dessus de la main — là où le regard revient entre deux coups —
 * plutôt qu'au milieu de l'écran. Quand c'est mon tour il prend la couleur
 * d'accent sur toute la largeur : impossible de croire qu'on attend quelqu'un
 * d'autre. Quand ce n'est pas mon tour, il porte l'avatar de celui qu'on attend,
 * pour que le nom du bandeau et l'anneau sur le tapis désignent visiblement la
 * même personne.
 *
 * Il porte aussi le rappel de ma propre pose pendant que je pioche : mes cartes
 * ont quitté ma main mais ne sont pas encore au centre, et sans ce rappel elles
 * n'existaient nulle part.
 */
function TurnBanner({
  view,
  myTurn,
  pending,
  caller,
}: {
  view: GameView;
  myTurn: boolean;
  pending: Player | null;
  /** Quelqu'un vient d'annoncer : plus personne ne joue, on attend le verdict. */
  caller: string | null;
}) {
  const t = useT();
  const round = view.round;
  const announcer = view.players.find((p) => p.id === caller) ?? null;
  if (announcer) pending = announcer;
  const myPose = round?.pendingDiscard?.playerId === view.you ? round.pendingDiscard : null;

  let text: string;
  if (announcer) {
    text = `${announcer.pseudo} ${t.recap.announces}`;
  } else if (view.phase === 'dealing') {
    text = myTurn ? t.table.yourDeal : t.table.theirDeal(pending?.pseudo ?? '…');
  } else if (view.phase === 'round-scoring') {
    text = t.table.roundOver;
  } else if (myTurn) {
    text = round?.turnStep === 'discard' ? t.table.yourTurnDiscard : t.table.yourTurnDraw;
  } else {
    text = t.table.theirTurn(pending?.pseudo ?? '…');
  }

  const hint =
    !myTurn && !announcer && view.phase === 'playing'
      ? round?.turnStep === 'discard'
        ? t.table.heDiscards
        : t.table.heDraws
      : null;

  return (
    <div
      // Muet pour le lecteur d'écran : le narrateur dit le tour, une seule fois.
      data-turn={myTurn ? 'mine' : 'theirs'}
      // `relative z-10` : les cartes de la donne s'animent depuis le tapis et
      // passaient par-dessus le bandeau, illisible pendant une seconde.
      /*
        Le tour se dit ici, il s'éclaire ailleurs.

        Plein cyan sur toute la largeur, ce bandeau écrasait le bouton
        « Défausser » — le seul élément qu'on doive réellement toucher. Il porte
        maintenant le texte en cyan sur le fond du panneau ; c'est le panneau
        lui-même qui s'allume (`zz-hand-live`), ce qui désigne la zone d'action
        au lieu de la concurrencer.
      */
      className={`relative z-10 flex min-h-9 items-center justify-center gap-2 rounded-t-2xl px-3 py-1.5 text-sm font-bold transition-colors ${
        myTurn ? 'bg-storm-900/60 text-volt-300' : 'bg-storm-900/80 text-paper-100'
      }`}
    >
      {!myTurn && pending && <Avatar emoji={pending.avatar} photo={pending.photo} size={20} tone="bare" />}
      <span className="truncate">{text}</span>
      {hint && <span className="shrink-0 text-xs font-medium text-paper-300">· {hint}</span>}
      {myPose && (
        // Quand la place manque, c'est le rappel qui cède : la consigne d'abord.
        <span className="flex min-w-0 shrink-[99] items-center gap-1.5">
          <span className="truncate text-xs font-medium">{t.table.youPlayedShort}</span>
          <MiniCards cards={myPose.combo.cards} size={11} />
        </span>
      )}
    </div>
  );
}

/** Même porte de sortie qu'au salon : un message d'erreur seul enferme. */
function Centered({ children, error }: { children: React.ReactNode; error?: string | null }) {
  const t = useT();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center text-paper-300">
      <p>{children}</p>
      {error && (
        <Link to="/" className="min-h-11 rounded-xl bg-storm-700 px-5 py-3 text-sm font-medium text-paper-100">
          {t.table.backHome}
        </Link>
      )}
    </div>
  );
}
