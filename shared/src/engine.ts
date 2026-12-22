import { isBotId } from './bot';
import {
  cardFromId,
  cardId,
  cardValue,
  fullDeck,
  handValue,
  hashSeed,
  mulberry32,
  sameCard,
  shuffle,
  sortHand,
} from './cards';
import { classify, findCombos, isLegalCombo, orderedCombo, pickableFrom } from './combos';
import {
  DEAL_CHOICES,
  DEFAULT_VARIANTS,
  MAX_PLAYERS,
  MAX_TURNS_PER_PLAYER,
  MIN_PLAYERS,
  comboOptions,
  dealFits,
  isDealChoice,
  isEliminated,
  isZapVariants,
  nextTotal,
  resolveZap,
  type ZapVariants,
} from './rules';
import {
  DEFAULT_PACE,
  DEFAULT_VISIBILITY,
  isGamePace,
  isVisibility,
  type CardId,
  type GamePace,
  type GameState,
  type Player,
  type RoundState,
  type Visibility,
} from './types';

export type EngineErrorCode =
  | 'BAD_PHASE'
  | 'BAD_STEP'
  | 'NOT_HOST'
  | 'NOT_DEALER'
  | 'NOT_YOUR_TURN'
  | 'NOT_ENOUGH_PLAYERS'
  | 'ROOM_FULL'
  | 'PLAYER_NOT_FOUND'
  | 'ILLEGAL_DEAL_COUNT'
  | 'ILLEGAL_COMBO'
  | 'ILLEGAL_DRAW'
  | 'ZAP_TOO_HIGH'
  | 'ILLEGAL_VARIANT';

export type DrawSource = { source: 'stock' } | { source: 'discard'; cardId: CardId };

export type GameAction =
  | { type: 'ADD_PLAYER'; player: Pick<Player, 'id' | 'pseudo' | 'avatar'> & { photo?: string | null } }
  | { type: 'REMOVE_PLAYER'; playerId: string }
  | { type: 'UPDATE_PROFILE'; playerId: string; pseudo: string; avatar: string; photo?: string | null }
  | { type: 'SET_CONNECTED'; playerId: string; connected: boolean }
  | { type: 'SET_AWAY'; playerId: string; away: boolean }
  | { type: 'FORFEIT'; playerId: string }
  /** Confier la table à un humain : décidé par le serveur, jamais demandé par un joueur. */
  | { type: 'PASS_HOST'; playerId: string }
  | { type: 'SET_VARIANTS'; playerId: string; variants: ZapVariants }
  | { type: 'SET_PACE'; playerId: string; pace: GamePace }
  | { type: 'SET_VISIBILITY'; playerId: string; visibility: Visibility }
  | { type: 'SET_GROUP'; playerId: string; groupId: string | null }
  | { type: 'START_GAME'; playerId: string }
  | { type: 'DEAL'; playerId: string; handSize: number }
  | { type: 'DISCARD'; playerId: string; cardIds: CardId[] }
  | { type: 'DRAW'; playerId: string; from: DrawSource }
  | { type: 'CALL_ZAP'; playerId: string }
  | { type: 'NEXT_ROUND'; playerId: string };

export type EngineResult = { ok: true; state: GameState } | { ok: false; error: EngineErrorCode };

function err(error: EngineErrorCode): EngineResult {
  return { ok: false, error };
}

export function createGame(
  code: string,
  seed: string,
  createdAt: number,
  host: Pick<Player, 'id' | 'pseudo' | 'avatar'> & { photo?: string | null },
): GameState {
  return {
    code,
    hostId: host.id,
    phase: 'lobby',
    players: [{ ...host, seat: 0, connected: true, totalScore: 0, eliminated: false, away: false }],
    maxPlayers: MAX_PLAYERS,
    variants: { ...DEFAULT_VARIANTS },
    pace: DEFAULT_PACE,
    visibility: DEFAULT_VISIBILITY,
    round: null,
    roundIndex: 0,
    createdAt,
    seed,
  };
}

/* ------------------------------------------------------------------ */
/* Ordre du tour                                                       */
/* ------------------------------------------------------------------ */

