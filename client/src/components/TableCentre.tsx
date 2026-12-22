import { cardId, type Card, type DrawOption, type DiscardSlot } from '@zapzap/shared';
import { useT } from '../i18n';
import { Avatar } from './Avatar';
import { CardBack, CardFace, CardStack } from './CardFace';
import { STACK_LIFT, discardFan, type FeltLayout } from './tableLayout';

/**
 * Le centre du tapis : la pioche et la défausse, côte à côte.
 *
 * C'est le choix qui structure chaque tour — piocher à l'aveugle, ou prendre ce
 * qu'on a vu passer. Les deux tas sont donc de même taille et à la même
 * hauteur : rien ne doit suggérer que l'un est le geste par défaut.
 *
 * Sur une suite défaussée, seules la tête et la queue sont prenables. Plutôt
 * que de refuser le clic du milieu, on éteint la carte : le joueur voit la
 * règle au lieu de la découvrir en se faisant rejeter.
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
  /** Qui a posé ce qui est sur la défausse. `null` pour la carte de la donne. */
  author: { avatar: string; pseudo: string; isMe: boolean } | null;
  /**
   * D'où la pose arrive, en coordonnées du tapis.
   *
   * Le siège de son auteur, ou le bas de l'écran quand c'est nous. Une carte
   * qui tombe du ciel ne dit rien ; une carte qui part de quelqu'un dit qui
   * vient de jouer, avant même qu'on ait lu son nom.
   */
  origin: { x: number; y: number } | null;
  /** Cartes prenables, si c'est à moi de piocher. Sinon `null`. */
  drawOptions: DrawOption[] | null;
  onDrawStock: () => void;
  onDrawDiscard: (id: string) => void;
  busy: boolean;
}

export function TableCentre({
  layout,
  stockCount,
  discardPileCount,
  lastDiscard,
  author,
  origin,
  drawOptions,
  onDrawStock,
  onDrawDiscard,
  busy,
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
  const fan = discardFan(layout, discardCards.length);

  return (
    <>
      <Pile
        x={layout.stock.x}
        y={layout.stock.y}
        slotH={layout.cardH + STACK_LIFT}
        showLabel={layout.showPileLabels}
        label={t.table.stock}
        caption={t.table.cardsLeft(stockCount)}
      >
        <button
          type="button"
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
            <CardBack width={layout.cardW} />
          </CardStack>
        </button>
      </Pile>

      <Pile
        x={fan.x}
        y={layout.discard.y}
        labelW={fan.labelW}
        slotH={layout.cardH + STACK_LIFT}
        showLabel={layout.showPileLabels}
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
                      <Avatar emoji={author.avatar} size={18} />
                      <span className="truncate">{author.pseudo}</span>
                    </>
                  )
        }
        caption={
          discardCards.length === 0
            ? '—'
            : takeable.size > 0 && canDraw
              ? takeable.size < discardCards.length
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
              return (
                <span
                  key={cardId(card)}
                  // `key` sur l'identifiant de carte : une pose remplace la
                  // précédente, donc React démonte et remonte — l'animation
                  // d'entrée se rejoue d'elle-même à chaque nouvelle défausse.
                  className="zz-card-fly absolute"
                  style={
                    {
                      left: at.x - fan.left - fan.cardW / 2,
                      top: at.y - fan.top - fan.cardH / 2,
                      animationDelay: `${i * 60}ms`,
                      '--zz-dx': `${(origin?.x ?? at.x) - at.x}px`,
                      '--zz-dy': `${(origin?.y ?? at.y - 28) - at.y}px`,
                    } as React.CSSProperties
                  }
                >
                  {/* L'inclinaison vit sur un enfant : l'animation de vol occupe
                      déjà la transformation du parent. */}
                  <span className="block" style={{ transform: `rotate(${at.angle}deg)` }}>
                    <DiscardCard
                      card={card}
                      width={fan.cardW}
                      takeable={canDraw && takeable.has(cardId(card))}
                      onTake={() => onDrawDiscard(cardId(card))}
                      someTakeable={canDraw}
                    />
                  </span>
                </span>
              );
            })
          )}
        </span>
      </Pile>
    </>
  );
}

function DiscardCard({
  card,
  width,
  takeable,
  onTake,
  someTakeable,
}: {
  card: Card;
  width: number;
  takeable: boolean;
  onTake: () => void;
  someTakeable: boolean;
}) {
  return (
    <span className={takeable ? 'zz-turn block rounded-lg' : 'block'}>
      <CardFace
        card={card}
        width={width}
        // Éteinte quand elle n'est pas prenable alors que d'autres le sont :
        // c'est ainsi qu'on montre la règle « ni au milieu d'une suite ».
        dimmed={someTakeable && !takeable}
        onClick={takeable ? onTake : undefined}
        disabled={!takeable}
      />
    </span>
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

function Pile({
  x,
  y,
  labelW = 144,
  slotH,
  showLabel,
  label,
  caption,
  children,
}: {
  x: number;
  y: number;
  /** Au-delà, l'étiquette passerait sur celle du tas voisin. */
  labelW?: number;
  /** Voir `showPileLabels` : sur un feutre court, l'étiquette gêne plus qu'elle n'aide. */
  showLabel: boolean;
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
      className="absolute flex flex-col items-center gap-1"
      style={{ left: x, top: y, transform: 'translate(-50%, -50%)' }}
    >
      {/*
        L'étiquette suit la carte : elle était plafonnée à 96 px quand la carte
        en faisait 84, ce qui se tenait. La carte en fait maintenant jusqu'à
        132, et un nom de six lettres se coupait sous un tas deux fois plus
        large que lui.
      */}
      <span
        className={`flex h-[13px] items-center gap-1.5 text-[11px] leading-[13px] font-medium tracking-wide whitespace-nowrap text-paper-100 ${
          showLabel ? '' : 'sr-only'
        }`}
        style={{ maxWidth: Math.min(144, labelW) }}
      >
        {label}
      </span>
      <span className="flex items-end justify-center" style={{ height: slotH }}>
        {children}
      </span>
      <span className="text-[11px] leading-[13px] whitespace-nowrap text-paper-300">{caption}</span>
    </div>
  );
}
