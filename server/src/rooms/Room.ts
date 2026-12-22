import { randomBytes } from 'node:crypto';
import {
  applyAction,
  botMove,
  botProfile,
  cardId,
  createGame,
  defaultDealChoice,
  defaultDiscard,
  defaultDraw,
  isBotId,
  type EngineErrorCode,
  type EngineResult,
  type GameAction,
  type GameState,
  type GameView,
  type Player,
  type RoomClosedCode,
  type TransientEvent,
} from '@zapzap/shared';
import { config } from '../config';
import { describeError, log } from '../log';
import type { Broadcaster, Tab } from '../sockets/contract';
import { dealChoicesFor, viewFor } from '../sockets/views';

export interface RoomCallbacks {
  onChanged?: (room: Room) => void;
  onGameOver?: (room: Room) => void;
  onEmpty?: (room: Room) => void;
  /**
   * C'est au tour de quelqu'un qui n'est pas là pour le voir.
   *
   * La table ne sait pas envoyer de notification — ce n'est pas son travail —
   * mais elle est la seule à savoir *quand* : au changement de tour, en
   * asynchrone, vers un humain sans onglet ouvert.
   */
  onTurnAwaited?: (room: Room, playerId: string) => void;
  /**
   * Il va être exclu, et n'a pas la table sous les yeux. Rend vrai une fois
   * qu'il n'y a plus à le redire ; faux, la table redemandera.
   */
  onExpulsionNear?: (room: Room, playerId: string, leftMs: number) => Promise<boolean>;
}

export interface RoomOptions {
  botDelayMs?: number;
  turnTimeoutMs?: number;
  disconnectGraceMs?: number;
  /** Au salon, temps laissé avant de libérer un siège. Voir `LOBBY_GRACE_FACTOR`. */
  lobbyGraceMs?: number;
  scoringAutoAdvanceMs?: number;
  /** Étalement des tables relues au démarrage, voir `RESTORE_SPREAD_MS`. */
  restoreSpreadMs?: number;
}

/**
 * Fenêtre dans laquelle les tables relues au démarrage reprennent leur jeu.
 *
 * Toutes repartiraient sinon dans la même milliseconde, au moment précis où
 * tous les joueurs se reconnectent. Trois secondes de décalage au plus : le
 * temps d'une reconnexion, personne ne le remarque.
 */
const RESTORE_SPREAD_MS = 3_000;

/**
 * Au salon, un siège attend dix fois plus longtemps qu'en jeu.
 *
 * Personne n'y attend le tour de l'absent, et l'absence y est le parcours
 * normal : on quitte l'application pour coller le code dans une messagerie, on
 * choisit à qui l'envoyer, on revient. Une minute n'y suffisait pas.
 */
const LOBBY_GRACE_FACTOR = 10;

/** Sans rien de nouveau depuis si longtemps, une table qui attend le serveur est figée. */
const STALLED_AFTER_MS = 3 * 60_000;

/**
 * Celui qui a la table ouverte quand son délai s'achève a encore ce temps-là.
 *
 * Il vient peut-être d'arriver, prévenu à la dernière heure : l'exclure pendant
 * qu'il réfléchit serait absurde. Mais une seule fois par attente — un onglet
 * oublié sur un ordinateur ne doit pas immobiliser la table des autres.
 */
const LAST_CALL_MS = 10 * 60_000;

/** On prévient celui qu'on attend quand il ne lui reste plus que ce temps-là. */
const WARN_BEFORE_MS = 4 * 60 * 60_000;
/** … mais pas s'il reste trop peu pour revenir : ce serait annoncer un fait accompli. */
const WARN_AT_LEAST_MS = 15 * 60_000;

/** Plafond de l'attente entre deux essais d'un coup automatique qui ne passe pas. */
const AUTOPLAY_RETRY_MAX_MS = 60_000;

/**
 * L'état de la partie, plus ce que la table doit retrouver après un redémarrage
 * et qui ne regarde pas les joueurs : `viewFor` nomme ce qu'elle envoie, et ne
 * nomme rien de ceci.
 */
type RoomState = GameState & {
  /** La dernière attente signalée. Voir `notifyAwaited`. */
  notifiedFor?: string;
  /** Ce que la table attend, et depuis quand. Voir `trackWait`. */
  awaiting?: Awaiting;
};

/** Une attente sans minuteur : la clé dit laquelle, pour que son début ne bouge pas. */
interface Awaiting {
  key: string;
  since: number;
  /** Le dernier délai déjà accordé à un joueur présent. Voir `LAST_CALL_MS`. */
  lastCall?: number;
  /** On l'a prévenu qu'il allait être exclu. Voir `warnOverdue`. */
  warned?: boolean;
}

/** Un coup que la table doit jouer d'elle-même : lequel, quand, et comment. */
interface Autoplay {
  key: string;
  delayMs: number;
  play: () => void;
}

/** Ce que la table annonce d'un coup, ou rien si l'action n'en est pas un. */
function moveEvent(before: GameState, action: GameAction, after: GameState): TransientEvent | null {
  switch (action.type) {
    case 'DEAL':
      return { type: 'dealt', dealerId: action.playerId, handSize: action.handSize };
    case 'DISCARD': {
      const combo = after.round?.pendingDiscard?.combo;
      return combo ? { type: 'discarded', playerId: action.playerId, combo } : null;
    }
    case 'DRAW': {
      const { from, playerId } = action;
      if (from.source === 'stock') return { type: 'drew-stock', playerId };
      // La carte se lit dans l'état d'avant : ramassée, elle a quitté la défausse.
      const card = before.round?.lastDiscard?.combo.cards.find((c) => cardId(c) === from.cardId);
      return card ? { type: 'drew-discard', playerId, card } : { type: 'drew-stock', playerId };
    }
    case 'CALL_ZAP':
      return { type: 'zap-called', playerId: action.playerId, success: after.round?.zapCall?.success ?? false };
    default:
      return null;
  }
}

/**
 * Une table.
 *
 * La `Room` ne connaît pas les règles : elle possède l'état, l'expose à chacun
 * selon ce qu'il a le droit de voir, et fait avancer ce que personne ne joue —
 * les robots, et le tour de celui qui a laissé filer son temps.
 *
 * Tout ce qui touche au jeu passe par `apply`, qui est le seul point où l'état
 * change. C'est ce qui garantit qu'une diffusion, une sauvegarde et un
 * réarmement de minuteur suivent forcément chaque coup.
 */
export class Room {
  /** Tables trouvées figées et relancées depuis le démarrage : zéro est la seule bonne valeur. */
  static stalledTables = 0;

  state: RoomState;

