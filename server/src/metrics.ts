import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import type { GameServer } from './sockets/contract';

/**
 * Les compteurs du serveur, en mémoire.
 *
 * Ils repartent de zéro à chaque démarrage, et c'est assumé : ils répondent à
 * « est-ce que ça se passe bien en ce moment ? », pas à « combien de parties
 * cette année ? ». Une ligne de journal périodique en garde la trace (voir
 * `index.ts`), ce qui évite un service de plus à héberger.
 */

const COUNTERS = [
  'gamesStarted',
  'gamesFinished',
  /** Tables en cours de partie fermées par le balayage : tout le monde est parti. */
  'gamesAbandoned',
  /** Départs définitifs d'un joueur ; la partie, elle, continue. */
  'forfeits',
  'moves',
  /** Refus pour débit trop élevé, par HTTP comme par WebSocket. */
  'rateLimited',
  'httpErrors',
  /** Exceptions rattrapées par un filet : chacune est un défaut à lire dans le journal. */
  'exceptions',
  'backupFailures',
] as const;
type Counter = (typeof COUNTERS)[number];

/** Les événements qui font avancer une partie : ceux dont la lenteur se sent. */
const MOVES = new Set(['game:deal', 'game:discard', 'game:draw', 'game:zap', 'game:nextRound']);

/** Assez pour une statistique stable, assez peu pour ne jamais compter en mémoire. */
const SAMPLES = 1024;
const LOOP_RESOLUTION_MS = 20;
const LOOP_WINDOW_MS = 60_000;

/**
 * Au-delà de l'un de ces seuils, un seul processus touche à sa limite.
 *
 * Tant qu'aucun n'est franchi, ajouter une instance n'apporterait que de la
 * complexité : toutes les tables vivent dans la mémoire de celle-ci. Quand l'un
 * l'est durablement, c'est qu'il est temps d'étudier leur partage. La conduite à
 * tenir est dans deploy/INCIDENT.md.
 */
export const CAPACITY_LIMITS = { loopBusyPercent: 60, loopLagP99Ms: 50, connections: 10_000 } as const;
export type Capacity = keyof typeof CAPACITY_LIMITS;

interface LoopReading {
  p99: number;
  max: number;
  /** Part du temps où le fil JavaScript travaille : à 100, plus rien ne passe. */
  busyPercent: number;
}

const round = (value: number) => Math.round(value * 10) / 10;

export class Metrics {
  private counters = Object.fromEntries(COUNTERS.map((name) => [name, 0])) as Record<Counter, number>;
  private gauges = new Map<string, () => number>();
  private durations = new Float64Array(SAMPLES);
  private recorded = 0;

  private delay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  private loopSince = performance.now();
  private busySince = performance.eventLoopUtilization();
  private previousLoop: LoopReading | null = null;

  constructor(private windowMs = LOOP_WINDOW_MS) {
    this.delay.enable();
  }

  count(name: Counter, by = 1): void {
    this.counters[name] += by;
  }

  value(name: Counter): number {
    return this.counters[name];
  }

  /** Une grandeur qu'on lit au moment où on la demande : tables, connexions. */
  gauge(name: string, read: () => number): void {
    this.gauges.set(name, read);
  }

  read(name: string): number {
    return this.gauges.get(name)?.() ?? 0;
  }

  move(durationMs: number): void {
    this.count('moves');
    this.durations[this.recorded % SAMPLES] = durationMs;
    this.recorded += 1;
  }

