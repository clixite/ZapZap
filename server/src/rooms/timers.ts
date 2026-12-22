type Timer = ReturnType<typeof setTimeout>;

/**
 * Un minuteur qui appartient à ce pour quoi il a été armé.
 *
 * La clé dit lequel. Tant qu'elle ne change pas on n'y touche pas — un voisin qui
 * se déconnecte ne repousse ni le robot, ni l'échéance d'un joueur — et dès qu'elle
 * change, l'ancien est annulé. Sans elle, un minuteur armé pour un tour révolu
 * occupait la place de celui qu'il fallait, et la table restait figée.
 */
export class KeyedTimer {
  /** Le minuteur en cours, `null` si rien n'est armé. */
  timer: Timer | null = null;
  /** L'heure prévue. Elle reste lisible après coup, jusqu'à l'armement suivant. */
  dueAt: number | null = null;
  private key: string | null = null;

  arm(key: string, delayMs: number, run: () => void): void {
    if (key === this.key) return;
    this.stop();
    this.key = key;
    this.dueAt = Date.now() + delayMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      run();
    }, delayMs);
  }

  /** Il n'y a plus rien à attendre. */
  disarm(): void {
    if (this.key === null) return;
    this.stop();
    this.key = null;
    this.dueAt = null;
  }

  /** Oublie la clé, pour que le prochain `arm` reparte de zéro même si elle n'a pas changé. */
  forget(): void {
    this.key = null;
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Un minuteur par joueur. Il s'oublie de lui-même à son échéance. */
export class PlayerTimers {
  private timers = new Map<string, Timer>();

  has(playerId: string): boolean {
    return this.timers.has(playerId);
  }

  start(playerId: string, delayMs: number, run: () => void): void {
    this.cancel(playerId);
    const timer = setTimeout(() => {
      this.timers.delete(playerId);
      run();
    }, delayMs);
    this.timers.set(playerId, timer);
  }

  cancel(playerId: string): void {
    clearTimeout(this.timers.get(playerId));
    this.timers.delete(playerId);
  }

  cancelAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
