import { describeError, log } from '../log';
import type { Compose } from './push';

/** Ce qu'il faudrait écrire **maintenant**, ou `null` si plus rien n'attend. */
export type Recall = () => Compose | null;

/**
 * Les rappels : un appel arrivé pendant le silence n'a pas sonné.
 *
 * Deux parties qui vous attendent ne font sonner qu'une fois, et c'est voulu.
 * Mais si l'on n'est pas venu entre-temps, la seconde est peut-être passée
 * inaperçue. On garde donc, par joueur, **un** rappel à l'échéance — pas un par
 * table, et pas de rappel du rappel.
 *
 * Une seule minuterie pour tout le monde, qui passe de temps en temps : une par
 * joueur en ferait des milliers, pour une précision dont personne n'a besoin. Le
 * nombre d'envois par passage est borné aussi, parce que les échéances
 * s'alignent — une soirée de parties commencées ensemble — et que chaque envoi
 * est un chiffrement et une connexion TLS sur le fil qui sert les tables.
 *
 * En mémoire seulement : un redémarrage dans le quart d'heure perd ces rappels.
 */
export const REMINDER_TICK_MS = 10_000;
export const REMINDERS_PER_TICK = 100;
/** Quatre fois la cible de joueurs connectés, pour quelques mégaoctets. */
export const MAX_REMINDERS = 20_000;

export class Reminders {
  private pending = new Map<string, { at: number; recall: Recall }>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private send: (userId: string, compose: Compose) => void) {}

  schedule(userId: string, at: number, recall: Recall): void {
    const known = this.pending.get(userId);
    if (!known && this.pending.size >= MAX_REMINDERS) return;
    // Plusieurs tables : la première échéance, et le contexte le plus récent.
    this.pending.set(userId, { at: Math.min(at, known?.at ?? at), recall });
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(Date.now()), REMINDER_TICK_MS);
    this.timer.unref?.();
  }

  cancel(userId: string): void {
    this.pending.delete(userId);
    if (this.pending.size === 0) this.stopTimer();
  }

  get size(): number {
    return this.pending.size;
  }

  stop(): void {
    this.pending.clear();
    this.stopTimer();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(now: number): void {
    let budget = REMINDERS_PER_TICK;
    for (const [userId, { at, recall }] of this.pending) {
      if (at > now) continue;
      if (budget === 0) break;
      budget -= 1;
      this.pending.delete(userId);
      try {
        const compose = recall();
        if (compose) this.send(userId, compose);
      } catch (error) {
        // Un rappel qui échoue ne doit pas emporter ceux des autres.
        log('error', 'push.failed', describeError(error));
      }
    }
    if (this.pending.size === 0) this.stopTimer();
  }
}
