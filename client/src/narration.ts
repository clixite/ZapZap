import { cardId, handValue, isJoker, type Card, type CardId, type GameView, type TransientEvent } from '@zapzap/shared';
import { eventText } from './components/LiveFeedback';
import { REVEAL_AT } from './hooks/useStagedView';
import { createTimers } from './hooks/useTimers';
import { t } from './i18n';

/**
 * Raconter la partie à qui ne la voit pas.
 *
 * Cinq zones parlaient chacune de leur côté : le bandeau de tour, la ligne
 * d'annonce, le voile de ZapZap, le décompte, le bouton. Contre trois robots,
 * cela faisait neuf messages en trois secondes — onze secondes de parole —, et
 * pas un ne disait la carte qu'on venait de piocher. Une seule voix, donc, qui
 * choisit quand parler et ce qui mérite d'être dit :
 *
 *  - **mon tour passe devant** : « à vous de défausser » d'abord, puis ce que les
 *    autres ont fait, en une phrase. Qui sait déjà peut jouer sans attendre ;
 *  - **les autres se regroupent** : leurs coups s'accumulent, et sortent à mon
 *    tour ou après un silence. Un robot joue toutes les 800 ms, il ne coupe donc
 *    jamais la parole ; un humain qui réfléchit laisse le temps de le raconter ;
 *  - **l'évident se tait** : qui ne prend rien à la défausse a pioché au talon,
 *    inutile de le répéter à chaque tour. Les réactions et une connexion perdue
 *    puis retrouvée dans la seconde ne changent rien au jeu.
 *
 * On ne dit que ce qui est montré : ma main, et les coups publics. Une carte
 * tirée du talon par un autre n'est pas dans la vue, elle ne peut pas être ici.
 */
export type Say = (text: string, urgent?: boolean) => void;

export interface Narrator {
  /** Une vue du serveur vient d'arriver. Toujours avant l'événement qui l'explique. */
  see: (view: GameView | null) => void;
  hear: (event: TransientEvent) => void;
  /** J'ai posé ces cartes moi-même : inutile de me les relire. */
  played: (cards: readonly CardId[]) => void;
  stop: () => void;
}

/** Le temps que l'événement rejoigne la vue qui le précède. */
const GATHER_MS = 250;
/** Plus long que l'écart entre deux coups de robot : la table s'est tue. */
const QUIET_MS = 1_600;
/** On prévient à vingt secondes, le temps de choisir, puis une dernière fois. */
const WARN_AT_S = [20, 10] as const;
/** Au-delà, on ne suit plus un récit, on l'endure : seuls les derniers coups comptent. */
const STORY_MAX = 8;

type Item =
  | { kind: 'play'; playerId: string; cards: Card[] | null; taken: Card | null }
  | { kind: 'link'; playerId: string; text: string }
  | { kind: 'news'; text: string };

export function cardName(card: Card): string {
  const names = t().card;
  if (isJoker(card)) return t().spoken.joker;
  return t().spoken.card(names.ranks[card.rank] ?? String(card.rank), names.suits[card.suit] ?? card.suit);
}

const list = (cards: Card[]) => cards.map(cardName).join(', ');
/** Sans point final, la synthèse vocale enchaîne deux phrases d'un seul souffle. */
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

