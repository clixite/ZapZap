import { cardId, type CardId, type GameView, type TransientEvent } from '@zapzap/shared';

/**
 * Quelles cartes ont changé de place, et par où elles sont passées.
 *
 * Une carte n'a qu'une place à la fois : la main, la pose de quelqu'un, la
 * défausse. Quand sa place change, elle y va — elle n'apparaît pas. On compare
 * donc deux vues, sans rien demander de plus au serveur : ce module ne connaît
 * que ce que le joueur a déjà sous les yeux, il ne peut rien révéler d'autre.
 */

/** Un endroit de la table. `seat:` et `pose:` portent l'identifiant du joueur. */
export type Place = 'stock' | 'pile' | 'hand' | `seat:${string}` | `pose:${string}`;

export interface Flight {
  /** `null` : tirée du talon par un autre. On n'en verra que le dos. */
  card: CardId | null;
  from: Place;
  /** `null` : elle ne bouge pas, mais la pose suivante va la recouvrir. */
  to: Place | null;
}

/** D'où part une carte que ce joueur n'avait pas encore montrée. */
const homeOf = (view: GameView, playerId: string): Place =>
  playerId === view.you ? 'hand' : playerId ? `seat:${playerId}` : 'stock';

/** Les cartes visibles, et leur place. La main en dernier : elle a le dernier mot. */
function placesOf({ round }: GameView): Map<CardId, Place> {
  const places = new Map<CardId, Place>();
  if (!round) return places;
  for (const card of round.lastDiscard?.combo.cards ?? []) places.set(cardId(card), 'pile');
  if (round.pendingDiscard) {
    const pose: Place = `pose:${round.pendingDiscard.playerId}`;
    for (const card of round.pendingDiscard.combo.cards) places.set(cardId(card), pose);
  }
  for (const card of round.myHand) places.set(cardId(card), 'hand');
  return places;
}

/** Deux vues de la même manche, en plein jeu : le reste est une nouvelle donne. */
export const sameRound = (a: GameView, b: GameView): boolean =>
  a.phase === 'playing' && b.phase === 'playing' && a.code === b.code && a.roundIndex === b.roundIndex;

export function flightsBetween(before: GameView, after: GameView): Flight[] {
  if (before === after || !sameRound(before, after)) return [];
  const was = placesOf(before);
  const is = placesOf(after);
  const flights: Flight[] = [];
  // La défausse d'avant reste en place jusqu'à ce qu'on la recouvre. En premier :
  // les suivantes passent par-dessus.
  for (const [card, from] of was) if (from === 'pile' && !is.has(card)) flights.push({ card, from, to: null });
  for (const [card, to] of is) {
    const from = was.get(card);
    if (from === to) continue;
    if (from) flights.push({ card, from, to });
    // Jamais vue : une carte de ma main sort du talon, une pose sort de son auteur.
    else if (to === 'hand') flights.push({ card, from: 'stock', to });
    else {
      const slot = to === 'pile' ? after.round?.lastDiscard : after.round?.pendingDiscard;
      flights.push({ card, from: homeOf(after, slot?.playerId ?? ''), to });
    }
  }
  return flights;
}

/** La pioche d'un adversaire ne se lit pas dans la vue, qui ne montre pas sa main. */
export function flightOf(event: TransientEvent, you: string): Flight | null {
  if (event.type !== 'drew-stock' && event.type !== 'drew-discard') return null;
  if (event.playerId === you) return null;
  const to: Place = `seat:${event.playerId}`;
  return event.type === 'drew-stock'
    ? { card: null, from: 'stock', to }
    : { card: cardId(event.card), from: 'pile', to };
}

/** Mon geste : court. Celui d'un autre : le temps de le voir. */
const MINE_MS = 260;
const THEIRS_MS = 380;
/** Une pose de plusieurs cartes part en file, pas en bloc. */
const STAGGER_MS = 40;
/** Départ franc, arrivée douce : la carte quitte le doigt sans attendre. */
const EASING = 'cubic-bezier(0.3, 0.2, 0.2, 1)';
/** Une carte qui entre chez quelqu'un, ou en sort, fait cette part de son avatar. */
const AT_SEAT = 0.45;
/** Ma pioche en attente : son dos est en l'air, je ne sais pas encore laquelle c'est. */
const DRAWN = 'drawn';

/** Où se trouve une carte ou un lieu : son milieu, dans le repère du ciel. */
interface Spot {
  x: number;
  y: number;
  /** À plat, avant l'inclinaison. */
  w: number;
  h: number;
  tilt: number;
  el: HTMLElement;
}