  private sockets = new Map<string, Set<Tab>>();
  /** Coupures récentes : le joueur est encore considéré comme là. */
  private graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Au salon, sièges gardés au-delà de la grâce ordinaire. */
  private seatTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private autoplayTimer: ReturnType<typeof setTimeout> | null = null;
  /** Le coup pour lequel ce minuteur est armé. */
  private autoplayKey: string | null = null;
  /** Essais infructueux d'affilée du même coup : ils espacent les suivants. */
  private autoplayFailures = 0;
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  private turnDeadline: number | null = null;
  /** Clé du tour courant : sert à ne pas réarmer le minuteur pour rien. */
  private lastTurnKey: string | null = null;
  private disposed = false;
  /** Décalage du premier coup automatique, le temps du constructeur d'une table relue. */
  private restoreDelayMs = 0;
  /** Table relue au démarrage : personne n'en est exclu avant cette heure. */
  private noExpulsionBefore = 0;

  /**
   * Statistiques de session, accumulées manche après manche.
   *
   * Le journal d'une manche est remis à zéro à la suivante : ce qui doit
   * survivre à la partie — qui a annoncé, qui a réussi, la meilleure manche de
   * chacun — s'accumule donc ici, au fil des passages en décompte. Jamais
   * persisté : après un redémarrage serveur, une partie reprise repart avec des
   * compteurs vides, ce qui ampute au pire une ligne de statistiques annexes.
   */
  readonly zapStats: Record<string, { called: number; won: number }> = {};
  readonly bestRounds: Record<string, number> = {};

  updatedAt: number;

  /**
   * Le code de la table ouverte en revanche depuis celle-ci.
   *
   * Sert de verrou : la revanche est ouverte à tous les joueurs, et sans lui
   * cinq clics simultanés ouvriraient cinq tables — la tablée se disperserait
   * exactement au moment où elle cherche à rester ensemble.
   */
  rematchCode: string | null = null;

  constructor(
    private io: Broadcaster,
    code: string,
    host: Pick<Player, 'id' | 'pseudo' | 'avatar'> & { photo?: string | null },
    private callbacks: RoomCallbacks = {},
    private options: RoomOptions = {},
    restored?: GameState,
  ) {
    /*
     * La graine décide de toute la partie — elle doit être imprévisible.
     *
     * `Math.random()` porte au mieux 52 bits d'état, et sa sortie sur un moteur
     * V8 se remonte à partir de quelques tirages observés. Or la graine, avec
     * le code de table et l'horodatage — deux valeurs qu'un joueur connaît —
     * détermine **toutes les mains de toute la partie**. Seize octets tirés du
     * générateur cryptographique du système coûtent une microseconde et ferment
     * la question définitivement.
     */
    this.state = restored ?? createGame(code, `${code}:${randomBytes(16).toString('hex')}`, Date.now(), host);
    this.updatedAt = Date.now();
    if (restored) {
      // Une partie ressuscitée déjà finie a déjà été comptée avant le
      // redémarrage : la notifier à nouveau doublerait les statistiques.
      this.gameOverNotified = restored.phase === 'game-over';
      // Personne n'est connecté à un serveur qui démarre, quoi qu'en dise l'état
      // enregistré. Le remettre d'équerre avant la première décision, pas
      // après : une table où tout le monde est en pause se croyait regardée et
      // repartait toute seule.
      for (const player of restored.players) {
        if (isBotId(player.id)) continue;
        player.connected = false;
        // Un déploiement coupe tout le monde d'un coup : chacun a le temps
        // ordinaire pour revenir. En asynchrone il n'y a rien à attendre.
        if (restored.phase === 'lobby' || restored.pace !== 'async') this.startGrace(player.id);
      }
      this.noExpulsionBefore = this.updatedAt + config.asyncRestartGraceMs;
      this.restoreDelayMs = Math.floor(Math.random() * (this.options.restoreSpreadMs ?? RESTORE_SPREAD_MS));
      this.afterChange();
      this.restoreDelayMs = 0;
    }
  }

  get code(): string {
    return this.state.code;
  }

  /* ---------------------------------------------------------------- */
  /* Le point de passage unique                                        */
  /* ---------------------------------------------------------------- */

  apply(action: GameAction): EngineResult {
    const eliminatedBefore = new Set(this.state.players.filter((p) => p.eliminated).map((p) => p.id));
    const before = this.state;
    const result = applyAction(this.state, action);
    if (!result.ok) return result;
    this.state = result.state;
    this.updatedAt = Date.now();
    this.autoplayFailures = 0;
    if (before.phase !== 'round-scoring' && this.state.phase === 'round-scoring') {
      this.accumulateRoundStats();
    }
    this.afterChange();
    // Ici et pas dans les gestionnaires : une élimination peut sortir d'une
    // annonce comme d'une manche bloquée qui se clôt sur une simple pioche.
    // Le point de passage unique est le seul endroit qui les voit toutes.
    this.emitNewEliminations(eliminatedBefore);
    // De même pour le coup lui-même : écrit une fois pour les humains et une
    // fois pour les robots, il manquait au minuteur et au coup de secours, et la
    // table voyait une carte changer de place sans savoir de qui elle venait.
    // Toujours après la vue : le client raconte ce qu'il vient de montrer.
    const move = moveEvent(before, action, this.state);
    if (move) this.emitEvent(move);
    return result;
  }

  /** Au passage en décompte — le seul moment où la manche est à la fois finie et lisible. */
  private accumulateRoundStats(): void {
    const round = this.state.round;
    if (!round) return;
    if (round.zapCall) {
      const stat = (this.zapStats[round.zapCall.playerId] ??= { called: 0, won: 0 });
      stat.called += 1;
      if (round.zapCall.success) stat.won += 1;
    }
    // La « meilleure manche » d'un jeu où l'on fuit les points est celle où
    // l'on en prend le moins... mais 0 est banal. On retient la plus grosse
    // annonce réussie n'aurait de sens que pour l'annonceur ; on garde donc le
    // plus haut score infligé aux autres par une annonce réussie.
    if (round.zapCall?.success && round.roundScores) {
      const inflicted = Object.entries(round.roundScores)
        .filter(([id]) => id !== round.zapCall!.playerId)
        .reduce((sum, [, score]) => sum + score, 0);
      const caller = round.zapCall.playerId;
      this.bestRounds[caller] = Math.max(this.bestRounds[caller] ?? 0, inflicted);
    }
  }