export function activePlayers(state: GameState): Player[] {
  return state.players.filter((p) => !p.eliminated);
}

function playerBySeat(state: GameState, seat: number): Player {
  const p = state.players.find((pl) => pl.seat === seat);
  if (!p) throw new Error(`Aucun joueur au siège ${seat}`);
  return p;
}

/**
 * Siège suivant, en sautant les éliminés.
 *
 * Un joueur sorti garde son siège — il reste au tableau des scores et sa place
 * autour de la table ne bouge pas — mais il est ignoré par l'ordre du tour comme
 * par la rotation du donneur.
 */
function nextActiveSeat(state: GameState, seat: number): number {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const candidate = (seat + i) % n;
    if (!playerBySeat(state, candidate).eliminated) return candidate;
  }
  return seat;
}

/* ------------------------------------------------------------------ */
/* L'hôte                                                              */
/* ------------------------------------------------------------------ */

/** À qui revient la table : un humain présent, sinon un humain, sinon un robot. */
function heirOf(state: GameState): Player | undefined {
  const candidates = activePlayers(state);
  const humans = candidates.filter((p) => !isBotId(p.id));
  return humans.find((p) => p.connected && !p.away) ?? humans[0] ?? candidates[0];
}

/**
 * Reprend la barre à un robot, ou à quelqu'un qui n'est plus à table, dès qu'un
 * humain est là pour la tenir.
 *
 * Un robot n'en hérite que quand il ne reste personne, et il ne sait ni lancer,
 * ni régler, ni inviter : s'il la gardait à l'arrivée d'un humain, la table
 * serait perdue pour tout le monde. Un hôte disparu, c'est pareil.
 */
function relieveBotHost(state: GameState): void {
  if (!isBotId(state.hostId) && state.players.some((p) => p.id === state.hostId)) return;
  const heir = heirOf(state);
  if (heir) state.hostId = heir.id;
}

/* ------------------------------------------------------------------ */
/* Cycle de la manche                                                  */
/* ------------------------------------------------------------------ */

/** Ouvre la phase de donne : le donneur doit encore choisir la taille des mains. */
function openDealing(state: GameState, roundIndex: number, dealerSeat: number): void {
  state.roundIndex = roundIndex;
  state.round = {
    roundIndex,
    dealerSeat,
    handSize: null,
    hands: {},
    stock: [],
    discardPile: [],
    lastDiscard: null,
    pendingDiscard: null,
    currentSeat: dealerSeat,
    turnStep: 'discard',
    turnsPlayed: 0,
    log: [],
    zapCall: null,
    roundScores: null,
  };
  state.phase = 'dealing';
}

/** Le donneur a tranché : on distribue et la manche commence. */
function dealRound(state: GameState, handSize: number): void {
  const round = state.round!;
  const players = activePlayers(state);
  const deck = shuffle(fullDeck(state.variants.jokers), `${state.seed}:round:${round.roundIndex}`);

  const hands: RoundState['hands'] = {};
  players.forEach((p, i) => {
    hands[p.id] = sortHand(deck.slice(i * handSize, (i + 1) * handSize));
  });

  const dealt = players.length * handSize;
  const upCard = deck[dealt];
  const stock = deck.slice(dealt + 1);

  round.handSize = handSize;
  round.hands = hands;
  round.stock = stock;
  round.discardPile = [];
  // La carte retournée ouvre la défausse. Elle n'appartient à personne, donc le
  // premier joueur peut la ramasser : c'est la seule fois de la manche où la
  // défausse disponible ne vient pas d'un adversaire.
  round.lastDiscard = { playerId: '', combo: { kind: 'single', cards: [upCard] } };
  round.pendingDiscard = null;
  round.currentSeat = nextActiveSeat(state, round.dealerSeat);
  round.turnStep = 'discard';
  round.log = [{ type: 'deal', dealerSeat: round.dealerSeat, handSize, upCard }];
  state.phase = 'playing';
}