interface Ghost {
  el: HTMLElement;
  /** L'endroit et la taille où il se dessine quand rien ne le déplace. */
  home: Spot;
  /** Ce qui cache la vraie carte tant que son fantôme est en l'air. */
  veil?: Animation;
}

/**
 * Les cartes en l'air.
 *
 * Chaque vol est un **fantôme** : une copie de la vraie carte, au-dessus de la
 * table, que le compositeur déplace seul. La vraie est déjà arrivée, masquée le
 * temps du trajet : on peut la toucher tout de suite, et elle reparaît quoi
 * qu'il arrive au fantôme, puisque ce masque est une animation qui s'éteint à
 * l'heure dite.
 *
 * La géométrie se lit une fois par coup, jamais par image. Et rien ne passe par
 * React : un vol ne vaut pas un rendu de toute la table.
 */
export class Air {
  private readonly spots = new Map<string, Spot>();
  private readonly ghosts = new Map<string, Ghost>();

  constructor(private readonly sky: HTMLElement) {
    // Des copies de boutons : ni le clavier ni le doigt ne doivent les trouver.
    sky.inert = true;
  }

  /** Relève la place de tout ce qui peut partir, ou servir d'arrivée. */
  mark(): void {
    const origin = this.sky.getBoundingClientRect();
    // On ajoute sans effacer : une carte partie vole de sa dernière place connue.
    for (const el of this.sky.parentElement!.querySelectorAll<HTMLElement>('[data-fly]')) {
      const box = el.getBoundingClientRect();
      this.spots.set(el.dataset.fly!, {
        x: box.left + box.width / 2 - origin.left,
        y: box.top + box.height / 2 - origin.top,
        w: el.offsetWidth,
        h: el.offsetHeight,
        tilt: Number(el.dataset.tilt ?? 0),
        el,
      });
    }
  }

  /** Nouvelle manche, ou mouvement réduit : plus rien en l'air ni en mémoire. */
  clear(): void {
    for (const key of [...this.ghosts.keys()]) this.drop(key);
    this.spots.clear();
  }

  /** À appeler quand la table vient de changer : `spots` tient encore celle d'avant. */
  play(flights: readonly Flight[], mine: boolean): void {
    const before = new Map(this.spots);
    this.mark();
    const ms = mine ? MINE_MS : THEIRS_MS;
    const landing = ms + STAGGER_MS * Math.max(0, flights.filter((f) => f.to === 'pile').length - 1);
    let rank = 0;
    for (const { card, from, to } of flights) {
      const home = from === 'stock' || from.startsWith('seat:');
      const start = before.get(home || card === null ? from : card);
      if (!start) continue;
      if (to === null) {
        this.rest(card!, start, landing);
      } else if (to.startsWith('seat:')) {
        const seat = this.spots.get(to);
        if (seat) this.launch(card ?? to, start, { ...seat, w: seat.w * AT_SEAT }, start, ms, 0, true);
      } else {
        const end = this.spots.get(card!);
        if (!end) continue;
        const delay = to === 'hand' ? 0 : STAGGER_MS * rank++;
        if (from === 'stock') this.draw(card!, start, end, ms, delay);
        else if (home) this.launch(card!, { ...start, w: start.w * AT_SEAT }, end, end, ms, delay);
        // Copier la plus grande des deux : agrandie, la petite serait floue.
        else this.launch(card!, start, end, start.w > end.w ? start : end, ms, delay);
      }
    }
  }

  /**
   * Ma pioche, avant la réponse du serveur.
   *
   * Le dos quitte le talon sous le doigt et attend au-dessus de la main. La
   * réponse le retourne en chemin ; un refus le fait simplement disparaître.
   */
  await(drawing: boolean): void {
    if (!drawing) return this.drop(DRAWN);
    const stock = this.spots.get('stock');
    const hand = this.spots.get('hand');
    if (this.ghosts.has(DRAWN) || !stock || !hand) return;
    this.move(this.ghost(DRAWN, stock), stock, { ...stock, x: hand.x, y: hand.y - hand.h / 2 }, MINE_MS, 0);
  }

  /** Ma carte sort du talon de dos, et se découvre en entrant dans ma main. */
  private draw(card: string, stock: Spot, hand: Spot, ms: number, delay: number): void {
    const start = this.whereabouts(DRAWN) ?? stock;
    this.drop(DRAWN);
    const ghost = this.launch(card, start, hand, hand, ms, delay);
    const face = ghost.el.firstElementChild!;
    const back = copyOf(stock.el);
    Object.assign(back.style, {
      position: 'absolute',
      left: `${(hand.w - stock.w) / 2}px`,
      top: `${(hand.h - stock.h) / 2}px`,
    });
    ghost.el.append(back);
    const fit = `scale(${hand.w / stock.w})`;
    const timing: KeyframeAnimationOptions = { duration: ms, delay, fill: 'both' };
    face.animate({ transform: ['scaleX(0)', 'scaleX(0)', 'scaleX(1)'] }, timing);
    back.animate({ transform: [`${fit} scaleX(1)`, `${fit} scaleX(0)`, `${fit} scaleX(0)`] }, timing);
  }