  /**
   * Prévenir celui qu'on attend, s'il n'est pas là pour s'en apercevoir.
   *
   * Trois conditions, et chacune évite un agacement précis :
   *
   *  - **en asynchrone seulement.** Une partie en direct a déjà tout le monde
   *    devant l'écran ; y ajouter une notification par tour, c'est faire vibrer
   *    le téléphone trente fois en dix minutes ;
   *  - **jamais un robot, jamais un joueur en pause.** Ils ne liront rien, et
   *    celui qui a mis sa place en pause a précisément demandé qu'on le laisse ;
   *  - **jamais quelqu'un dont un onglet est connecté à la table.** Il voit son
   *    tour arriver ; le prévenir serait du bruit.
   *
   * Une attente, un appel : `afterChange` passe ici à chaque coup, y compris
   * pendant le tour de la même personne. La clé porte le numéro du tour — sans
   * lui, le tour suivant du même joueur passait pour déjà signalé dès que son
   * adversaire était resté en ligne. Et elle vit avec l'état enregistré : un
   * redémarrage ne redit pas à tout le monde ce qui a déjà été dit.
   */
  private notifyAwaited(): void {
    if (this.state.pace !== 'async') return;
    const { key, players } = this.awaitedOffline();
    if (players.length === 0 || key === this.state.notifiedFor) return;
    this.state.notifiedFor = key;
    for (const player of players) this.callbacks.onTurnAwaited?.(this, player.id);
  }

  /** Ceux dont la table a besoin et qui n'ont pas l'écran sous les yeux. */
  private awaitedOffline(): { key: string; players: Player[] } {
    const { roundIndex, phase, round } = this.state;
    if (phase === 'round-scoring') {
      // Au décompte, n'importe qui peut relancer : tant qu'un joueur est devant
      // les scores, on le laisse faire. Le dernier parti, c'est à tous.
      const awake = this.state.players.filter((p) => this.isAwake(p));
      const someoneThere = awake.some((p) => this.sockets.has(p.id));
      return { key: `${roundIndex}:scoring`, players: someoneThere ? [] : awake };
    }
    const pending = this.pendingPlayer();
    const reachable = pending && this.isAwake(pending) && !this.sockets.has(pending.id);
    return {
      key: `${roundIndex}:${round?.turnsPlayed}:${pending?.id}:${phase}:${round?.turnStep}`,
      players: reachable ? [pending] : [],
    };
  }

  /** Diffusion, minuteur, robots, sauvegarde : dans cet ordre, après chaque coup. */
  private afterChange(): void {
    if (this.disposed) return;
    this.trackWait();
    this.rearm();
    this.notifyAwaited();
    this.callbacks.onChanged?.(this);
    // Sur le front montant uniquement : après la fin, une simple reconnexion
    // passe encore par apply (SET_CONNECTED) et aurait recompté la partie.
    if (this.state.phase === 'game-over' && !this.gameOverNotified) {
      this.gameOverNotified = true;
      this.callbacks.onGameOver?.(this);
    }
  }

  /**
   * Remet les minuteurs d'accord avec la table, et la montre à tous.
   *
   * Séparé de la sauvegarde parce qu'une grâce qui expire change qui joue sans
   * rien changer à la partie : la date de dernière activité ne doit pas bouger.
   */
  private rearm(): void {
    this.armTurnTimer();
    this.broadcastViews();
    this.scheduleAutoplay();
  }

  private gameOverNotified = false;

  /* ---------------------------------------------------------------- */
  /* Diffusion                                                         */
  /* ---------------------------------------------------------------- */

  broadcastViews(): void {
    // Personne à qui diffuser : on ne sérialise rien. Une table asynchrone est
    // vide par nature, et `viewFor` n'est pas gratuit.
    if (this.sockets.size === 0) return;
    for (const [userId, sockets] of this.sockets) {
      const view = this.viewOf(userId);
      for (const socket of sockets) socket.emit('game:view', view);
    }
  }

  /** Un robot n'a pas de compte à rebours, même quand il tient le siège d'un humain. */
  private viewOf(userId: string): GameView {
    const pending = this.pendingPlayer();
    const turnDeadline = pending && this.playsItself(pending) ? null : this.turnDeadline;
    return viewFor(this.state, userId, turnDeadline, pending && this.waitDeadline());
  }

  emitEvent(event: TransientEvent): void {
    this.io.to(this.code).emit('game:event', event);
  }

  /* ---------------------------------------------------------------- */
  /* Qui doit jouer                                                    */
  /* ---------------------------------------------------------------- */

  /**
   * Le joueur attendu, et à quel titre.
   *
   * En phase de donne c'est le donneur, sinon c'est celui dont c'est le tour.
   * `null` quand la table n'attend personne — salon, décompte, fin de partie.
   */
  private pendingPlayer(): Player | null {
    const round = this.state.round;
    if (!round) return null;
    if (this.state.phase === 'dealing') {
      return this.state.players.find((p) => p.seat === round.dealerSeat) ?? null;
    }
    if (this.state.phase !== 'playing') return null;
    return this.state.players.find((p) => p.seat === round.currentSeat) ?? null;
  }

  /** Identifie le tour en cours : change dès que la main passe ou que l'étape avance. */
  private turnKey(): string | null {
    const pending = this.pendingPlayer();
    if (!pending) return null;
    const round = this.state.round!;
    return `${this.state.phase}:${round.roundIndex}:${pending.id}:${round.turnStep}:${round.turnsPlayed}`;
  }

  /** Où en est la table, pour le journal : l'étape, et si l'on attend un robot. Pas qui. */
  private whereabouts() {
    const { code, phase, roundIndex, round } = this.state;
    const pending = this.pendingPlayer();
    return { table: code, phase, round: roundIndex, step: round?.turnStep, turn: round?.turnsPlayed, bot: pending && isBotId(pending.id) };
  }

  private complain(event: string, error: unknown): void {
    log('error', event, { ...this.whereabouts(), ...describeError(error) });
  }

  /* ---------------------------------------------------------------- */
  /* Minuteur de tour                                                  */
  /* ---------------------------------------------------------------- */

  /**
   * Arme le compte à rebours du joueur attendu.
   *
   * La clé ne change pas quand le joueur se met en pause ou revient : sinon il
   * suffirait d'alterner les deux pour ne jamais jouer. Elle change quand plus
   * personne ne l'attend, et le délai repart alors entier au retour de l'autre.
   */
  private armTurnTimer(): void {
    const key = this.isTurnTimed() ? this.turnKey() : null;
    if (key === this.lastTurnKey) return;
    this.lastTurnKey = key;

    if (this.turnTimer) clearTimeout(this.turnTimer);
    this.turnTimer = null;
    this.turnDeadline = null;

    const pending = this.pendingPlayer();
    if (!key || !pending) return;

    const delay = this.options.turnTimeoutMs ?? config.turnTimeoutMs;
    this.turnDeadline = Date.now() + delay;
    this.turnTimer = setTimeout(() => this.onTurnTimeout(pending.id), delay);
  }

