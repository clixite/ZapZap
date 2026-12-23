import { useState } from 'react';
import { cardId, type Card, type DrawOption, type DiscardSlot } from '@zapzap/shared';
import { vibrate } from '../haptics';
import { useTimers } from '../hooks/useTimers';
import { useT } from '../i18n';
import { Avatar } from './Avatar';
import { CardBack, CardFace, CardStack, describeCard } from './CardFace';
import { RunSpread } from './RunSpread';
import { STACK_LIFT, discardFan, labelTop, type FeltLayout, type Rect } from './tableLayout';

/**
 * Le centre du tapis : la pioche et la défausse, côte à côte.
 *
 * C'est le choix qui structure chaque tour — piocher à l'aveugle, ou prendre ce
 * qu'on a vu passer. Les deux tas sont donc de même taille et à la même
 * hauteur : rien ne doit suggérer que l'un est le geste par défaut.
 *
 * Sur une suite défaussée, seules la tête et la queue sont prenables. La règle
 * se voit avant de se lire : les deux bouts se soulèvent et portent « à
 * prendre », le milieu s'assombrit sans devenir transparent. Et qui touche quand
 * même le milieu obtient la raison, pas un silence.
 *
 * Sauf si l'hôte a ouvert toute la suite : chaque carte se prend alors, et une
 * suite trop serrée pour le doigt se déplie en grand au premier toucher. C'est
 * toujours `drawOptions` qui dit ce qui est prenable ; `openRuns` ne règle que la
 * place des cartes, qui ne doit pas bouger quand vient notre tour.
 */

export interface TableCentreProps {
  layout: FeltLayout;
  stockCount: number;
  /**
   * Ce qui dort sous la défausse — enterré, plus ramassable.
   *
   * Sert uniquement à donner son épaisseur au tas : c'est un compte, déjà
   * public, et il rend au tapis la matière qu'une carte seule ne donne pas.
   */
  discardPileCount: number;
  lastDiscard: DiscardSlot | null;
  /** La place de la pose qu'un adversaire vient de faire, avant qu'il pioche. */
  pose?: Rect | null;
  /** Qui a posé ce qui est sur la défausse. `null` pour la carte de la donne. */
  author: { avatar: string; photo?: string | null; pseudo: string; isMe: boolean } | null;
  /**
   * Celle que je viens de prendre, tant que le serveur n'a pas répondu.
   *
   * Elle est déjà dans ma main : sa place reste vide ici, sans que les autres se
   * resserrent pour un quart de seconde.
   */
  taken?: string;
  /** Cartes prenables, si c'est à moi de piocher. Sinon `null`. */
  drawOptions: DrawOption[] | null;
  onDrawStock: () => void;
  onDrawDiscard: (id: string) => void;
  busy: boolean;
  /** À cette table, toute carte d'une suite posée se prend. */
  openRuns: boolean;
}

