import { useMemo } from 'react';
import { ELIMINATION_SCORE, isBotId, type EmoteId, type GameView, type Player } from '@zapzap/shared';
import { lengthOf, useLastSeconds } from '../hooks/useTurnClock';
import { useT } from '../i18n';
import { Avatar } from './Avatar';
import { MiniCards } from './CardFace';
import { EMOTE_GLYPHS } from './LiveFeedback';
import { othersAt } from './PlayerSheet';
import type { FeltLayout } from './tableLayout';

/**
 * Les adversaires autour du tapis.
 *
 * Trois informations, et pas une de plus : qui c'est, **combien de cartes il
 * tient**, et son score. Le nombre de cartes est la seule donnée publique qui
 * permette d'évaluer le danger avant d'annoncer — c'est le cœur du jeu, il doit
 * se lire sans effort, d'où la pastille chiffrée plutôt qu'un empilement de dos
 * de cartes qu'il faudrait compter.
 *
 * Deux ajouts qui répondent à la même question — *qui joue, et qui a posé quoi* :
 *
 *  - l'anneau du tour entoure l'avatar de celui dont c'est le tour et **se vide
 *    avec son temps**. C'est la convention des jeux de cartes en ligne : le
 *    joueur actif n'est pas signalé quelque part, il est signalé *sur lui* ;
 *  - la pose en cours s'affiche **sous le siège de son auteur**, le temps qu'il
 *    pioche. Avant, elle n'apparaissait au centre qu'une fois son tour fini :
 *    on voyait les cartes changer sans jamais voir qui les avait mises.
 */

/**
 * En dessous, les pastilles s'écartent du visage.
 *
 * À six sur un petit téléphone il fait 30 px : PAUSE, le D du donneur et le
 * nombre de cartes en cachaient plus de la moitié, et c'est à lui seul qu'on
 * reconnaît un ami. Chacune prend donc son coin et déborde sur le côté, où le
 * siège a de la place, et la pause se dit par son pictogramme.
 */
const SMALL_FACE = 48;

export interface PlayerSeatsProps {
  view: GameView;
  layout: FeltLayout;
  /** Émote en cours par joueur — rendue en bulle au-dessus du siège. */
  bubbles?: Record<string, EmoteId>;
  /** Un adversaire a été touché : de quoi le masquer ou le signaler. */
  onPlayer?: (id: string) => void;
}

export function PlayerSeats({ view, layout, bubbles = {}, onPlayer }: PlayerSeatsProps) {
  const opponents = orderedOpponents(view);
  const humans = othersAt(view);

  return (
    <>
      {opponents.map((player, i) => {
        const seat = layout.seats[i];
        if (!seat) return null;
        return (
          <Seat
            key={player.id}
            player={player}
            view={view}
            layout={layout}
            x={seat.x}
            y={seat.y}
            width={seat.w}
            cards={view.round?.handCounts[player.id] ?? 0}
            bubble={bubbles[player.id] ?? null}
            onTouch={onPlayer && humans.includes(player) ? () => onPlayer(player.id) : undefined}
          />
        );
      })}
    </>
  );
}

/**
 * Les adversaires dans l'ordre du tour à partir de moi.
 *
 * Sans cette rotation, chacun verrait la table dans l'ordre des sièges du
 * serveur : le joueur qui suit ne serait pas au même endroit pour tout le
 * monde, et « c'est à ton voisin de gauche » perdrait tout sens.
 */
export function orderedOpponents(view: GameView): Player[] {
  const me = view.players.find((p) => p.id === view.you);
  if (!me) return view.players;
  const n = view.players.length;
  const ordered: Player[] = [];
  for (let i = 1; i < n; i++) {
    const player = view.players.find((p) => p.seat === (me.seat + i) % n);
    if (player) ordered.push(player);
  }
  return ordered;
}

/**
 * L'anneau du tour : le temps qui reste, tracé autour de l'avatar.
 *
 * Un simple halo disait « c'est à lui » ; il ne disait pas « il lui reste dix
 * secondes ». L'anneau se vide, passe à l'ambre sur la fin, et reste plein
 * quand la table joue sans minuteur — la même pièce sert aux deux rythmes.
 */
function TurnRing({ size, deadline }: { size: number; deadline: number | null }) {
  const urgent = useLastSeconds(deadline) !== null;
  const length = useMemo(() => (deadline === null ? 0 : lengthOf(deadline)), [deadline]);
  const stroke = Math.max(2.5, size * 0.07);

  /*
   * Deux demi-anneaux qui tournent derrière leur moitié de fenêtre.
   *
   * Un tracé SVG qu'on raccourcit se repeint à chaque image ; une rotation, le
   * compositeur s'en charge seul. L'anneau peut donc se vider pendant tout le
   * tour sans réveiller le reste de la page.
   */
  return (
    <span
      key={deadline}
      className="pointer-events-none absolute -inset-1"
      style={{ '--zz-length': `${length}ms`, '--zz-stroke': `${stroke}px` } as React.CSSProperties}
      aria-hidden="true"
    >
      <span className="absolute inset-0 rounded-full border-[length:var(--zz-stroke)] border-storm-600" />
      {(['left', 'right'] as const).map((side) => (
        <span
          key={side}
          className={`absolute inset-y-0 w-1/2 overflow-hidden ${side === 'left' ? 'left-0' : 'right-0'}`}
        >
          <span
            className={`block h-full border-[length:var(--zz-stroke)] ${
              side === 'left' ? 'origin-right rounded-l-full border-r-0' : 'origin-left rounded-r-full border-l-0'
            } ${urgent ? 'border-flash-400' : 'border-volt-400'} ${deadline === null ? '' : `zz-ring-${side}`}`}
          />
        </span>
      ))}
    </span>
  );
}

