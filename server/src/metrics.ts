import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import type { Server } from 'socket.io';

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

const round = (value: number) => Math.round(value * 10) / 10;

export class Metrics {
  private counters = Object.fromEntries(COUNTERS.map((name) => [name, 0])) as Record<Counter, number>;
  private gauges = new Map<string, () => number>();
  private durations = new Float64Array(SAMPLES);
  private recorded = 0;

  private loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  private loopSince = performance.now();
  private previousLoop: { p99: number; max: number } | null = null;

  constructor() {
    this.loop.enable();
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
   * De combien la boucle d'événements a pris du retard.
   *
   * C'est la mesure qui résume tout sur un serveur à un seul fil : quand elle
   * monte, toutes les tables ralentissent ensemble. La fenêtre est d'une minute
   * au moins, sinon un à-coup au démarrage pèserait sur la mesure pour toujours.
   */
  loopLag(): { p99: number; max: number } {
    const read = () => ({
      p99: round(Math.max(0, this.loop.percentile(99) / 1e6 - LOOP_RESOLUTION_MS)),
      max: round(Math.max(0, this.loop.max / 1e6 - LOOP_RESOLUTION_MS)),
    });
    if (performance.now() - this.loopSince >= LOOP_WINDOW_MS) {
      this.previousLoop = read();
      this.loop.reset();
      this.loopSince = performance.now();
    }
    // Un histogramme tout juste vidé ne dit rien : on garde la fenêtre close.
    return this.previousLoop && performance.now() - this.loopSince < 5_000 ? this.previousLoop : read();
  }

  snapshot() {
    const memory = process.memoryUsage();
    return {
      uptimeS: Math.round(process.uptime()),
      ...this.counters,
      ...Object.fromEntries([...this.gauges].map(([name, read]) => [name, read()])),
      moveMs: this.moveDurations(),
      loopLagMs: this.loopLag(),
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
export function observeSockets(io: Server): void {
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
