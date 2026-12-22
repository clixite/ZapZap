import { useEffect, useMemo, useRef, useState } from 'react';
import {
  cardId,
  classify,
  comboOptions,
  findCombos,
  handValue,
  sortHandBy,
  type Card,
  type ZapVariants,
} from '@zapzap/shared';
import { vibrate } from '../haptics';
import { useTimers } from '../hooks/useTimers';
import { t as messages } from '../i18n';
import { say } from '../store/narrator';
import { setHandSort, useHandSort } from '../store/theme';
import { walk } from '../walk';
import { CardFace } from './CardFace';
import { handLayout } from './tableLayout';

/**
 * La main, en éventail.
 *
 * Elle est à **sélection multiple**, ce qui la distingue de n'importe quel jeu
 * de plis : on ne pose pas une carte, on pose une combinaison. Le joueur
 * construit donc sa pose au fur et à mesure, et doit savoir à tout instant si
 * ce qu'il a sélectionné est jouable — d'où la validation en direct plutôt
 * qu'un refus au moment de valider.
 *
 * Elle reste visible en permanence, y compris pendant la donne : c'est la
 * première chose qu'on regarde, la cacher pour afficher autre chose oblige à
 * mémoriser ses cartes.
 *
 * ## L'éventail
 *
 * Les cartes étaient posées à plat, bord à bord : lisible, mais on n'avait pas
 * de main entre les doigts, on avait une rangée de vignettes. L'éventail rétablit
 * le geste — chaque carte tourne autour d'un centre situé loin **sous** la main,
 * ce qui les fait diverger vers le haut comme un vrai éventail tenu en bas.
 *
 * Deux conséquences pratiques :
 *  - le chevauchement suit l'angle : plus la main est fournie, plus les cartes
 *    se serrent, mais l'index en haut à gauche de chacune reste dégagé ;
 *  - une carte sélectionnée sort de l'arc en montant, sans tourner davantage :
 *    elle se détache sans casser la ligne de l'éventail.
 */

export interface HandFanProps {
  hand: Card[];
  selected: string[];
  onToggle: (id: string) => void;
  /** Sélection possible ? Faux quand ce n'est pas à moi de défausser. */
  interactive: boolean;
  variants: ZapVariants;
  /** Largeur du panneau, et plus grande carte qu'il puisse porter : voir `tableFrame`. */
  width: number;
  cardMax: number;
  /** Écran couché : le tri rejoint la ligne d'aide, faute de hauteur. */
  compact?: boolean;
  /** La main vient d'être servie : les cartes entrent une à une. */
  dealing?: boolean;
}

/**
 * Les cartes qui viennent d'entrer dans la main.
 *
 * Le composant ne reçoit qu'une main, jamais un événement « tu as pioché ceci » :
 * la vue est un état, pas un journal. On compare donc la main à celle du rendu
 * précédent, et tout identifiant qui n'y était pas est une arrivée.
 *
 * Trois précautions, chacune correspondant à un vrai cas :
 *
 *  - **Premier rendu** : toutes les cartes seraient « nouvelles » et la main
 *    entière s'animerait en rouvrant l'application au milieu d'une manche. On
 *    amorce donc la mémoire sans rien signaler.
 *  - **Rangement de la main** : trier par couleur ou par rang change l'ordre,
 *    pas les identifiants — la différence est vide, rien ne s'anime. C'est bien
 *    ce qu'on veut : ranger ses cartes n'est pas les recevoir.
 *  - **Re-rendus sans changement** : la table se rend à chaque coup de chaque
 *    joueur. La mémoire n'est mise à jour que si la composition a bougé, sinon
 *    la même arrivée se rejouerait indéfiniment.
 */
function useArrivals(ids: readonly string[]): ReadonlySet<string> {
  const signature = ids.join('|');
  const memory = useRef<{ signature: string; ids: Set<string> } | null>(null);
  const arrivals = useRef<ReadonlySet<string>>(EMPTY);

  if (memory.current === null) {
    memory.current = { signature, ids: new Set(ids) };
  } else if (memory.current.signature !== signature) {
    const previous = memory.current.ids;
    arrivals.current = new Set(ids.filter((id) => !previous.has(id)));
    memory.current = { signature, ids: new Set(ids) };
  }

  return arrivals.current;
}

