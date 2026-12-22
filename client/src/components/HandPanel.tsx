import type { MouseEvent } from 'react';
import { handValue, type Card, type GameView, type Player } from '@zapzap/shared';
import { useT } from '../i18n';
import { useGame } from '../store/game';
import { Avatar } from './Avatar';
import { Button } from './Button';
import { MiniCards } from './CardFace';
import { HandFan, HINT_ID } from './HandFan';
import type { TableFrame } from './tableLayout';

/** Ce que la main sait faire : choisir, poser, annoncer. */
export interface HandMoves {
  selected: string[];
  onToggle: (id: string) => void;
  onDiscard: () => Promise<void>;
  onZap: (event: MouseEvent) => Promise<void>;
  zapArmed: boolean;
}

/** La main, coiffée du bandeau de tour — ou de celui de ma pause. */
export function HandPanel({
  view,
  myTurn,
  pending,
  caller,
  paused,
  dealing,
  frame,
  moves,
}: {
  view: GameView;
  myTurn: boolean;
  pending: Player | null;
  /** Quelqu'un vient d'annoncer : plus personne ne joue, on attend le verdict. */
  caller: string | null;
  /** Je suis en pause : un robot joue mes tours. */
  paused: boolean;
  dealing: boolean;
  frame: TableFrame;
  moves: HandMoves;
}) {
  const t = useT();
  const send = useGame((s) => s.send);

  return (
    <div
      data-side={frame.side}
      className={`zz-hand shrink-0 bg-storm-800/80 ${
        frame.side
          ? 'flex flex-col overflow-y-auto rounded-l-2xl pb-3'
          : 'rounded-t-2xl pb-[max(0.75rem,env(safe-area-inset-bottom))]'
      } ${myTurn && !paused ? 'zz-hand-live' : ''}`}
      style={frame.side ? { width: frame.panelW } : undefined}
    >
      {/*
        Ma propre pause passe avant tout le reste : tant qu'elle dure, savoir
        de qui c'est le tour n'a aucun intérêt — mes tours ne m'attendent pas.
      */}
      {paused ? (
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
        <HandArea view={view} myTurn={myTurn} dealing={dealing} frame={frame} moves={moves} />
      )}
    </div>
  );
}

/** Mes cartes, et les deux boutons qui les jouent. */
function HandArea({
  view,
  myTurn,
  dealing,
  frame,
  moves: { selected, onToggle, onDiscard, onZap, zapArmed },
}: {
  view: GameView;
  myTurn: boolean;
  dealing: boolean;
  frame: TableFrame;
  moves: HandMoves;
}) {
  const t = useT();
  const busy = useGame((s) => s.busy);
  const round = view.round;
  const hand = round?.myHand ?? [];
  const total = handValue(hand);
  const canZap = round?.canZap ?? false;
  const interactive = view.phase === 'playing' && myTurn && round?.turnStep === 'discard' && !busy;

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
            className={`zz-zap flex w-34 flex-none flex-col items-center justify-center rounded-xl font-display leading-tight font-bold transition-transform active:scale-[0.98] disabled:opacity-50 ${
              zapArmed ? 'bg-danger-solid text-white' : 'bg-flash-400 text-storm-950'
            }`}
          >
            {zapArmed ? (
              <>
                <span>{t.felt.confirm}</span>{' '}
                <span className="text-xs whitespace-nowrap">{t.felt.atStake(total)}</span>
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
          <Button
            tone="primary"
            size="lg"
            onClick={onDiscard}
            disabled={!interactive || selected.length === 0}
            busy={busy}
            aria-describedby={selected.length > 0 ? HINT_ID : undefined}
            className="flex-1"
          >
            {t.table.discardAction}
          </Button>
        )}
      </div>
    </div>
  );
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
      {myPose ? <OwnPose text={text} cards={myPose.combo.cards} /> : <span className="truncate">{text}</span>}
      {hint && <span className="shrink-0 text-xs font-medium text-paper-300">· {hint}</span>}
    </div>
  );
}

/**
 * La consigne, et ce que je viens de poser si la place le permet.
 *
 * Une seule ligne se voit. Ce qui n'y tient pas passe à la suivante, donc hors
 * du cadre, d'un bloc : « vous avez posé » d'abord, les cartes ensuite. La
 * consigne reste entière, et aucun mot n'est tranché.
 */
function OwnPose({ text, cards }: { text: string; cards: Card[] }) {
  const t = useT();
  return (
    <span className="flex h-5 w-full flex-wrap justify-center gap-x-2 overflow-hidden">
      <span className="truncate">{text}</span>
      {/* Au moins large comme les cartes, au plus comme le tout ; la dernière ligne est celle qu'on voit. */}
      <span className="flex h-5 max-w-max min-w-min flex-1 flex-wrap content-end justify-end gap-x-1.5 overflow-hidden">
        <span className="text-xs leading-5 font-medium">{t.table.youPlayedShort}</span>
        <span className="flex h-5 items-center">
          <MiniCards cards={cards} />
        </span>
      </span>
    </span>
  );
}