/**
 * Fin de tour : on enterre la défausse devenue inaccessible et on passe la main.
 *
 * C'est ici que se joue l'interdiction de reprendre sa propre défausse, et elle
 * se joue par construction plutôt que par contrôle : ce que le joueur vient de
 * poser attend dans `pendingDiscard`, hors de portée, et ne devient ramassable
 * qu'une fois la main passée au suivant.
 */
function endTurn(state: GameState): void {
  const round = state.round!;
  if (round.lastDiscard) round.discardPile.push(...round.lastDiscard.combo.cards);
  round.lastDiscard = round.pendingDiscard;
  round.pendingDiscard = null;
  round.currentSeat = nextActiveSeat(state, round.currentSeat);
  round.turnStep = 'discard';
  round.turnsPlayed += 1;

  if (round.turnsPlayed >= MAX_TURNS_PER_PLAYER * activePlayers(state).length) {
    endRoundStalemate(state);
  }
}

/**
 * Manche bloquée : personne n'a pu annoncer, on compte les mains.
 *
 * Chacun marque le total de sa main, personne ne prend les 30 points — il n'y a
 * pas eu d'annonce, donc pas d'annonce ratée à sanctionner. Voir
 * `MAX_TURNS_PER_PLAYER` pour la raison d'être de ce garde-fou.
 */
function endRoundStalemate(state: GameState): void {
  const round = state.round!;
  const players = activePlayers(state);

  round.roundScores = Object.fromEntries(players.map((p) => [p.id, handValue(round.hands[p.id] ?? [])]));
  round.zapCall = null;
  round.log.push({ type: 'stalemate', turns: round.turnsPlayed });

  for (const p of players) {
    p.totalScore = nextTotal(p.totalScore, round.roundScores[p.id] ?? 0, state.variants);
  }
  eliminateBusted(state, players);
  state.phase = 'round-scoring';
}

/** Clôt la manche sur une annonce et calcule les scores. */
function scoreRound(state: GameState, callerId: string): void {
  const round = state.round!;
  const players = activePlayers(state);
  const hands = Object.fromEntries(players.map((p) => [p.id, round.hands[p.id] ?? []]));
  const resolution = resolveZap(hands, callerId);

  round.zapCall = {
    playerId: callerId,
    value: resolution.callerValue,
    hands,
    beatenBy: resolution.beatenBy,
    success: resolution.success,
  };
  round.roundScores = resolution.scores;
  round.log.push({
    type: 'zap',
    playerId: callerId,
    handValue: resolution.callerValue,
    success: resolution.success,
  });

  for (const p of players) {
    p.totalScore = nextTotal(p.totalScore, resolution.scores[p.id] ?? 0, state.variants);
  }
  eliminateBusted(state, players);
  state.phase = 'round-scoring';
}

/**
 * Sort les joueurs qui viennent d'atteindre 100.
 *
 * Tous ceux qui sortent sur la même manche partagent le même rang : ils sont
 * sortis ensemble, rien ne permet de les départager.
 */
function eliminateBusted(state: GameState, players: Player[]): void {
  for (const p of players) {
    if (isEliminated(p.totalScore)) p.eliminated = true;
  }
}

/**
 * La partie est-elle finie ?
 *
 * Dès qu'un joueur dépasse 100, oui — pour tout le monde en même temps. C'est
 * la règle du jeu, pas un réglage : voir le commentaire de `ZapVariants`.
 *
 * Un départ volontaire ne compte pas : quelqu'un qui ferme l'application au
 * deuxième tour terminerait la partie des cinq autres.
 */
function isGameOver(state: GameState): boolean {
  return state.players.some((p) => p.eliminated && !p.forfeited);
}

/**
 * Le classement final : le moins de points devant.
 *
 * Tout le jeu consiste à ne pas marquer, donc le total suffit à départager, et
 * il départage **tout le monde d'un coup** — celui qui a fait sauter la partie
 * se retrouve naturellement dernier, puisqu'il est le seul au-dessus de 100.
 * Plus besoin de deux barèmes, un pour les sortis et un pour les survivants :
 * la partie s'arrête d'un bloc, elle se classe d'un bloc.
 *
 * À total égal, rang égal, et le suivant saute : 1, 1, 3. Rien dans le jeu ne
 * départage deux joueurs au même score — la victoire est partagée. L'ordre des
 * sièges, lui, tranchait en silence pour le premier assis.
 *
 * Ceux qui ont quitté la table en cours de route passent derrière, dans l'ordre
 * où ils sont partis. Abandonner n'est pas finir : les classer au score
 * reviendrait à récompenser celui qui s'en va pendant qu'il mène.
 */