export function TableCentre({
  layout,
  stockCount,
  discardPileCount,
  lastDiscard,
  author,
  pose = null,
  taken,
  drawOptions,
  onDrawStock,
  onDrawDiscard,
  busy,
  openRuns,
}: TableCentreProps) {
  const t = useT();
  const canDraw = drawOptions !== null && !busy;
  const takeable = new Set((drawOptions ?? []).map((o) => o.cardId));
  const discardCards = lastDiscard?.combo.cards ?? [];

  /*
   * Une pose de plusieurs cartes doit se lire comme plusieurs cartes, sans
   * jamais passer sur le talon ni sortir du feutre. Toute la géométrie est dans
   * `discardFan` : elle se balaie dans un test, écran par écran.
   */
  const fan = discardFan(layout, discardCards.length, openRuns && lastDiscard?.combo.kind === 'run');
  // Une suite qu'on peut prendre par les bouts, et par les bouts seulement.
  const endsOnly = canDraw && takeable.size > 0 && takeable.size < discardCards.length;

  /*
   * L'étiquette d'un tas s'efface sous la pose d'un adversaire, si la place
   * manque entre les deux : une bulle par-dessus un mot ne laissait lire ni l'un
   * ni l'autre. Elle revient dès qu'il a pioché. Sept pixels par lettre.
   */
  const covered = (x: number, letters: number, avatar = 0) => {
    const half = (letters * 7 + avatar) / 2;
    return pose !== null && pose.bottom > labelTop(layout) && pose.left < x + half && pose.right > x - half;
  };

  const timers = useTimers();
  const [asked, setAsked] = useState(false);
  const [shaking, setShaking] = useState<string | null>(null);
  const explain = (id: string) => {
    vibrate('tap');
    setShaking(id);
    setAsked(true);
    timers.set('why', WHY_MS, () => setAsked(false));
  };

  /** Une suite trop serrée pour le doigt, dépliée en grand le temps de choisir. */
  const crowded = canDraw && fan.tight;
  const [spread, setSpread] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);
  // Le tour est passé : la suite suivante ne doit pas se déplier toute seule.
  if (spread !== null && !crowded) setSpread(null);
  const unfold = (id: string) => {
    vibrate('tap');
    setSpread(id);
    setSettling(true);
    timers.set('settle', SETTLE_MS, () => setSettling(false));
  };
  const take = (id: string) => {
    if (settling) return;
    setSpread(null);
    onDrawDiscard(id);
  };

  return (
    <>
      <Pile
        x={layout.stock.x}
        y={layout.stock.y}
        slotH={layout.cardH + STACK_LIFT}
        showLabel={layout.showPileLabels}
        covered={covered(layout.stock.x, t.table.stock.length)}
        label={t.table.stock}
        caption={t.table.cardsLeft(stockCount)}
      >
        <button
          type="button"
          data-stock
          onClick={canDraw ? onDrawStock : undefined}
          disabled={!canDraw}
          aria-label={t.table.drawBlind(stockCount)}
          className={`block rounded-lg transition-transform ${canDraw ? 'zz-turn active:scale-95' : ''}`}
        >
          {/*
            L'épaisseur du talon est une information, pas une décoration : elle
            dit combien de tours restent avant le remélange, et le remélange
            remet à zéro tout le comptage de la manche.
          */}
          <CardStack width={layout.cardW} count={stockCount}>
            <span data-fly="stock" className="block">
              <CardBack width={layout.cardW} />
            </span>
          </CardStack>
        </button>
      </Pile>

      <Pile
        x={fan.x}
        y={layout.discard.y}
        // L'étiquette ne dit que « Volt » : à l'oreille, il manque de quoi l'on parle.
        name={author === null ? t.table.discard : `${t.table.discard} — ${author.isMe ? t.table.youPlayed : author.pseudo}`}
        labelW={fan.labelW}
        labelDx={fan.labelX - fan.x}
        slotH={layout.cardH + STACK_LIFT}
        showLabel={layout.showPileLabels}
        covered={
          author && !author.isMe
            ? covered(fan.labelX, author.pseudo.length, 24)
            : covered(fan.labelX, (author ? t.table.youPlayed : t.table.turnedUp).length)
        }
        /*
         * L'étiquette dit *qui*, pas *quoi*.
         *
         * « Défausse » était une évidence — on voit bien que c'est la défausse.
         * Ce qu'on ne voyait pas, c'est de quelle main ces cartes sortent, et
         * c'est pourtant l'information dont dépend tout le comptage : ramasser
         * le 7 que le voisin vient de lâcher n'a pas le même sens que ramasser
         * celui qu'on a soi-même écarté au tour d'avant.
         */
        label={
          lastDiscard === null
            ? t.table.discard
            : author === null
              ? t.table.turnedUp
              : author.isMe
                ? t.table.youPlayed
                : (
                    <>
                      <Avatar emoji={author.avatar} photo={author.photo} size={18} />
                      <span className="truncate">{author.pseudo}</span>
                    </>
                  )
        }
        caption={
          discardCards.length === 0
            ? '—'
            : takeable.size > 0 && canDraw
              ? endsOnly
                ? t.table.headOrTail
                : t.table.takeable
              : t.table.cardsLeft(discardCards.length)
        }
      >
        <span className="relative block" style={{ width: fan.right - fan.left, height: fan.bottom - fan.top }}>
          {/*
            Ce qui dort dessous, en tranches.

            Le tas de la défausse grossit toute la manche et n'en montrait
            jamais rien : la table paraissait plate, et l'épaisseur — qui dit
            d'un coup d'œil qu'on est en fin de manche — était perdue. Les
            tranches sont en papier, pas en dos de carte : ces cartes-là sont
            face visible, leur montrer des dos serait mentir sur ce qu'il y a
            dessous.
          */}
          {discardPileCount > 0 && discardCards.length > 0 && (
            <span
              // Retourné : les tranches fuient vers la droite, donc à l'opposé
              // du talon, et ne grignotent pas l'air qu'on lui garde.
              className="pointer-events-none absolute bottom-0 -scale-x-100"
              style={{ left: fan.cards[0].x - fan.left - fan.cardW / 2 }}
              aria-hidden="true"
            >
              <CardStack width={fan.cardW} count={discardPileCount} tone="paper" />
            </span>
          )}
          {discardCards.length === 0 ? (
            <EmptySlot width={fan.cardW} />
          ) : (
            discardCards.map((card, i) => {
              const at = fan.cards[i];
              const id = cardId(card);
              const free = canDraw && takeable.has(id);
              return (
                <span
                  key={id}
                  className={`absolute transition-transform ${id === taken ? 'invisible' : ''}`}
                  style={{
                    left: at.x - fan.left - fan.cardW / 2,
                    top: at.y - fan.top - fan.cardH / 2,
                    transform: `translateY(${endsOnly && free ? -fan.lift : 0}px) rotate(${at.angle}deg)`,
                  }}
                >
                  <DiscardCard
                    card={card}
                    width={fan.cardW}
                    tilt={at.angle}
                    takeable={free}
                    blocked={canDraw && !free}
                    opens={free && crowded}
                    shaking={shaking === id}
                    onTouch={() => (!free ? explain(id) : crowded ? unfold(id) : onDrawDiscard(id))}
                    onShaken={() => setShaking(null)}
                  />
                </span>
              );
            })
          )}
          {endsOnly && <TakeTags width={fan.right - fan.left} label={t.table.takeable} />}
        </span>
      </Pile>

      {endsOnly && <Why layout={layout} x={fan.x} below={fan.bottom} text={asked ? t.felt.onlyEnds : null} />}

      {crowded && spread !== null && (
        <RunSpread
          layout={layout}
          cards={discardCards.filter((card) => takeable.has(cardId(card)))}
          touched={spread}
          onTake={take}
          onClose={() => settling || setSpread(null)}
        />
      )}
    </>
  );
}