  /**
   * Le tour en cours a-t-il une limite de temps ?
   *
   * Uniquement en temps réel, et jamais pour un robot : en asynchrone personne
   * n'est joué à sa place, c'est tout l'intérêt du mode, et un robot a son
   * propre délai.
   *
   * Et seulement si un **autre** humain attend. Le minuteur protège la table,
   * pas l'horloge : seul face à des robots, on peut répondre à la porte et
   * retrouver son tour. Un joueur en pause ou absent n'attend pas — un robot
   * tient son siège — et il fait repartir le minuteur en revenant.
   */
  private isTurnTimed(): boolean {
    const pending = this.pendingPlayer();
    if (!pending || this.state.pace === 'async' || isBotId(pending.id)) return false;
    return this.state.players.some((p) => p.id !== pending.id && this.isAwake(p) && this.isAround(p));
  }

  /**
   * Le temps est écoulé : on joue à sa place, le plus neutre possible.
   *
   * Jamais le meilleur coup — un joueur absent ne doit ni être avantagé, ni
   * voir sa partie sabotée. Surtout, on n'annonce jamais à sa place : une
   * annonce est un pari, elle appartient au joueur.
   */
  private onTurnTimeout(playerId: string): void {
    if (this.disposed) return;
    const pending = this.pendingPlayer();
    if (!pending || pending.id !== playerId) return;

    const before = this.state;
    // Comme l'autoplay : on est dans un rappel de minuteur, une exception qui
    // remonte d'ici n'a personne pour l'attraper et arrête tout le serveur.
    try {
      const action = this.neutralAction(playerId);
      if (action) this.apply(action);
    } catch (error) {
      this.complain('turn.timeout_failed', error);
    }
    // Rien n'a bougé : le minuteur a servi pour rien, et personne d'autre ne
    // peut jouer ce tour. On le réarme plutôt que de laisser la table en plan.
    if (this.state === before) {
      this.lastTurnKey = null;
      this.armTurnTimer();
      this.broadcastViews();
    }
  }

  private neutralAction(playerId: string): GameAction | null {
    if (this.state.phase === 'dealing') {
      const choices = dealChoicesFor(this.state);
      const handSize = choices.includes(defaultDealChoice()) ? defaultDealChoice() : choices[0];
      return { type: 'DEAL', playerId, handSize };
    }
    if (this.state.phase !== 'playing') return null;
    return this.state.round!.turnStep === 'discard'
      ? { type: 'DISCARD', playerId, cardIds: defaultDiscard(this.state, playerId) }
      : { type: 'DRAW', playerId, from: defaultDraw(this.state) };
  }

  /* ---------------------------------------------------------------- */
  /* « Chacun son heure »                                              */
  /* ---------------------------------------------------------------- */

  /**
   * Note depuis quand la table attend quelqu'un.
   *
   * La date est enregistrée avec la partie : un déploiement ne la remet pas à
   * zéro. Une partie d'avant n'en a pas, son attente commence quand on la
   * relit. Chaque coup change la clé, donc la date ; une connexion, non. Une
   * pause l'efface — un robot tient le siège, on n'attend plus personne — et le
   * retour rend un délai entier.
   */
  private trackWait(): void {
    const key = this.waitKey();
    if (key === (this.state.awaiting?.key ?? null)) return;
    if (key) this.state.awaiting = { key, since: Date.now() };
    else delete this.state.awaiting;
  }

  /** L'attente en cours, ou `null` si la table n'attend pas un humain à son heure. */
  private waitKey(): string | null {
    if (this.state.pace !== 'async') return null;
    if (this.state.phase === 'round-scoring') {
      // On n'y attend personne en particulier : chacun peut relancer.
      return this.state.players.some((p) => this.isAwake(p)) ? `scoring:${this.state.roundIndex}` : null;
    }
    const pending = this.pendingPlayer();
    return pending && this.isAwake(pending) ? this.turnKey() : null;
  }

  private waitDeadline(): number | null {
    const { awaiting } = this.state;
    if (!awaiting) return null;
    return Math.max(awaiting.since + config.asyncTurnLimitMs, awaiting.lastCall ?? 0, this.noExpulsionBefore);
  }

  /**
   * L'échéance d'une attente, appliquée à chaque balayage.
   *
   * Pas un minuteur par table : il y en aurait des milliers, à réarmer après
   * chaque coup et à chaque démarrage, pour une règle que la minute près
   * n'intéresse pas. Le balayage compare deux dates.
   *
   * Un joueur est exclu. Au décompte personne n'est attendu plus qu'un autre,
   * donc personne n'est en faute : la table relance la manche, et c'est le
   * donneur qui a vingt-quatre heures. Sans cela, il suffisait que tous ceux
   * qui jouent encore s'en aillent pour qu'un joueur en pause attende une
   * semaine une manche que son robot était prêt à jouer.
   */
  checkOverdue(now = Date.now()): void {
    const deadline = this.waitDeadline();
    if (this.disposed || deadline === null || now < deadline) return;
    try {
      const pending = this.pendingPlayer();
      const awaiting = this.state.awaiting!;
      if (!pending) {
        const anyone = this.state.players.find((p) => !p.eliminated);
        if (anyone) this.apply({ type: 'NEXT_ROUND', playerId: anyone.id });
      } else if (this.sockets.has(pending.id) && !awaiting.lastCall) {
        awaiting.lastCall = now + LAST_CALL_MS;
        this.broadcastViews();
        this.callbacks.onChanged?.(this);
      } else {
        this.expel(pending);
      }
    } catch (error) {
      // Le balayage continue : une table malade ne prive pas les autres.
      this.complain('turn.expiry_failed', error);
    }
  }

  /**
   * Prévient celui qu'on attend, avant qu'il ne soit trop tard.
   *
   * Une fois par attente, et c'est noté avec la partie — mais seulement quand le
   * message est parti : tant qu'il ne l'est pas, le balayage suivant réessaie.
   * Un autre appel qui vient de sonner, une panne du service ou un redémarrage
   * ne font donc que le retarder.
   *
   * Rend vrai si un envoi a été demandé, pour que le balayage les compte.
   */
  warnOverdue(now = Date.now()): boolean {
    const { awaiting } = this.state;
    const deadline = this.waitDeadline();
    const pending = this.pendingPlayer();
    if (this.disposed || !awaiting || awaiting.warned || deadline === null || !pending) return false;
    const leftMs = deadline - now;
    if (leftMs > WARN_BEFORE_MS || leftMs < WARN_AT_LEAST_MS || this.sockets.has(pending.id)) return false;

    void this.callbacks.onExpulsionNear?.(this, pending.id, leftMs).then((settled) => {
      // Il a pu jouer pendant l'envoi : ce n'est alors plus cette attente-là.
      if (!settled || this.disposed || this.state.awaiting?.key !== awaiting.key) return;
      this.state.awaiting.warned = true;
      this.callbacks.onChanged?.(this);
    });
    return true;
  }