function rankAll(state: GameState): void {
  const quitters = state.players.filter((p) => p.forfeited);
  const played = state.players.filter((p) => !p.forfeited);

  for (const p of played) {
    p.finishRank = 1 + played.filter((other) => other.totalScore < p.totalScore).length;
  }
  // Leur `finishRank` provisoire, posé au moment du départ, encode déjà l'ordre
  // dans lequel ils ont quitté : on le conserve pour trier entre eux.
  [...quitters]
    .sort((a, b) => (a.finishRank ?? 0) - (b.finishRank ?? 0))
    .forEach((p, i) => {
      p.finishRank = played.length + i + 1;
    });
}

/* ------------------------------------------------------------------ */
/* Réducteur                                                           */
/* ------------------------------------------------------------------ */

export function applyAction(prev: GameState, action: GameAction): EngineResult {
  const state = structuredClone(prev);

  switch (action.type) {
    case 'ADD_PLAYER': {
      if (state.players.some((p) => p.id === action.player.id)) return { ok: true, state };
      if (state.phase !== 'lobby') return err('BAD_PHASE');
      if (state.players.length >= state.maxPlayers) return err('ROOM_FULL');
      state.players.push({
        ...action.player,
        seat: state.players.length,
        connected: true,
        totalScore: 0,
        eliminated: false,
        away: false,
      });
      if (state.visibility === 'public' && !isBotId(action.player.id)) state.strangers = true;
      relieveBotHost(state);
      return { ok: true, state };
    }

    case 'REMOVE_PLAYER': {
      if (state.phase !== 'lobby') return err('BAD_PHASE');
      const idx = state.players.findIndex((p) => p.id === action.playerId);
      if (idx === -1) return err('PLAYER_NOT_FOUND');
      state.players.splice(idx, 1);
      state.players.forEach((p, i) => (p.seat = i));
      if (state.hostId === action.playerId && state.players.length > 0) {
        // Un robot ne devient jamais hôte tant qu'il reste un humain.
        state.hostId = (heirOf(state) ?? state.players[0]).id;
      }
      return { ok: true, state };
    }

    case 'UPDATE_PROFILE': {
      const p = state.players.find((pl) => pl.id === action.playerId);
      if (!p) return err('PLAYER_NOT_FOUND');
      p.pseudo = action.pseudo;
      p.avatar = action.avatar;
      if (action.photo !== undefined) p.photo = action.photo;
      return { ok: true, state };
    }

    case 'SET_CONNECTED': {
      const p = state.players.find((pl) => pl.id === action.playerId);
      if (!p) return err('PLAYER_NOT_FOUND');
      p.connected = action.connected;
      if (p.connected) relieveBotHost(state);
      return { ok: true, state };
    }

    case 'SET_AWAY': {
      const p = state.players.find((pl) => pl.id === action.playerId);
      if (!p) return err('PLAYER_NOT_FOUND');
      p.away = action.away;
      return { ok: true, state };
    }

    case 'PASS_HOST': {
      const p = activePlayers(state).find((pl) => pl.id === action.playerId && !isBotId(pl.id));
      if (!p) return err('PLAYER_NOT_FOUND');
      state.hostId = p.id;
      return { ok: true, state };
    }

    /*
     * Quitter la partie pour de bon, en cours de jeu.
     *
     * Au salon, partir c'est libérer son siège — `REMOVE_PLAYER` s'en charge.
     * Une fois la partie lancée, les sièges et les scores en dépendent : on ne
     * peut pas retirer quelqu'un du tableau sans réécrire la manche. Le départ
     * prend donc la même forme qu'une élimination, avec la mention qu'il était
     * volontaire.
     *
     * Trois choses à démêler, et chacune bloquait la table si on l'oubliait :
     * la main du partant retourne à la défausse — elle reviendra en jeu au
     * remélange plutôt que de disparaître du paquet ; son tour, s'il l'avait,
     * passe au suivant ; et sa charge de donneur passe elle aussi, sans quoi la
     * manche attendait indéfiniment une donne qui ne viendrait jamais.
     */
    case 'FORFEIT': {
      const p = state.players.find((pl) => pl.id === action.playerId);
      if (!p) return err('PLAYER_NOT_FOUND');
      if (state.phase === 'lobby') return applyAction(prev, { type: 'REMOVE_PLAYER', playerId: p.id });
      if (state.phase === 'game-over' || p.eliminated) return { ok: true, state };

      p.eliminated = true;
      p.forfeited = true;
      p.away = false;

      /*
       * L'hôte qui part emporte la barre avec lui.
       *
       * En temps réel, seul l'hôte peut lancer la manche suivante. S'il quitte
       * pendant la partie, les autres restaient bloqués sur l'écran de score,
       * sans aucune issue, jusqu'à ce que la table expire — le blocage le plus
       * facile à provoquer de tout le serveur. `REMOVE_PLAYER` transfère déjà
       * l'hôte, mais il ne s'applique qu'au salon.
       */
      if (state.hostId === p.id) {
        const heir = heirOf(state);
        if (heir) state.hostId = heir.id;
      }
      // Dernier du classement parmi ceux encore en lice au moment du départ.
      p.finishRank = activePlayers(state).length + 1;

      const round = state.round;
      // Les cartes ne retournent au paquet que si une manche est en cours. En
      // phase de décompte, `revealedHands` lit ces mains : les vider ferait
      // apparaître une main vide en face d'un score non nul.
      const inPlay = state.phase === 'playing' || state.phase === 'dealing';
      if (round && inPlay) {
        const hand = round.hands[p.id] ?? [];
        if (hand.length > 0) round.discardPile.push(...hand);
        round.hands[p.id] = [];
        // Sa pose en suspens revient à la défausse : personne n'en héritera.
        if (round.pendingDiscard?.playerId === p.id) {
          round.discardPile.push(...round.pendingDiscard.combo.cards);
          round.pendingDiscard = null;
        }
        round.log.push({ type: 'forfeit', playerId: p.id, endedTurn: round.currentSeat === p.seat });
      }

      if (activePlayers(state).length <= 1) {
        rankAll(state);
        state.phase = 'game-over';
        return { ok: true, state };
      }

      if (round) {
        if (state.phase === 'dealing' && round.dealerSeat === p.seat) {
          round.dealerSeat = nextActiveSeat(state, p.seat);
        }
        /*
         * Le tour se clôt par `endTurn`, pas à la main.
         *
         * Avancer `currentSeat` sans passer par lui laissait `lastDiscard`
         * intact : le joueur suivant pouvait ramasser dans une défausse vieille
         * de deux tours — le seul cas du jeu où cela arrive — et le garde-fou
         * anti-blocage se décalait d'un cran à chaque départ.
         */
        if (state.phase === 'playing' && round.currentSeat === p.seat) {
          endTurn(state);
        }
      }
      return { ok: true, state };
    }

    case 'SET_VARIANTS': {
      if (state.phase !== 'lobby') return err('BAD_PHASE');
      if (action.playerId !== state.hostId) return err('NOT_HOST');
      if (!isZapVariants(action.variants)) return err('ILLEGAL_VARIANT');
      state.variants = { ...DEFAULT_VARIANTS, ...action.variants };
      return { ok: true, state };
    }

    case 'SET_PACE': {
      if (state.phase !== 'lobby') return err('BAD_PHASE');
      if (action.playerId !== state.hostId) return err('NOT_HOST');
      if (!isGamePace(action.pace)) return err('ILLEGAL_VARIANT');
      state.pace = action.pace;
      return { ok: true, state };
    }

    case 'SET_VISIBILITY': {
      if (state.phase !== 'lobby') return err('BAD_PHASE');
      if (action.playerId !== state.hostId) return err('NOT_HOST');
      if (!isVisibility(action.visibility)) return err('ILLEGAL_VARIANT');
      state.visibility = action.visibility;
      return { ok: true, state };
    }

    case 'SET_GROUP': {
      if (state.phase !== 'lobby') return err('BAD_PHASE');
      if (action.playerId !== state.hostId) return err('NOT_HOST');
      state.groupId = action.groupId;
      return { ok: true, state };
    }

    case 'START_GAME': {
      if (state.phase !== 'lobby') return err('BAD_PHASE');
      if (action.playerId !== state.hostId) return err('NOT_HOST');
      if (state.players.length < MIN_PLAYERS) return err('NOT_ENOUGH_PLAYERS');
      const rand = mulberry32(hashSeed(`${state.seed}:dealer`));
      openDealing(state, 0, Math.floor(rand() * state.players.length));
      return { ok: true, state };
    }

    case 'DEAL': {
      if (state.phase !== 'dealing' || !state.round) return err('BAD_PHASE');
      const dealer = playerBySeat(state, state.round.dealerSeat);
      if (dealer.id !== action.playerId) return err('NOT_DEALER');
      if (!isDealChoice(action.handSize)) return err('ILLEGAL_DEAL_COUNT');
      const deckSize = fullDeck(state.variants.jokers).length;
      if (!dealFits(activePlayers(state).length, action.handSize, deckSize)) return err('ILLEGAL_DEAL_COUNT');
      dealRound(state, action.handSize);
      return { ok: true, state };
    }

    case 'CALL_ZAP': {
      if (state.phase !== 'playing' || !state.round) return err('BAD_PHASE');
      const round = state.round;
      // L'annonce se fait au début de son tour, avant toute défausse : une fois
      // la carte posée, il est trop tard.
      if (round.turnStep !== 'discard') return err('BAD_STEP');
      if (playerBySeat(state, round.currentSeat).id !== action.playerId) return err('NOT_YOUR_TURN');
      if (handValue(round.hands[action.playerId] ?? []) > state.variants.zapThreshold) return err('ZAP_TOO_HIGH');
      scoreRound(state, action.playerId);
      return { ok: true, state };
    }

    case 'DISCARD': {
      if (state.phase !== 'playing' || !state.round) return err('BAD_PHASE');
      const round = state.round;
      if (round.turnStep !== 'discard') return err('BAD_STEP');
      if (playerBySeat(state, round.currentSeat).id !== action.playerId) return err('NOT_YOUR_TURN');

      const hand = round.hands[action.playerId] ?? [];
      const opts = comboOptions(state.variants);
      const cards = action.cardIds.map(cardFromId);
      if (!isLegalCombo(hand, cards, opts)) return err('ILLEGAL_COMBO');

      const kind = classify(cards, opts)!;
      const combo = orderedCombo({ kind, cards });

      // Retrait carte par carte : `filter` sur l'identifiant retirerait les deux
      // exemplaires si le paquet en contenait deux du même identifiant.
      const remaining = [...hand];
      for (const card of cards) {
        const idx = remaining.findIndex((c) => sameCard(c, card));
        remaining.splice(idx, 1);
      }
      round.hands[action.playerId] = sortHand(remaining);
      round.pendingDiscard = { playerId: action.playerId, combo };
      round.turnStep = 'draw';
      // Le journal garde sa propre copie : c'est une archive, et la pose, elle,
      // continue de vivre sur la table, où le joueur suivant peut y puiser.
      round.log.push({ type: 'discard', playerId: action.playerId, combo: { kind, cards: [...combo.cards] } });
      return { ok: true, state };
    }

    case 'DRAW': {
      if (state.phase !== 'playing' || !state.round) return err('BAD_PHASE');
      const round = state.round;
      if (round.turnStep !== 'draw') return err('BAD_STEP');
      if (playerBySeat(state, round.currentSeat).id !== action.playerId) return err('NOT_YOUR_TURN');

      if (action.from.source === 'stock') {
        if (round.stock.length === 0) {
          // Pioche épuisée : on remélange les cartes enterrées. La défausse
          // ramassable reste sur la table, elle est encore en jeu.
          if (round.discardPile.length === 0) return err('ILLEGAL_DRAW');
          round.stock = shuffle(
            round.discardPile,
            `${state.seed}:reshuffle:${round.roundIndex}:${round.log.length}`,
          );
          round.log.push({ type: 'reshuffle', cards: round.discardPile.length });
          round.discardPile = [];
        }
        const card = round.stock.shift()!;
        round.hands[action.playerId] = sortHand([...(round.hands[action.playerId] ?? []), card]);
        round.log.push({ type: 'draw-stock', playerId: action.playerId });
      } else {
        if (!round.lastDiscard) return err('ILLEGAL_DRAW');
        const { playerId: author, combo } = round.lastDiscard;
        const wanted = cardFromId(action.from.cardId);
        const card = pickableFrom(combo, comboOptions(state.variants)).find((c) => sameCard(c, wanted));
        if (!card) return err('ILLEGAL_DRAW');
        // Une pose neuve plutôt qu'un retrait en place : `structuredClone`
        // conserve les partages, donc rogner ce tableau rognerait aussi tout ce
        // qui le référence ailleurs dans l'état.
        round.lastDiscard = {
          playerId: author,
          combo: { ...combo, cards: combo.cards.filter((c) => c !== card) },
        };
        round.hands[action.playerId] = sortHand([...(round.hands[action.playerId] ?? []), card]);
        round.log.push({ type: 'draw-discard', playerId: action.playerId, card });
      }

      endTurn(state);
      return { ok: true, state };
    }

    case 'NEXT_ROUND': {
      if (state.phase !== 'round-scoring' || !state.round) return err('BAD_PHASE');
      // En temps réel l'hôte donne le rythme, il laisse la table lire les
      // scores. En asynchrone il peut être absent des heures : chacun peut
      // relancer, sinon la partie s'arrête sur son absence.
      const canAdvance =
        state.pace === 'async'
          ? state.players.some((p) => p.id === action.playerId)
          : action.playerId === state.hostId;
      if (!canAdvance) return err('NOT_HOST');

      if (isGameOver(state)) {
        rankAll(state);
        state.phase = 'game-over';
        return { ok: true, state };
      }
      openDealing(state, state.roundIndex + 1, nextActiveSeat(state, state.round.dealerSeat));
      return { ok: true, state };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Coups par défaut (auto-play serveur)                                */
/* ------------------------------------------------------------------ */

/**
 * Ce que joue le serveur pour un joueur qui laisse expirer son tour.
 *
 * Le principe est celui de Rikiki : jamais le meilleur coup, toujours le plus
 * neutre. Un joueur absent ne doit ni être avantagé ni voir sa partie sabotée.
 */
export function defaultDealChoice(): number {
  return DEAL_CHOICES[Math.floor(DEAL_CHOICES.length / 2)];
}

/** La carte la plus chère, posée seule : purger les figures ne dessert personne. */
export function defaultDiscard(state: GameState, playerId: string): CardId[] {
  const hand = state.round?.hands[playerId] ?? [];
  // Main vide : `reduce` partirait d'un accumulateur `undefined` et lèverait
  // une exception. C'est un chemin de secours, appelé depuis un minuteur —
  // l'exception y tuerait le processus entier, pas seulement cette table.
  if (hand.length === 0) return [];
  const worst = hand.reduce((max, c) => (cardValue(c) > cardValue(max) ? c : max), hand[0]);
  return [cardId(worst)];
}

/** Pioche à l'aveugle : le coup qui ne renseigne personne. */
export function defaultDraw(state: GameState): DrawSource {
  const round = state.round!;
  if (round.stock.length > 0 || round.discardPile.length > 0) return { source: 'stock' };
  const [card] = pickableFrom(round.lastDiscard!.combo, comboOptions(state.variants));
  return { source: 'discard', cardId: cardId(card) };
}

export { cardFromId, cardId, findCombos, pickableFrom };