const EMPTY: ReadonlySet<string> = new Set();

/** Le temps de finir sa sélection : on ne commente pas chaque carte au passage. */
const HINT_MS = 700;
/** La phrase sous la main, que « Défausser » cite comme sa description. */
export const HINT_ID = 'zz-hand-hint';

export function HandFan({
  hand: served,
  selected,
  onToggle,
  interactive,
  variants,
  width,
  cardMax,
  compact = false,
  dealing,
}: HandFanProps) {
  /*
   * La main, rangée comme le joueur la tient.
   *
   * Le moteur sert toujours ses cartes triées par couleur ; ce tri-ci est une
   * **vue**, purement locale, qui ne remonte jamais au serveur. C'est ce qui
   * rend l'opération sans conséquence sur la partie : deux joueurs peuvent
   * ranger la même main dans deux ordres différents sans que rien ne change.
   */
  const order = useHandSort();
  const hand = useMemo(() => sortHandBy(served, order), [served, order]);
  const count = hand.length;
  const arrivals = useArrivals(useMemo(() => hand.map(cardId), [hand]));

  const { cardW, cardH, step, angle: maxAngle, width: totalW } = handLayout(width, cardMax, count);
  const mid = (count - 1) / 2;
  // Rayon de l'arc : loin sous la main, pour une courbure douce plutôt qu'une
  // roue. Trois hauteurs de carte donnent la bonne fuite.
  const radius = cardH * 3;

  /*
   * Hauteur réellement occupée par l'éventail.
   *
   * Deux choses dépassent d'une simple hauteur de carte : le creux de l'arc,
   * qui fait descendre les cartes des bords, et leur inclinaison, qui pousse
   * leur coin bas au-delà de leur propre boîte. Sans les réserver, les cartes
   * passaient sous le panneau et recouvraient le texte d'aide.
   *
   * On mesure le creux maximal, puis on remonte tout l'éventail d'autant : la
   * carte la plus basse affleure le bas du panneau, jamais en dessous.
   */
  const maxDip = radius * (1 - Math.cos((maxAngle * Math.PI) / 180));
  const tiltOverhang = Math.sin((maxAngle * Math.PI) / 180) * cardW * 0.5;
  const reserved = Math.ceil(cardH + maxDip + tiltOverhang + cardH * 0.24);

  const chosen = useMemo(() => hand.filter((c) => selected.includes(cardId(c))), [hand, selected]);
  const kind = chosen.length > 0 ? classify(chosen, comboOptions(variants)) : null;

  /*
   * Les cartes encore combinables avec la sélection en cours.
   *
   * Dès qu'on choisit une carte, la question devient « avec quoi puis-je la
   * marier ? ». Y répondre de tête suppose de connaître les règles ; y répondre
   * par tâtonnement suppose d'essayer et de se faire refuser. On éteint donc
   * tout ce qui ne peut plus entrer dans une pose légale : la main se réduit
   * d'elle-même aux coups possibles.
   *
   * `null` tant que rien n'est choisi — toutes les cartes sont alors jouables.
   */
  const compatible = useMemo(() => {
    if (selected.length === 0) return null;
    const combos = findCombos(hand, comboOptions(variants)).filter((combo) =>
      selected.every((id) => combo.cards.some((c) => cardId(c) === id)),
    );
    return new Set(combos.flatMap((combo) => combo.cards.map(cardId)));
  }, [hand, selected, variants]);

  const t = messages();

  /*
   * Deux cartes vont-elles ensemble ? L'écran l'écrit sous la main, en silence.
   *
   * On le dit donc, une fois la sélection posée. Rien pour une carte seule : elle
   * est toujours jouable, et son nom vient d'être lu avec ses points.
   */
  const timers = useTimers();
  const verdict = chosen.length > 1 ? hintFor(chosen, kind) : null;
  useEffect(() => {
    if (verdict === null) timers.clear('hint');
    else timers.set('hint', HINT_MS, () => say(verdict));
  }, [verdict, timers]);

  /** La carte où l'on est : la seule que Tab atteigne, les flèches font le reste. */
  const [at, setAt] = useState<string | null>(null);
  const stop = hand.some((card) => cardId(card) === at) ? at : hand[0] && cardId(hand[0]);

  /*
   * Réarranger sa main, le geste que le carton permet et que l'écran
   * interdisait.
   *
   * Placé au-dessus de l'éventail et aligné à droite : c'est un réglage, pas
   * un coup — il ne doit jamais se trouver sous le pouce qui vise une carte.
   * Il reste actif pendant les tours adverses, parce que c'est précisément là
   * qu'on prépare son coup en regardant sa main.
   */
  const sort = count > 1 && (
    <button
      type="button"
      onClick={() => {
        vibrate('tap');
        setHandSort(order === 'suit' ? 'rank' : 'suit');
      }}
      // Le libellé dit ce qu'on obtient en touchant, pas l'état courant :
      // « Trier par rang » sur un bouton déjà trié par rang ne veut rien
      // dire pour quelqu'un qui ne voit pas ses cartes. Il commence par le mot
      // affiché : à la commande vocale, on dit ce qu'on voit.
      aria-label={order === 'suit' ? `${t.hand.bySuit} — ${t.hand.sortToRank}` : `${t.hand.byRank} — ${t.hand.sortToSuit}`}
      // 44 px sous le doigt, 36 à l'œil : le bouton déborde de sa pastille dans les
      // marges de la main, qui n'ont pas un pixel de hauteur à donner.
      className="relative z-20 flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-storm-800/80 px-3 text-xs font-medium text-paper-300 before:absolute before:inset-x-0 before:-inset-y-1"
    >
      <IconSort />
      {order === 'suit' ? t.hand.bySuit : t.hand.byRank}
    </button>
  );
  const hint = <ComboHint chosen={chosen} kind={kind} interactive={interactive} handTotal={handValue(hand)} />;

  return (
    <div className="flex w-full flex-col items-center gap-1.5">
      {sort && !compact && <div className="flex w-full justify-end px-3">{sort}</div>}

      <div
        className="relative"
        style={{ width: totalW, height: reserved }}
        role="toolbar"
        aria-label={t.hand.yourHand}
        // Le focus s'y pose pendant le tour des autres : voir `useFocusFollow`.
        tabIndex={-1}
        data-hand
        onFocus={(event) => {
          const card = event.target.closest<HTMLElement>('[data-card]');
          if (card) setAt(card.dataset.card ?? null);
        }}
        onKeyDown={(event) => void walk(event, '[data-card]')}
      >
        {hand.map((card, i) => {
          const id = cardId(card);
          const isSelected = selected.includes(id);
          const offset = i - mid;
          const angle = count > 1 ? (offset / mid || 0) * maxAngle : 0;
          // Le creux de l'arc : les cartes du centre montent, celles des bords
          // descendent — c'est ce décalage qui fait lire une courbe.
          const dip = radius * (1 - Math.cos((angle * Math.PI) / 180));

          return (
            <span
              key={id}
              className={`absolute bottom-0 origin-bottom transition-transform duration-200 ease-out ${
                dealing ? 'zz-deal-in' : ''
              }`}
              style={{
                left: i * step,
                // `dip - maxDip` : négatif ou nul, donc l'éventail est calé sur
                // sa carte la plus basse et rien ne sort du panneau.
                transform: `translateY(${dip - maxDip - (isSelected ? cardH * 0.24 : 0)}px) rotate(${angle}deg)`,
                /*
                 * L'ordre reste naturel, même sélectionnée.
                 *
                 * Faire passer la carte choisie au premier plan paraissait
                 * évident — et masquait l'index de sa voisine de droite, qu'elle
                 * recouvre par construction dans un éventail. Chaque carte garde
                 * donc son rang de dessin : c'est le décollement qui signale la
                 * sélection, et il la fait dépasser par le haut, là où rien ne
                 * la couvre.
                 */
                zIndex: i,
                // La distribution se lit carte par carte, de gauche à droite —
                // c'est le geste du donneur, pas une apparition en bloc.
                animationDelay: dealing ? `${i * 70}ms` : undefined,
              }}
            >
              {/*
                L'arrivée vit sur une enveloppe, pas sur la carte.

                La carte porte déjà la transformation de l'éventail — son angle
                et son creux — appliquée par le parent. Animer le même élément
                l'écraserait : la main s'aplatirait le temps du mouvement, puis
                se rouvrirait d'un coup. Les deux transformations se composent
                quand elles vivent à deux étages.
              */}
              <span className={arrivals.has(id) && !dealing ? 'zz-draw-in' : 'block'}>
              <CardFace
                card={card}
                width={cardW}
                selected={isSelected}
                dimmed={compatible !== null && !compatible.has(id)}
                /*
                 * Toujours un bouton, désactivé quand ce n'est pas le moment.
                 *
                 * Passer `onClick` à `undefined` faisait basculer `CardFace` sur
                 * sa branche non interactive, et un joueur aveugle ne pouvait
                 * plus relire sa main pendant l'étape de pioche ni pendant les
                 * tours adverses — c'est-à-dire exactement quand il prépare son
                 * coup.
                 */
                onClick={() => onToggle(id)}
                disabled={!interactive}
                tabIndex={id === stop ? 0 : -1}
              />
              </span>
            </span>
          );
        })}
      </div>

      {compact ? (
        <div
          className={`flex min-h-9 w-full items-center gap-2 px-3 leading-tight [&_p]:text-xs ${
            sort ? 'justify-between' : 'justify-center'
          }`}
        >
          {hint}
          {sort}
        </div>
      ) : (
        hint
      )}
    </div>
  );
}