  /**
   * Exclu pour ne pas avoir joué : le même départ que l'abandon, sauf le motif.
   *
   * Le motif est posé avant le coup, pour que la vue qu'il diffuse le porte
   * déjà. Et ses écrans sont prévenus avant tout : la suite ne les regarde plus,
   * et une partie à deux qui s'achève les aurait menés à l'écran de fin.
   */
  private expel(player: Player): void {
    const { id: playerId, pseudo } = player;
    const before = this.state;
    this.dismiss(playerId, 'EXPELLED', 'Vous avez été exclu de la partie : plus de 24 heures sans jouer.');
    player.expelled = true;
    try {
      if (!this.apply({ type: 'FORFEIT', playerId }).ok) return;
    } finally {
      if (this.state === before) delete player.expelled;
    }
    this.emitEvent({ type: 'player-expelled', playerId, pseudo });
    if (this.connectedCount() === 0) this.callbacks.onEmpty?.(this);
  }

  /* ---------------------------------------------------------------- */
  /* Robots                                                            */
  /* ---------------------------------------------------------------- */

  /**
   * Qui laisse la machine jouer : les robots, les joueurs en pause, les absents.
   *
   * Le remplaçant d'un joueur en pause est le même robot que les adversaires
   * artificiels — il compte les cartes des autres, il ne les voit pas. Ce n'est
   * donc pas un avantage : c'est exactement ce que la table sait déjà.
   */
  private playsItself(player: Player): boolean {
    return isBotId(player.id) || player.away || this.isAbsent(player);
  }

  /**
   * En direct, coupé et pas revenu dans les temps : un robot tient le siège.
   *
   * L'absence se **déduit** de la connexion, elle ne s'enregistre pas à côté de
   * la pause. L'une est subie, l'autre choisie : se reconnecter met fin à la
   * première d'elle-même et ne peut pas annuler la seconde par accident.
   *
   * En asynchrone il n'y a pas d'absent — n'avoir l'application ouverte que de
   * temps en temps est le principe du mode, et personne n'y est remplacé.
   */
  private isAbsent(player: Player): boolean {
    return this.state.pace !== 'async' && !isBotId(player.id) && !this.isAround(player);
  }

  /**
   * Qui doit relancer la manche suivante, quand personne ne le fait.
   *
   * Le décompte de manche n'attend **personne** au sens du tour : ni donneur ni
   * joueur actif. `pendingPlayer` y rend donc `null`, et ni le robot ni le
   * minuteur ne s'armaient. Or en temps réel, seul l'hôte peut relancer : dès
   * qu'il se met en pause, la table restait figée sur l'écran des scores, sans
   * aucune issue, jusqu'à ce qu'elle expire. Se mettre en pause revenait à
   * arrêter la partie de tout le monde — l'exact contraire de ce que la pause
   * promet, puisqu'un robot est censé jouer à votre place.
   *
   * Rend le joueur au nom duquel le serveur doit relancer, ou `null` quand un
   * humain est en mesure de le faire lui-même — c'est alors à lui de donner le
   * rythme, et la table lit ses scores tant qu'elle veut.
   */
  private scoringAdvancer(): Player | null {
    if (this.state.phase !== 'round-scoring') return null;

    if (this.state.pace === 'async') {
      // Chacun peut relancer : la table n'est bloquée que si plus personne
      // n'est en mesure de le faire.
      if (this.state.players.some((p) => this.isAwake(p))) return null;
      return this.state.players.find((p) => !p.eliminated) ?? null;
    }

    // En direct, la barre est à l'hôte, et à lui seul.
    const host = this.state.players.find((p) => p.id === this.state.hostId);
    if (!host) return null;
    if (this.playsItself(host) || host.eliminated) return host;
    // Un hôte coupé est aussi absent qu'un hôte en pause, tant qu'il reste
    // quelqu'un devant les scores. S'il est seul, rien ne presse : la table
    // l'attend, et il retrouve son décompte au lieu d'une manche entamée.
    return !host.connected && this.isWatched() ? host : null;
  }

  /** Un humain a la table sous les yeux. Celui qui a abandonné est parti pour de bon. */
  private isWatched(): boolean {
    return this.state.players.some((p) => !isBotId(p.id) && !p.forfeited && p.connected);
  }

  /** Un humain encore en jeu et qui tient sa place : la partie peut l'attendre. */
  private isAwake(player: Player): boolean {
    return !isBotId(player.id) && !player.eliminated && !player.away;
  }

  /**
   * Plus personne pour qui jouer.
   *
   * Au redémarrage du serveur, chaque table asynchrone dont le joueur attendu
   * est en pause reprenait sa partie toute seule, à un coup par 800 ms, vers
   * zéro socket — et comme chaque coup rafraîchit `updatedAt`, le balayage ne
   * la fermait jamais. Trente tables restaurées, c'était plusieurs minutes de
   * processeur et de disque après chaque bascule de conteneur.
   *
   * L'absence de spectateur ne suffit pourtant pas à s'arrêter : une table
   * asynchrone est vide par nature. Tant qu'un humain tient sa place, les robots
   * finissent leurs tours — quelques coups, pas davantage, puisque la chaîne
   * s'arrête sur lui et le fait prévenir. S'arrêter avant, c'était laisser la
   * partie en suspens sur un robot que personne n'attendait plus.
   *
   * En temps réel on continue le temps de la grâce : la table est vide parce que
   * quelqu'un a perdu sa connexion trente secondes, et elle doit tourner pour
   * lui. Au-delà, tout le monde est parti. Continuer reviendrait à finir la
   * partie entre robots et à inscrire une défaite à des joueurs absents ; elle
   * attend plutôt le premier qui revient, ou le balayage.
   */
  private isDormant(): boolean {
    if (this.state.pace !== 'async') return !this.state.players.some((p) => this.isAround(p));
    return !this.isWatched() && !this.state.players.some((p) => this.isAwake(p));
  }