function DiscardCard({
  card,
  width,
  takeable,
  blocked,
  opens,
  shaking,
  onTouch,
  onShaken,
  tilt,
}: {
  card: Card;
  width: number;
  takeable: boolean;
  /** Le milieu d'une suite : visible, touchable, pas prenable. */
  blocked: boolean;
  /** Une suite serrée : la toucher la déplie, on choisit ensuite. */
  opens: boolean;
  shaking: boolean;
  onTouch: () => void;
  onShaken: () => void;
  tilt: number;
}) {
  const t = useT();
  return (
    <span
      data-fly={cardId(card)}
      data-tilt={tilt}
      className={`block rounded-lg ${takeable ? 'zz-turn' : ''} ${shaking ? 'zz-shake' : ''}`}
      onAnimationEnd={shaking ? onShaken : undefined}
    >
      <CardFace
        card={card}
        width={width}
        muted={blocked}
        onClick={takeable || blocked ? onTouch : undefined}
        opens={opens}
        // « Dame de trèfle » seul, à côté de la pioche, ne dit pas qu'on peut la prendre.
        label={takeable && !opens ? t.spoken.take(describeCard(card)) : undefined}
      />
    </span>
  );
}

/** Le temps de lire une phrase, puis elle s'efface d'elle-même. */
const WHY_MS = 4000;
/**
 * Le temps qu'un double appui se termine.
 *
 * La suite se déplie sous le doigt : sans ce délai, le second appui prendrait la
 * carte qui vient d'apparaître là, et piocher ne se reprend pas. À côté d'une
 * carte, il replierait aussitôt ce qu'on vient d'ouvrir.
 */
const SETTLE_MS = 350;
/** Place d'une phrase de deux lignes, et des boutons de part et d'autre. */
const WHY_H = 44;
const WHY_SIDE = 56;
/** Largeur d'une étiquette, d'après son texte : « Para llevarte » n'est pas « À prendre ». */
const tagWidth = (label: string) => label.length * 6.5 + 13;

/**
 * « À prendre », sous la tête et sous la queue.
 *
 * Les deux étiquettes occupent la place que les cartes viennent de quitter en se
 * soulevant : elles ne cachent donc presque rien, et surtout aucun rang.
 */
function TakeTags({ width, label }: { width: number; label: string }) {
  const room = Math.floor((width - 6) / 2);
  return (
    <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between" aria-hidden="true">
      {['head', 'tail'].map((end) => (
        <span
          key={end}
          className="truncate rounded-full bg-volt-400 px-1.5 text-xs leading-4 font-bold text-storm-950"
          style={{ maxWidth: room }}
        >
          {/* Un mot coupé dirait moins qu'une flèche. */}
          {room >= tagWidth(label) ? label : '↑'}
        </span>
      ))}
    </span>
  );
}