  /** Durée des coups, sur les mille derniers. */
  moveDurations(): { p50: number; p95: number; p99: number; max: number } | null {
    const size = Math.min(this.recorded, SAMPLES);
    if (size === 0) return null;
    const sorted = this.durations.slice(0, size).sort();
    const at = (q: number) => round(sorted[Math.min(size - 1, Math.floor(size * q))]);
    return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: round(sorted[size - 1]) };
  }

  /**
   * L'état de la boucle d'événements : son retard, et le temps qu'elle travaille.
   *
   * C'est la mesure qui résume tout sur un serveur à un seul fil : quand elle
   * monte, toutes les tables ralentissent ensemble. La fenêtre est d'une minute
   * au moins, sinon un à-coup au démarrage pèserait sur la mesure pour toujours.
   */
  loop(): LoopReading {
    const age = performance.now() - this.loopSince;
    if (age >= this.windowMs) {
      this.previousLoop = this.readLoop();
      this.delay.reset();
      this.busySince = performance.eventLoopUtilization();
      this.loopSince = performance.now();
      return this.previousLoop;
    }
    // Une fenêtre à peine ouverte ne dit rien : on garde la dernière complète.
    return this.previousLoop && age < this.windowMs / 2 ? this.previousLoop : this.readLoop();
  }

  private readLoop(): LoopReading {
    return {
      p99: round(Math.max(0, this.delay.percentile(99) / 1e6 - LOOP_RESOLUTION_MS)),
      max: round(Math.max(0, this.delay.max / 1e6 - LOOP_RESOLUTION_MS)),
      busyPercent: round(performance.eventLoopUtilization(this.busySince).utilization * 100),
    };
  }

  /** Les trois mesures à comparer aux seuils de `CAPACITY_LIMITS`. */
  capacity(): Record<Capacity, number> {
    const { p99, busyPercent } = this.loop();
    return { loopBusyPercent: busyPercent, loopLagP99Ms: p99, connections: this.read('connections') };
  }

  exceeds(name: Capacity): boolean {
    // Démarrer occupe le fil à plein temps, sans que personne n'attende : pas
    // d'alerte avant une première demi-fenêtre, sinon chaque déploiement sonne.
    if (!this.previousLoop && performance.now() - this.loopSince < this.windowMs / 2) return false;
    return this.capacity()[name] > CAPACITY_LIMITS[name];
  }

  snapshot() {
    const memory = process.memoryUsage();
    const { p99, max, busyPercent } = this.loop();
    return {
      uptimeS: Math.round(process.uptime()),
      ...this.counters,
      ...Object.fromEntries([...this.gauges].map(([name, read]) => [name, read()])),
      moveMs: this.moveDurations(),
      loopLagMs: { p99, max },
      loopBusyPercent: busyPercent,
      rssMb: Math.round(memory.rss / 1048576),
      heapMb: Math.round(memory.heapUsed / 1048576),
    };
  }
}

export const metrics = new Metrics();

/** Compte les refus et les pannes de l'API, quelle que soit la route. */
export const countHttp: RequestHandler = (_req, res, next) => {
  res.once('finish', () => {
    if (res.statusCode === 429) metrics.count('rateLimited');
    // 503 est une réponse voulue (pas de messagerie, pas de base) : la sonde
    // la donne à chaque passage, la compter noierait les vraies pannes.
    else if (res.statusCode >= 500 && res.statusCode !== 503) metrics.count('httpErrors');
  });
  next();
};

/**
 * Écoute les WebSockets sans que les gestionnaires aient à y penser.
 *
 * Tout appel du client porte un accusé de réception, et tout refus passe par
 * lui : le regarder passer suffit à compter, et la durée mesurée est celle que
 * le joueur attend réellement — règles, sérialisation des vues et diffusion.
 */
export function observeSockets(io: GameServer): void {
  io.on('connection', (socket) => {
    socket.use((packet, next) => {
      const event = packet[0] as string;
      const ack = packet[packet.length - 1] as unknown;
      if (typeof ack === 'function') {
        const receivedAt = performance.now();
        packet[packet.length - 1] = (...response: unknown[]) => {
          (ack as (...args: unknown[]) => void)(...response);
          settle(event, response[0], performance.now() - receivedAt);
        };
      }
      next();
    });
  });
}

function settle(event: string, response: unknown, durationMs: number): void {
  const { ok, error } = (response ?? {}) as { ok?: boolean; error?: { code?: string } };
  if (error?.code === 'RATE_LIMITED') metrics.count('rateLimited');
  if (!ok) return;
  if (MOVES.has(event)) metrics.move(durationMs);
  if (event === 'game:start') metrics.count('gamesStarted');
  if (event === 'room:forfeit') metrics.count('forfeits');
}