  /**
   * Ce que la table doit jouer d'elle-même maintenant, ou `null`.
   *
   * Une seule fonction répond, pour le décompte comme pour le tour de jeu, et
   * elle donne à sa réponse une clé : c'est elle qui dit si le minuteur déjà
   * armé est encore le bon.
   */
  private nextAutoplay(): Autoplay | null {
    if (this.isDormant()) return null;

    /*
     * Le décompte s'enchaîne tout seul quand celui qui devrait le faire n'est
     * pas là. Traité avant le tour de jeu parce que c'est une autre phase, avec
     * un autre rythme : on laisse le temps de lire les scores.
     */
    const advancer = this.scoringAdvancer();
    if (advancer) {
      return {
        key: `scoring:${this.state.roundIndex}:${advancer.id}`,
        delayMs: this.options.scoringAutoAdvanceMs ?? config.scoringAutoAdvanceMs,
        play: () => this.apply({ type: 'NEXT_ROUND', playerId: advancer.id }),
      };
    }

    const pending = this.pendingPlayer();
    if (!pending || !this.playsItself(pending)) return null;
    return {
      key: this.turnKey()!,
      delayMs: this.options.botDelayMs ?? config.botDelayMs,
      play: () => this.playBotTurn(),
    };
  }

  /**
   * Arme le minuteur du prochain coup automatique.
   *
   * Il appartient au tour qui l'a armé, comme le minuteur des joueurs. Tant que
   * la clé ne change pas on n'y touche pas — un voisin qui se déconnecte ne
   * repousse pas le robot — et dès qu'elle change, l'ancien est annulé. Sans
   * cette clé, un minuteur armé pour un tour révolu occupait la place : l'hôte
   * qui sortait de pause et lançait la manche dans les six secondes laissait le
   * robot donneur sans minuteur, et la table figée.
   */
  private scheduleAutoplay(): void {
    const next = this.disposed ? null : this.nextAutoplay();
    const key = next?.key ?? null;
    if (key === this.autoplayKey) return;

    if (this.autoplayTimer) clearTimeout(this.autoplayTimer);
    this.autoplayTimer = null;
    this.autoplayKey = key;
    if (!next) return;

    // Un coup qui ne passe pas se retente de moins en moins souvent : assez pour
    // que la table reparte dès que la cause est levée, pas assez pour qu'elle
    // occupe le serveur et le journal en attendant.
    const delay = Math.min(next.delayMs * 2 ** this.autoplayFailures, AUTOPLAY_RETRY_MAX_MS);
    this.autoplayTimer = setTimeout(() => this.runAutoplay(next.key), delay + this.restoreDelayMs);
  }

  /**
   * L'échéance est là : on joue, et on réarme quoi qu'il arrive.
   *
   * On est dans le rappel d'un `setTimeout` : une exception qui remonte d'ici
   * n'a personne pour l'attraper. On la journalise et on joue le coup par
   * défaut — à condition que rien n'ait bougé, sinon on jouerait deux fois.
   */
  private runAutoplay(key: string): void {
    this.autoplayTimer = null;
    this.autoplayKey = null;
    if (this.disposed) return;

    // On redemande au dernier moment plutôt que de croire la photo prise à
    // l'armement : arracher l'écran des scores à l'hôte qui revient dessus
    // serait exactement ce qu'on cherche à éviter.
    const due = this.nextAutoplay();
    if (due?.key === key) {
      const before = this.state;
      try {
        due.play();
      } catch (error) {
        this.complain('autoplay.failed', error);
      }
      if (this.state === before) this.forceDefaultMove();
      if (this.state === before) {
        this.autoplayFailures += 1;
        log('error', 'autoplay.stuck', { ...this.whereabouts(), attempts: this.autoplayFailures });
      }
    }
    this.scheduleAutoplay();
  }

  /**
   * Le chien de garde, appelé à chaque balayage.
   *
   * Trois gels ont vécu en production sans une ligne au journal. Celui-ci
   * regarde une table en direct que quelqu'un a sous les yeux, et qui n'a pas
   * bougé depuis trois minutes alors que c'est au serveur de jouer : il
   * l'écrit, il compte, et il joue le coup par défaut.
   *
   * Il relit l'état lui-même plutôt que de demander à `nextAutoplay` : dans
   * deux de ces gels sur trois, le programmateur croyait n'avoir rien à faire.
   */
  checkStalled(now = Date.now()): void {
    if (this.disposed || this.state.pace === 'async' || !this.isWatched()) return;
    // Un tour minuté a le droit de durer jusqu'à son échéance, et pas au-delà.
    const deadline = this.isTurnTimed() ? this.turnDeadline : null;
    if (now - Math.max(this.updatedAt, deadline ?? 0) <= STALLED_AFTER_MS) return;
    if (!this.awaitsServer()) return;

    Room.stalledTables += 1;
    const seconds = Math.round((now - this.updatedAt) / 1000);
    log('error', 'table.stalled', { ...this.whereabouts(), seconds, sinceStart: Room.stalledTables });
    const before = this.state;
    this.autoplayFailures = 0;
    this.autoplayKey = null;
    this.lastTurnKey = null;
    try {
      if (this.state.phase === 'round-scoring') this.apply({ type: 'NEXT_ROUND', playerId: this.state.hostId });
      else this.forceDefaultMove();
      if (this.state === before) this.rearm();
    } catch (error) {
      // Le balayage continue : une table malade ne prive pas les autres.
      this.complain('table.restart_failed', error);
    }
  }

  /** Est-ce au serveur de faire avancer la table, et non à un humain qui est là ? */
  private awaitsServer(): boolean {
    const { phase, players, hostId } = this.state;
    if (phase === 'lobby' || phase === 'game-over') return false;
    if (this.isTurnTimed()) return true; // son temps est écoulé depuis longtemps
    const expected = phase === 'round-scoring' ? players.find((p) => p.id === hostId) : this.pendingPlayer();
    return !expected || !this.isAwake(expected) || !expected.connected;
  }

  /**
   * Le coup le plus bête qui soit légal, quand le robot a échoué.
   *
   * Sans lui, une table dont le robot lève une exception reste figée pour
   * toujours : le minuteur de tour n'est pas réarmé, personne d'autre ne peut
   * jouer, et les humains n'ont plus que « quitter » comme issue.
   */
  private forceDefaultMove(): void {
    const pending = this.pendingPlayer();
    if (!pending) return;
    try {
      if (this.state.phase === 'dealing') {
        this.apply({ type: 'DEAL', playerId: pending.id, handSize: defaultDealChoice() });
        return;
      }
      const round = this.state.round;
      if (!round) return;
      if (round.turnStep === 'discard') {
        // Une main vide au moment de défausser n'existe pas dans les règles —
        // mais si l'état y arrive quand même, mieux vaut ne rien poser que
        // planter une seconde fois sur le chemin de secours.
        if ((round.hands[pending.id] ?? []).length === 0) return;
        this.apply({ type: 'DISCARD', playerId: pending.id, cardIds: defaultDiscard(this.state, pending.id) });
      } else {
        this.apply({ type: 'DRAW', playerId: pending.id, from: defaultDraw(this.state) });
      }
    } catch (error) {
      this.complain('autoplay.default_failed', error);
    }
  }