/**
 * La raison du refus, juste sous la suite.
 *
 * Sur un tapis court il n'y a rien sous la défausse : la phrase descend alors
 * dans la ligne d'état, entre ses deux boutons, plutôt que de couvrir les cartes
 * dont elle parle. La boîte est toujours là, même vide — un lecteur d'écran
 * n'annonce que ce qui change dans une zone qu'il connaît déjà.
 */
function Why({ layout, x, below, text }: { layout: FeltLayout; x: number; below: number; text: string | null }) {
  const width = Math.min(288, layout.width - WHY_SIDE * 2);
  const half = width / 2;
  return (
    <div
      role="status"
      className="pointer-events-none absolute z-20 flex items-start justify-center"
      style={{
        width,
        left: Math.max(WHY_SIDE, Math.min(x - half, layout.width - WHY_SIDE - width)),
        top: Math.min(below + 24, layout.height - WHY_H - 2),
        minHeight: WHY_H,
      }}
    >
      {text && (
        <p className="zz-fade-up rounded-xl bg-paper-50 px-3 py-1.5 text-center text-xs leading-4 font-medium text-ink shadow-lg">
          {text}
        </p>
      )}
    </div>
  );
}

function EmptySlot({ width }: { width: number }) {
  return (
    <span
      className="block rounded-lg border-2 border-dashed border-storm-500/60"
      style={{ width, height: width * 1.5 }}
      aria-hidden="true"
    />
  );
}

/** Un avatar et un pseudo de vingt lettres. */
const LABEL_MAX = 156;

function Pile({
  x,
  y,
  name,
  labelW = LABEL_MAX,
  labelDx = 0,
  slotH,
  showLabel,
  covered,
  label,
  caption,
  children,
}: {
  x: number;
  y: number;
  /** Le nom parlé du tas, quand son étiquette ne suffit pas à le désigner. */
  name?: string;
  /** Au-delà, l'étiquette passerait sur celle du tas voisin. */
  labelW?: number;
  /** Écart entre le milieu de l'étiquette et celui du tas. */
  labelDx?: number;
  /** Voir `showPileLabels` : sur un feutre court, l'étiquette gêne plus qu'elle n'aide. */
  showLabel: boolean;
  covered: boolean;
  /**
   * Hauteur réservée au tas, épaisseur comprise.
   *
   * Les deux tas ne contiennent pas la même chose — le talon est épais dès la
   * donne, la défausse s'épaissit en cours de manche — et sans emplacement de
   * hauteur fixe, leurs étiquettes se retrouvaient à deux hauteurs
   * différentes, ce qui se voit immédiatement. Le contenu est calé en bas de
   * l'emplacement : c'est la table qui porte les cartes, pas l'inverse.
   */
  slotH: number;
  /*
   * Un nœud, pas une chaîne : l'étiquette de la défausse porte l'avatar de
   * celui qui vient de poser, et un émoji lâché dans une ligne de texte prend
   * la hauteur que lui donne la police du système — la prise électrique
   * s'affichait couchée et plus haute que la capitale d'à côté, si bien que le
   * nom du joueur ne s'alignait sur rien. Il lui faut une boîte.
   */
  label: React.ReactNode;
  caption: string;
  children: React.ReactNode;
}) {
  return (
    <div
      role={name ? 'group' : undefined}
      aria-label={name}
      className="absolute flex flex-col items-center gap-[3px]"
      style={{ left: x, top: y, transform: 'translate(-50%, -50%)' }}
    >
      {/*
        L'étiquette suit la carte : elle était plafonnée à 96 px quand la carte
        en faisait 84, ce qui se tenait. La carte en fait maintenant jusqu'à
        132, et un nom de six lettres se coupait sous un tas deux fois plus
        large que lui.
      */}
      <span
        className={`flex h-[14px] items-center gap-1.5 text-xs leading-[14px] font-medium tracking-wide whitespace-nowrap text-paper-100 ${
          // Un pixel plus haut : le bord du talon éclairé mordait les lettres.
          showLabel ? 'relative -top-px' : 'sr-only'
        } ${covered ? 'invisible' : ''}`}
        style={{ maxWidth: Math.min(LABEL_MAX, labelW), transform: labelDx ? `translateX(${labelDx}px)` : undefined }}
      >
        {label}
      </span>
      <span className="flex items-end justify-center" style={{ height: slotH }}>
        {children}
      </span>
      <span className="text-xs leading-[14px] whitespace-nowrap text-paper-300">{caption}</span>
    </div>
  );
}