function Seat({
  player,
  view,
  layout,
  x,
  y,
  width,
  cards,
  bubble,
  onTouch,
}: {
  player: Player;
  view: GameView;
  layout: FeltLayout;
  x: number;
  y: number;
  width: number;
  cards: number;
  bubble: EmoteId | null;
  onTouch?: () => void;
}) {
  const t = useT();
  const round = view.round;
  const isPending =
    round !== null &&
    ((view.phase === 'dealing' && player.seat === round.dealerSeat) ||
      (view.phase === 'playing' && player.seat === round.currentSeat));
  const isDealer = round !== null && player.seat === round.dealerSeat;
  const small = layout.avatar < SMALL_FACE;
  const absent = player.away || (!player.connected && !isBotId(player.id));
  // La pose qu'il vient de faire et qui n'est pas encore passée au centre.
  const posing = round?.pendingDiscard?.playerId === player.id ? round.pendingDiscard : null;

  return (
    <div
      // Repliée à côté du talon, sa pose passe devant : il en cachait un bout.
      className={`absolute flex flex-col items-center ${posing && !layout.showPileLabels ? 'z-10' : ''}`}
      style={{
        left: x,
        top: y,
        width,
        transform: 'translate(-50%, -50%)',
      }}
    >
      <div className="relative">
        {isPending && <TurnRing size={layout.avatar} deadline={view.turnDeadline ?? null} />}
        {bubble && (
          <span
            className="zz-zap absolute -top-6 left-1/2 z-10 -translate-x-1/2 rounded-full bg-paper-50 px-1.5 py-0.5 text-base shadow-lg"
            role="img"
            aria-label={t.feed.reacts(player.pseudo)}
          >
            {EMOTE_GLYPHS[bubble]}
          </span>
        )}
        {/* La lueur vit sur une enveloppe : `Avatar` rogne ce qui dépasse de sa pastille. */}
        <div
          data-fly={`seat:${player.id}`}
          className={`flex rounded-full ${isPending ? 'zz-turn' : ''} ${
            /*
             * Un absent se voit : la table doit savoir qu'on l'attend pour rien
             * plutôt que de croire qu'il réfléchit. Il est cerclé d'un tireté et
             * perd ses couleurs, mais il ne pâlit pas : à 40 % d'opacité, aucun
             * visage ne se détachait plus de sa pastille. Le tireté reste seul à le
             * dire pour un avatar déjà gris.
             *
             * Ceux qui attendent leur tour ne pâlissent pas non plus. L'anneau, la
             * lueur et le nom sur fond plein désignent le joueur actif.
             */
            absent ? 'outline-2 outline-paper-300 outline-dashed' : ''
          }`}
        >
          <Avatar
            emoji={player.avatar}
            photo={player.photo}
            size={layout.avatar}
            className={absent ? 'grayscale' : undefined}
          />
        </div>

        {/*
          Cartes en main : l'indicateur de danger.

          C'est la seule information publique qui permette d'évaluer le risque
          avant d'annoncer, et elle se lit d'autant plus vite qu'elle est
          colorée. Deux cartes ou moins, l'adversaire peut annoncer au prochain
          tour : la pastille passe au rouge et pulse. Le chiffre seul obligeait
          à faire le tour de la table et à comparer.
        */}
        <span
          className={`absolute ${small ? '-right-2' : '-right-1'} -bottom-1 flex min-w-5 items-center justify-center rounded-full px-1 text-xs font-bold ${
            cards <= 2
              ? 'zz-alert bg-danger-solid text-white'
              : cards <= 4
                ? 'bg-flash-400 text-storm-950'
                : 'bg-volt-500 text-storm-950'
          }`}
          aria-hidden="true"
        >
          {cards}
        </span>

        {/*
          En pause : la table doit savoir qu'elle joue contre un robot sur ce
          siège. Le cacher serait mentir sur qui joue — et le rythme régulier du
          remplaçant trahirait l'absence de toute façon.
        */}
        {player.away &&
          (small ? (
            <span
              className="absolute -top-1 -right-2 flex h-4 w-4 items-center justify-center gap-0.5 rounded-full bg-storm-950 text-flash-300"
              title={t.table.pausedBanner}
              aria-hidden="true"
              data-paused
            >
              <span className="h-2 w-0.5 rounded-full bg-current" />
              <span className="h-2 w-0.5 rounded-full bg-current" />
            </span>
          ) : (
            <span
              className="absolute -top-1 left-1/2 -translate-x-1/2 rounded-full bg-storm-950/90 px-1.5 text-xs font-bold text-flash-300"
              title={t.table.pausedBanner}
            >
              {t.table.paused}
            </span>
          ))}

        {isDealer && (
          <span
            // En pause, le haut d'un grand siège est pris par l'étiquette qui le dit.
            className={`absolute ${small ? '-left-2' : '-left-1'} flex h-4 w-4 items-center justify-center rounded-full bg-flash-400 text-xs font-bold text-storm-950 ${
              player.away && !small ? '-bottom-1' : '-top-1'
            }`}
            title={t.table.dealer}
            aria-hidden="true"
          >
            D
          </span>
        )}
      </div>

      {layout.showName && (
        <span
          // `mt-2` et non `mt-1` : la pastille du nombre de cartes déborde sous
          // l'avatar, et le pseudo du joueur actif — désormais sur fond plein —
          // venait la chevaucher. Sans fond, pas de marge : deux lettres de plus.
          className={`mt-2 max-w-full truncate text-xs leading-4 ${
            isPending ? 'rounded-full bg-volt-500 px-1 font-bold text-storm-950' : 'text-paper-100'
          }`}
        >
          {player.pseudo}
        </span>
      )}
      {/*
        Le score, et surtout à quelle distance du couperet.

        C'est l'information qui commande toutes les décisions de la table, et
        elle n'était qu'un nombre gris parmi d'autres. Or un joueur à 92 points
        ne joue plus du tout le même jeu qu'un joueur à 10 : il ne peut plus
        encaisser une manche ordinaire, il doit annoncer, et *tout le monde* a
        intérêt à le savoir — le score de chacun est public depuis toujours,
        c'est un jeu à information ouverte sur ce point.

        Un carton rouge à moins de quinze points de la sortie, ambre à moins de
        trente. Le seuil vient du jeu lui-même : trois figures en main, c'est
        30 points, soit exactement ce qu'une annonce ratée coûte.
      */}
      <span
        className={`rounded-full px-1.5 text-xs leading-4 whitespace-nowrap ${layout.showName ? '' : 'mt-2'} ${
          player.eliminated
            ? 'text-paper-300'
            : ELIMINATION_SCORE - player.totalScore <= 15
              ? 'bg-danger-solid font-bold text-white'
              : ELIMINATION_SCORE - player.totalScore <= 30
                ? 'font-bold text-flash-300'
                : 'text-paper-300'
        }`}
      >
        {player.expelled
          ? t.table.expelled
          : player.forfeited
            ? t.table.left
            : player.eliminated
              ? t.table.eliminated
              : t.table.pt(player.totalScore)}
      </span>

      {/*
        Ce qu'il vient de poser, attaché à lui.

        C'est l'attribution que le centre du tapis ne peut pas donner : au
        centre, les cartes sont là, mais rien ne dit de quelle main elles
        sortent. Ici, la pose est sous son avatar tant qu'il n'a pas pioché.
      */}
      {posing && (
        <span
          data-pose
          className="absolute top-full left-1/2 z-10 mt-0.5 flex w-max rounded-xl bg-storm-950/90 px-1.5 py-0.5 ring-1 ring-volt-400/60"
          // Au bord de l'écran, une longue suite sortait par le côté, et ses
          // premières cartes avec elle. Elle se décale ; sur un tapis serré, où
          // elle couvrirait les tas, elle passe à la ligne.
          style={{
            maxWidth: layout.showPileLabels ? layout.width - 8 : 2 * (Math.min(x, layout.width - x) - 4),
            translate: `clamp(${4 - x}px, -50%, ${layout.width - 4 - x}px - 100%)`,
          }}
        >
          <MiniCards cards={posing.combo.cards} wrap />
        </span>
      )}

      <span className="sr-only">
        {t.table.seatSummary(player.pseudo, cards, player.totalScore)}
        {/* Le danger se dit aussi : un lecteur d'écran ne voit pas le rouge. */}
        {!player.eliminated && ELIMINATION_SCORE - player.totalScore <= 15
          ? t.table.nearOut(ELIMINATION_SCORE - player.totalScore)
          : ''}
        {cards <= 2 ? t.table.canZap : ''}
        {player.expelled
          ? t.table.wasExpelled
          : player.forfeited
            ? t.table.hasLeft
            : player.eliminated
              ? t.table.isEliminated
              : ''}
        {player.away ? t.table.isPaused : ''}
        {isPending ? t.table.itsTheirTurn : ''}
      </span>

      {/*
        Tout le siège se touche, visage, nom et score : le visage seul fait 30 px.
        Au clavier, on passe par le menu de la table, qui mène au même endroit —
        cinq arrêts de plus entre la main et la pioche se paieraient à chaque tour.
      */}
      {onTouch && (
        <button
          type="button"
          tabIndex={-1}
          onClick={onTouch}
          aria-label={t.parcours.aboutPlayer(player.pseudo)}
          className="absolute inset-0 rounded-xl"
        />
      )}
    </div>
  );
}