export function createNarrator(say: Say): Narrator {
  const timers = createTimers();
  let view: GameView | null = null;
  let hand = new Set<CardId>();
  /** Ce qui vient d'entrer dans ma main, tant qu'on ne l'a pas dit. */
  let gained: Card[] = [];
  let mine: string | null = null;
  let story: Item[] = [];
  let moment = '';
  /** Celui qu'on a déjà dit attendre. */
  let waiting = '';
  /** Ma phrase de tour est en route. */
  let due = false;

  const nameOf = (id: string) => view?.players.find((p) => p.id === id)?.pseudo ?? '…';
  const speak = (parts: (string | null)[], urgent?: boolean) => {
    const text = parts.filter((part): part is string => !!part).map(sentence).join(' ');
    if (text) say(text, urgent);
  };

  const tell = (item: Item): string => {
    if (item.kind !== 'play') return item.text;
    const { cards, taken } = item;
    const pseudo = nameOf(item.playerId);
    if (cards && taken) return t().spoken.playsTakes(pseudo, list(cards), cardName(taken));
    return cards ? t().feed.plays(pseudo, list(cards)) : t().spoken.takes(pseudo, cardName(taken!));
  };
  const flush = () => {
    const told = story.map(tell);
    story = [];
    return told;
  };
  const add = (item: Item) => {
    story = [...story, item].slice(-STORY_MAX);
    // Elle emportera ce coup-ci.
    if (!due) hush();
  };
  /** Attendre que la table se taise, puis dire où l'on en est. */
  const hush = () =>
    timers.set('quiet', QUIET_MS, () => {
      const next = view && (pendingId(view) ?? view.you);
      const announce = next !== null && next !== view?.you && next !== waiting;
      waiting = next ?? '';
      const theirs = view?.phase === 'dealing' ? t().table.theirDeal : t().table.theirTurn;
      speak([...flush(), announce ? theirs(nameOf(next)) : null]);
    });

  const myTurn = (now: GameView): (string | null)[] => {
    if (now.phase === 'dealing') return [t().table.yourDeal];
    const round = now.round!;
    if (round.turnStep === 'draw') {
      const options = (round.drawOptions ?? []).map((option) => option.card);
      return [t().spoken.yourDraw, options.length > 0 ? t().spoken.takeable(list(options)) : null];
    }
    return [t().spoken.yourDiscard, round.canZap ? t().spoken.canZap(handValue(round.myHand)) : null];
  };

  const verdict = (now: GameView): (string | null)[] => {
    const round = now.round!;
    const points = round.roundScores?.[now.you];
    const me = now.players.find((p) => p.id === now.you);
    return [
      round.zapCall ? (round.zapCall.success ? t().recap.callWon : t().recap.callLost) : t().recap.stuck,
      points === undefined ? null : t().spoken.score(points),
      me ? t().spoken.total(me.totalScore) : null,
    ];
  };

  const scored = (now: GameView, arriving: boolean) => {
    // Les coups d'avant l'annonce n'aident plus à rien : la manche est jouée.
    story = story.filter((item) => item.kind !== 'play');
    const call = now.round?.zapCall;
    const caller = !call ? null : call.playerId === now.you ? t().spoken.youAnnounce : t().spoken.announces(nameOf(call.playerId));
    if (arriving || !call) return speak([...flush(), caller, ...verdict(now)]);
    speak([...flush(), caller]);
    // Le verdict attend l'écran : le dire avant le tampon gâcherait l'annonce.
    timers.set('verdict', REVEAL_AT, () => speak(verdict(now)));
  };

  const watchClock = (deadline: number | null) => {
    for (const left of WARN_AT_S) {
      const wait = deadline === null ? 0 : deadline - left * 1000 - Date.now();
      if (wait <= 0) timers.clear(`left-${left}`);
      else timers.set(`left-${left}`, wait, () => say(t().spoken.hurry(left), left === WARN_AT_S[1]));
    }
  };

  return {
    see: (now) => {
      const before = view;
      view = now;
      if (!now) {
        story = [];
        moment = '';
        return timers.clearAll();
      }

      const cards = now.round?.myHand ?? [];
      const sameRound = before?.code === now.code && before.round?.roundIndex === now.round?.roundIndex;
      const fresh = cards.filter((card) => !hand.has(cardId(card)));
      if (!sameRound) gained = [];
      else if (fresh.length > 0) gained = fresh;
      hand = new Set(cards.map(cardId));

      watchClock(isMine(now) ? (now.turnDeadline ?? null) : null);

      const next = momentOf(now);
      if (next === moment) return;
      const arriving = moment === '';
      moment = next;
      timers.clear('turn');
      timers.clear('quiet');
      due = isMine(now);
      if (now.phase === 'round-scoring') scored(now, arriving);
      else if (due) {
        waiting = now.you;
        timers.set('turn', GATHER_MS, () => {
          due = false;
          speak([...(view ? myTurn(view) : []), ...flush()]);
        });
      } else if (now.phase === 'playing' || now.phase === 'dealing') hush();
    },

    hear: (event) => {
      if (!view) return;
      const last = story.at(-1);
      switch (event.type) {
        case 'dealt':
          add({ kind: 'news', text: eventText(event, view) ?? '' });
          return add({ kind: 'news', text: t().hand.worth(handValue(view.round?.myHand ?? [])) });
        case 'discarded': {
          const { cards } = event.combo;
          if (event.playerId !== view.you) return add({ kind: 'play', playerId: event.playerId, cards, taken: null });
          if (cards.map(cardId).sort().join() !== mine) speak([t().spoken.playedForYou(list(cards))]);
          mine = null;
          return;
        }
        case 'drew-stock':
        case 'drew-discard': {
          if (event.playerId === view.you) {
            const card = event.type === 'drew-discard' ? event.card : gained[0];
            gained = [];
            if (!card) return;
            const said = event.type === 'drew-discard' ? t().spoken.took : t().spoken.drew;
            return speak([said(cardName(card)), t().hand.worth(handValue(view.round?.myHand ?? []))]);
          }
          if (event.type === 'drew-stock') return;
          if (last?.kind === 'play' && last.playerId === event.playerId && !last.taken) {
            last.taken = event.card;
            return;
          }
          return add({ kind: 'play', playerId: event.playerId, cards: null, taken: event.card });
        }
        // L'annonce et les points se disent sur la vue, au rythme de l'écran.
        case 'zap-called':
          return;
        case 'player-reconnected': {
          const lost = story.findIndex((item) => item.kind === 'link' && item.playerId === event.playerId);
          if (lost >= 0) return void story.splice(lost, 1);
          return add({ kind: 'news', text: eventText(event, view) ?? '' });
        }
        case 'player-disconnected':
          return add({ kind: 'link', playerId: event.playerId, text: eventText(event, view) ?? '' });
        default: {
          const text = eventText(event, view);
          if (text) add({ kind: 'news', text });
        }
      }
    },

    played: (cards) => void (mine = [...cards].sort().join()),
    stop: timers.clearAll,
  };
}

function pendingId(view: GameView): string | null {
  const seat = view.phase === 'dealing' ? view.round?.dealerSeat : view.round?.currentSeat;
  return view.players.find((p) => p.seat === seat)?.id ?? null;
}

/** À moi d'agir — et pas au robot qui joue pour moi pendant ma pause. */
export function isMine(view: GameView): boolean {
  if (view.phase !== 'dealing' && view.phase !== 'playing') return false;
  return pendingId(view) === view.you && !view.players.find((p) => p.id === view.you)?.away;
}

/** Ce qui, en changeant, donne quelque chose à dire. */
function momentOf(view: GameView): string {
  const step = isMine(view) ? view.round?.turnStep : '';
  return [view.code, view.phase, view.round?.roundIndex, pendingId(view), step].join();
}