/** Deux barres de longueurs différentes : le pictogramme universel du tri. */
function IconSort() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
      <path
        d="M2 4h9M2 8h6M2 12h3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

const KIND_LABEL = (): Record<string, string> => ({
  single: messages().hand.single,
  set: messages().hand.set,
  run: messages().hand.run,
});

/**
 * Ce que vaut la sélection, et pourquoi elle est refusée le cas échéant.
 *
 * Dire « invalide » ne sert à rien : le joueur qui tente Roi + Dame croit avoir
 * une paire parce que les deux valent 10. La raison doit être écrite.
 */
function ComboHint({
  chosen,
  kind,
  interactive,
  handTotal,
}: {
  chosen: Card[];
  kind: string | null;
  interactive: boolean;
  handTotal: number;
}) {
  if (chosen.length === 0 && handTotal === 0 && !interactive) {
    // Avant la donne il n'y a rien à dire : afficher « votre main vaut 0 »
    // ferait croire à une main vide plutôt qu'à une main pas encore servie.
    return <p className="text-sm text-paper-300">{messages().hand.dealing}</p>;
  }
  if (!interactive) {
    return (
      <p className="text-sm text-paper-300">
        {messages().hand.worth(handTotal)}
      </p>
    );
  }
  if (chosen.length === 0) {
    return <p className="text-sm text-paper-300">{messages().hand.choose}</p>;
  }
  return (
    <p id={HINT_ID} className={`text-sm ${kind ? 'font-medium text-volt-300' : 'text-flash-300'}`}>
      {hintFor(chosen, kind)}
    </p>
  );
}

/** Ce que vaut la sélection, ou pourquoi elle ne se pose pas : à l'œil et à l'oreille. */
function hintFor(chosen: Card[], kind: string | null): string {
  return kind ? messages().hand.dropped(KIND_LABEL()[kind] ?? kind, handValue(chosen)) : whyNot(chosen);
}

function whyNot(chosen: Card[]): string {
  if (chosen.some((c) => c.suit === 'X')) {
    return messages().hand.whyJoker;
  }
  const ranks = new Set(chosen.map((c) => c.rank));
  if (ranks.size === 1) return messages().hand.whyFour;
  if (chosen.length === 2) return messages().hand.whyPair;

  const suits = new Set(chosen.map((c) => c.suit));
  if (suits.size > 1) return messages().hand.whySuit;
  const sorted = [...chosen].map((c) => c.rank).sort((a, b) => a - b);
  if (sorted.at(-1) === 13 && sorted.includes(1)) return messages().hand.whyAce;
  return messages().hand.whyGap;
}
