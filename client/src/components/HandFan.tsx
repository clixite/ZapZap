import { useEffect, useMemo, useState } from 'react';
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
import { handHeight, handLayout } from './tableLayout';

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
 *  - une carte sélectionnée sort de l'arc dans son propre axe, comme on la
 *    tirerait entre deux doigts : ses voisines gardent toute leur place.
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

/** À partir de là, la plus longue des phrases tient sur une ligne, en treize langues. */
const HINT_LINE_W = 390;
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
  compact: besideFelt = false,
  dealing,
}: HandFanProps) {
  /*
   * La phrase d'aide à côté du tri, et non dessous, dès qu'elle ne tient plus sur
   * une ligne : « Deux cartes ne font une paire… » en prenait deux sur un petit
   * téléphone, et toute la table remontait de vingt pixels à chaque refus.
   */
  const compact = besideFelt || width < HINT_LINE_W;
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

  const { cardW, step, angle: maxAngle, width: totalW, radius, lift, height } = handLayout(width, cardMax, count);
  // Une main fixe : le tapis au-dessus ne doit bouger ni quand on pose ni quand on pioche.
  const reserved = useMemo(() => handHeight(width, cardMax), [width, cardMax]);
  // De petites cartes flottent au milieu de cette place plutôt que tout en bas.
  const floor = (reserved - height) / 2;
  const mid = (count - 1) / 2;
  const dipAt = (angle: number) => radius * (1 - Math.cos((angle * Math.PI) / 180));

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
      {/* La place du tri reste prise avec une seule carte : la table ne descend pas d'un cran. */}
      {count > 0 && !compact && <div className="flex h-9 w-full justify-end px-3">{sort}</div>}

      <div
        className="relative"
        style={{ width: totalW, height: count > 0 ? reserved : height }}
        role="toolbar"
        aria-label={t.hand.yourHand}
        data-fly="hand"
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
          const dip = dipAt(angle);

          return (
            <span
              key={id}
              className={`absolute origin-bottom transition-transform duration-200 ease-out ${
                dealing ? 'zz-deal-in' : ''
              }`}
              style={{
                left: i * step,
                bottom: floor,
                // Le creux est négatif ou nul, donc l'éventail est calé sur sa carte
                // la plus basse et rien ne sort du panneau. La carte choisie se lève
                // après avoir tourné, dans son axe : levée tout droit, elle glissait
                // de côté sur l'index de sa voisine.
                transform: `translateY(${dip - dipAt(maxAngle)}px) rotate(${angle}deg) translateY(${isSelected ? -lift : 0}px)`,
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
              {/* Point de départ et d'arrivée des cartes en vol : voir `flights`. */}
              <span className="block" data-fly={id} data-tilt={angle}>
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
          className={`flex h-9 w-full items-center gap-2 px-3 leading-tight [&_p]:px-0 [&_p]:text-xs ${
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
    return <p className="px-3 text-center text-sm text-paper-300">{messages().hand.dealing}</p>;
  }
  if (!interactive) {
    return (
      <p className="px-3 text-center text-sm text-paper-300">
        {messages().hand.worth(handTotal)}
      </p>
    );
  }
  if (chosen.length === 0) {
    return <p className="px-3 text-center text-sm text-paper-300">{messages().hand.choose}</p>;
  }
  return (
    <p id={HINT_ID} className={`px-3 text-center text-sm ${kind ? 'font-medium text-volt-300' : 'text-flash-300'}`}>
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