  private playBotTurn(): void {
    const pending = this.pendingPlayer();
    if (!pending || !this.playsItself(pending)) return;

    const move = botMove(this.state, pending.id, { announce: isBotId(pending.id) });
    if (!move) return;

    const playerId = pending.id;
    switch (move.kind) {
      case 'deal':
        this.apply({ type: 'DEAL', playerId, handSize: move.handSize });
        break;
      case 'zap':
        this.apply({ type: 'CALL_ZAP', playerId });
        break;
      case 'discard':
        this.apply({ type: 'DISCARD', playerId, cardIds: move.cardIds });
        break;
      case 'draw':
        this.apply({ type: 'DRAW', playerId, from: move.from });
        break;
    }
  }

  /**
   * Signale les joueurs sortis par le coup qui vient d'être joué — et eux
   * seulement. Rediffuser tous les éliminés de la partie ferait rejouer le son
   * et l'animation de sortie aux mêmes joueurs à chaque manche. Un exclu a sa
   * propre annonce, qui dit pourquoi : « éliminé » voudrait dire cent points.
   */
  private emitNewEliminations(before: ReadonlySet<string>): void {
    for (const player of this.state.players) {
      if (player.eliminated && !player.expelled && !before.has(player.id)) {
        this.emitEvent({ type: 'player-eliminated', playerId: player.id });
      }
    }
  }

  addBot(): { ok: true; player: ReturnType<typeof botProfile> } | { ok: false; error: EngineErrorCode } {
    const taken = new Set(this.state.players.map((p) => p.id));
    let index = 0;
    while (taken.has(botProfile(index).id)) index++;
    const profile = botProfile(index);
    const result = this.apply({ type: 'ADD_PLAYER', player: profile });
    return result.ok ? { ok: true, player: profile } : { ok: false, error: result.error };
  }

  /* ---------------------------------------------------------------- */
  /* Connexions                                                        */
  /* ---------------------------------------------------------------- */

  /** Assis à cette table. Un exclu reste au tableau des scores, mais n'en est plus. */
  isMember(userId: string): boolean {
    return this.state.players.some((p) => p.id === userId && !p.expelled);
  }

  hasExpelled(userId: string): boolean {
    return this.state.players.some((p) => p.id === userId && p.expelled);
  }

  attach(userId: string, socket: Tab): void {
    this.clearAbsence(userId);
    // Le socket d'abord, l'état ensuite : c'est le changement d'état qui
    // relance la table, et elle ne repart que si quelqu'un la regarde.
    // Dans l'autre ordre, elle se croyait encore vide et ne repartait jamais.
    let set = this.sockets.get(userId);
    if (!set) this.sockets.set(userId, (set = new Set()));
    set.add(socket);

    // On se fie à l'état, pas au minuteur de grâce : après un redémarrage du
    // serveur, les joueurs sont marqués déconnectés sans qu'aucun minuteur
    // n'existe — conditionner la reconnexion au minuteur les laissait absents
    // pour toujours.
    const player = this.state.players.find((p) => p.id === userId);
    if (player && !player.connected) {
      this.apply({ type: 'SET_CONNECTED', playerId: userId, connected: true });
      this.emitEvent({ type: 'player-reconnected', playerId: userId });
    }
    this.relieveAbsentHost();

    void socket.join(this.code);
    socket.emit('game:view', this.viewOf(userId));
  }

  /**
   * Un socket s'en va.
   *
   * On ne retire pas le joueur tout de suite : un téléphone qui passe du wifi à
   * la 4G, une application mise en arrière-plan, un tunnel — la coupure est le
   * cas courant, l'abandon est l'exception. D'où le délai de grâce.
   *
   * Il quitte aussi le salon de diffusion : parti pour une autre table, il en
   * recevait encore les sons, l'appel à la revanche, qui l'y ramenait, et la
   * fermeture, qui le sortait de celle où il joue. Lui seul : un autre onglet du
   * même joueur peut rester devant.
   */
  detach(userId: string, socket: Tab): void {
    void socket.leave(this.code);
    const set = this.sockets.get(userId);
    if (!set) return;
    set.delete(socket);
    if (set.size > 0) return;
    this.sockets.delete(userId);
    if (!this.isMember(userId)) return;

    // La grâce s'ouvre avant que la table n'apprenne la coupure : c'est elle
    // qui dit si le joueur est encore attendu ou déjà remplacé.
    const graceMs = this.startGrace(userId);
    this.apply({ type: 'SET_CONNECTED', playerId: userId, connected: false });
    this.emitEvent({
      type: 'player-disconnected',
      playerId: userId,
      graceSeconds: Math.round(graceMs / 1000),
    });
  }

  private startGrace(userId: string): number {
    this.clearAbsence(userId);
    const graceMs = this.options.disconnectGraceMs ?? config.disconnectGraceMs;
    const timer = setTimeout(() => {
      this.graceTimers.delete(userId);
      this.onGraceExpired(userId, graceMs);
    }, graceMs);
    this.graceTimers.set(userId, timer);
    return graceMs;
  }

  private clearAbsence(userId: string): void {
    for (const timers of [this.graceTimers, this.seatTimers]) {
      clearTimeout(timers.get(userId));
      timers.delete(userId);
    }
  }

  /**
   * Le joueur n'est pas revenu dans les temps.
   *
   * Une partie commencée ne perd pas un joueur : le retirer décalerait les
   * sièges et fausserait les scores. En direct, un robot prend le relais et
   * rend le siège dès qu'il revient. Au salon, son siège lui reste encore un
   * bon moment, mais la barre passe : les autres n'attendent pas après lui.
   */
  private onGraceExpired(userId: string, graceMs: number): void {
    if (this.disposed || this.sockets.has(userId)) return;
    if (this.state.phase === 'lobby') {
      this.relieveAbsentHost();
      const lobbyMs = this.options.lobbyGraceMs ?? graceMs * LOBBY_GRACE_FACTOR;
      const timer = setTimeout(() => {
        this.seatTimers.delete(userId);
        this.releaseSeat(userId);
      }, Math.max(0, lobbyMs - graceMs));
      this.seatTimers.set(userId, timer);
    } else {
      // Le siège change de mains : à un robot, ou à personne si la table est vide.
      this.rearm();
    }
    if (this.connectedCount() === 0) this.callbacks.onEmpty?.(this);
  }