  private launch(key: string, from: Spot, to: Spot, model: Spot, ms: number, delay: number, enters = false): Ghost {
    // Encore en l'air : elle repart d'où elle est, pas d'où elle aurait dû être.
    const start = this.whereabouts(key) ?? from;
    const ghost = this.ghost(key, model);
    // Entrée chez quelqu'un, elle s'efface ; ailleurs, la vraie prend le relais.
    if (!enters) ghost.veil = hold(to.el, 0, ms + delay);
    this.move(ghost, start, to, ms, delay, enters).onfinish = () => this.land(key, ghost);
    return ghost;
  }

  /** La pose d'avant, immobile sous celle qui va la recouvrir. */
  private rest(key: string, spot: Spot, ms: number): void {
    const ghost = this.ghost(key, spot);
    ghost.el.style.transform = path(ghost, spot);
    hold(ghost.el, 1, ms).onfinish = () => this.land(key, ghost);
  }

  private ghost(key: string, home: Spot): Ghost {
    this.drop(key);
    const el = document.createElement('span');
    Object.assign(el.style, {
      position: 'absolute',
      left: `${home.x - home.w / 2}px`,
      top: `${home.y - home.h / 2}px`,
      width: `${home.w}px`,
      height: `${home.h}px`,
      willChange: 'transform',
    });
    el.append(copyOf(home.el));
    this.sky.append(el);
    const ghost: Ghost = { el, home };
    this.ghosts.set(key, ghost);
    return ghost;
  }

  private move(ghost: Ghost, from: Spot, to: Spot, ms: number, delay: number, fades = false): Animation {
    return ghost.el.animate(
      [
        { transform: path(ghost, from), opacity: 1 },
        ...(fades ? [{ opacity: 1, offset: 0.7 }] : []),
        { transform: path(ghost, to), opacity: fades ? 0 : 1 },
      ],
      { duration: ms, delay, easing: EASING, fill: 'both' },
    );
  }

  /** Où en est un fantôme, à l'instant : un nouveau trajet part de là. */
  private whereabouts(key: string): Spot | null {
    const ghost = this.ghosts.get(key);
    if (!ghost) return null;
    const { a, b, e, f } = new DOMMatrixReadOnly(getComputedStyle(ghost.el).transform);
    const { home } = ghost;
    return { ...home, x: home.x + e, y: home.y + f, w: home.w * Math.hypot(a, b), tilt: (Math.atan2(b, a) * 180) / Math.PI };
  }

  /** Arrivé : on l'enlève, sauf si un autre vol a déjà pris sa place. */
  private land(key: string, ghost: Ghost): void {
    if (this.ghosts.get(key) === ghost) this.drop(key);
  }

  private drop(key: string): void {
    const ghost = this.ghosts.get(key);
    if (!ghost) return;
    this.ghosts.delete(key);
    ghost.veil?.cancel();
    ghost.el.remove();
  }
}

const path = ({ home }: Ghost, to: Spot): string =>
  `translate(${to.x - home.x}px, ${to.y - home.y}px) rotate(${to.tilt}deg) scale(${to.w / home.w})`;

const hold = (el: HTMLElement, opacity: number, ms: number): Animation =>
  el.animate([{ opacity }, { opacity }], { duration: ms });

/** La même carte, sans rien de ce qui la rendait touchable ou repérable. */
function copyOf(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  const [olds, news] = [el, copy].map((root) => [root, ...root.querySelectorAll<HTMLElement>('*')]);
  news.forEach((node, i) => {
    node.removeAttribute('data-fly');
    node.removeAttribute('data-card');
    // La politique de sécurité refuse les styles en ligne, et un navigateur peut
    // compter comme tel l'attribut recopié. Posé par le DOM, il passe partout.
    if (olds[i].style?.cssText) node.style.cssText = olds[i].style.cssText;
  });
  copy.classList.remove('zz-turn', 'zz-shake');
  // Une carte du bandeau se mesure en `em` : hors de lui, elle changerait de taille.
  if (el.isConnected) copy.style.fontSize = getComputedStyle(el).fontSize;
  return copy;
}