  /**
   * Au salon, rend le siège d'un joueur parti depuis longtemps — sauf le dernier.
   *
   * Un salon vidé de ses humains est un code d'invitation qui ne mène plus à
   * personne. Le dernier garde sa place ; si nul ne revient, le balayage ferme
   * la table entière.
   */
  private releaseSeat(userId: string): void {
    if (this.disposed || this.state.phase !== 'lobby' || this.sockets.has(userId)) return;
    if (this.state.players.some((p) => !isBotId(p.id) && p.id !== userId)) this.removePlayer(userId);
  }

  /**
   * Au salon, la barre d'un hôte parti passe à un humain présent.
   *
   * Lui seul peut lancer la partie : puisque son siège l'attend dix minutes, la
   * tablée attendrait autant. En jeu il n'y a rien à faire, la table relance
   * elle-même la manche d'un hôte absent.
   */
  private relieveAbsentHost(): void {
    if (this.state.phase !== 'lobby') return;
    const host = this.state.players.find((p) => p.id === this.state.hostId);
    if (host && this.isAround(host)) return;
    const heir = this.state.players.find((p) => !isBotId(p.id) && p.connected);
    if (!heir) return;
    this.apply({ type: 'PASS_HOST', playerId: heir.id });
    this.emitEvent({ type: 'host-changed', hostId: heir.id });
  }

  /** Un humain connecté, ou coupé depuis trop peu de temps pour le compter absent. */
  private isAround(player: Player): boolean {
    if (isBotId(player.id) || player.forfeited) return false;
    return player.connected || this.graceTimers.has(player.id);
  }

  /** `pausedUntil` : il sort parce qu'il est écarté des tables ouvertes à tous, jusqu'à cette date. */
  removePlayer(userId: string, pausedUntil?: number): { ok: true } | { ok: false; error: EngineErrorCode } {
    const player = this.state.players.find((p) => p.id === userId);
    if (!player) return { ok: false, error: 'PLAYER_NOT_FOUND' };
    const wasHost = this.state.hostId === userId;
    const result = this.apply({ type: 'REMOVE_PLAYER', playerId: userId });
    // L'échec remonte à l'appelant : « retirer » un joueur d'une partie
    // commencée ne fait rien (les sièges et les scores en dépendent), et
    // répondre ok:true à l'hôte lui ferait croire le contraire.
    if (!result.ok) return result;
    this.clearAbsence(userId);

    this.dismiss(userId, pausedUntil ? 'PAUSED' : 'REMOVED', 'Vous avez été retiré de la partie.', pausedUntil);
    this.emitEvent({ type: 'player-left', playerId: userId, pseudo: player.pseudo });
    if (wasHost && this.state.players.length > 0) {
      this.emitEvent({ type: 'host-changed', hostId: this.state.hostId });
    }
    return { ok: true };
  }

  /**
   * Libère les écrans de quelqu'un qui n'est plus de la table, en disant pourquoi.
   *
   * Sinon il continuerait de recevoir les vues et les événements d'une partie
   * où il n'est plus.
   */
  private dismiss(userId: string, code: RoomClosedCode, reason: string, until?: number): void {
    for (const socket of this.sockets.get(userId) ?? []) {
      socket.emit('room:closed', { reason, code, ...(until && { until }) });
      void socket.leave(this.code);
    }
    this.sockets.delete(userId);
  }

  leave(userId: string, socket: Tab): void {
    const set = this.sockets.get(userId);
    set?.delete(socket);
    if (set?.size === 0) this.sockets.delete(userId);
    void socket.leave(this.code);
    const removed = this.removePlayer(userId);
    // Une partie commencée ne rend pas les sièges : celui qui quitte reste à
    // table, marqué absent, et son tour se jouera tout seul. Sans ce marquage,
    // la table le croirait présent et l'attendrait à chaque tour.
    if (!removed.ok && this.isMember(userId) && !this.sockets.has(userId)) {
      this.apply({ type: 'SET_CONNECTED', playerId: userId, connected: false });
    }
    if (this.connectedCount() === 0) this.callbacks.onEmpty?.(this);
  }

  /**
   * Le départ définitif, quel que soit l'état de la partie.
   *
   * `leave` rend le siège au salon, mais en cours de partie il ne fait que
   * marquer absent : la table gardait le joueur, jouait ses tours à sa place et
   * l'attendait à la manche suivante. Il n'y avait donc aucun moyen de dire
   * « je ne reviens pas » — et c'est pourtant la seule chose qu'on veut dire
   * quand on ferme l'application au milieu d'une partie qui traîne.
   *
   * Le siège reste au tableau des scores : les points des autres en dépendent.
   * Seule change la mention — parti, et non éliminé à cent points.
   */
  forfeit(userId: string, socket?: Tab): { ok: true } | { ok: false; error: EngineErrorCode } {
    const player = this.state.players.find((p) => p.id === userId);
    if (!player) return { ok: false, error: 'PLAYER_NOT_FOUND' };
    const pseudo = player.pseudo;

    const result = this.apply({ type: 'FORFEIT', playerId: userId });
    if (!result.ok) return result;

    if (socket) {
      const set = this.sockets.get(userId);
      set?.delete(socket);
      if (set?.size === 0) this.sockets.delete(userId);
      void socket.leave(this.code);
    }
    this.emitEvent({ type: 'player-left', playerId: userId, pseudo });
    if (this.connectedCount() === 0) this.callbacks.onEmpty?.(this);
    return { ok: true };
  }

  connectedCount(): number {
    return this.sockets.size;
  }

  /**
   * Joueurs humains présents : sert à décider si une table publique est joignable.
   *
   * Présents, pas seulement assis : un siège gardé pour quelqu'un qui est parti
   * depuis cinq minutes ne fait pas une table où envoyer un inconnu.
   */
  humanCount(): number {
    return this.state.players.filter((p) => this.isAround(p)).length;
  }

  /* ---------------------------------------------------------------- */
  /* Fin de vie                                                        */
  /* ---------------------------------------------------------------- */

  close(reason: string): void {
    this.io.to(this.code).emit('room:closed', { reason, code: 'CLOSED' satisfies RoomClosedCode });
    this.dispose();
  }

  dispose(): void {
    this.disposed = true;
    if (this.autoplayTimer) clearTimeout(this.autoplayTimer);
    if (this.turnTimer) clearTimeout(this.turnTimer);
    for (const timers of [this.graceTimers, this.seatTimers]) {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    }
    this.autoplayTimer = null;
    this.turnTimer = null;
    for (const sockets of this.sockets.values()) {
      for (const socket of sockets) void socket.leave(this.code);
    }
    this.sockets.clear();
  }
}
