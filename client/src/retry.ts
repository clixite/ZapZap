const FIRST_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

/**
 * L'attente avant l'essai suivant : doublée à chaque échec, plafonnée, brouillée.
 *
 * Le brouillage n'est pas un raffinement. Un redéploiement coupe tout le monde
 * à la même seconde : sans lui, des milliers d'appareils reviendraient aussi à
 * la même seconde, sur un serveur qui vient tout juste de se relever.
 */
export function backoffMs(failures: number): number {
  const delay = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** failures);
  return delay * (0.5 + Math.random() / 2);
}

export interface Retrying {
  /** Ne pas attendre l'essai suivant — un bouton, ou un signe que ça remarche. */
  now: () => void;
  stop: () => void;
}

/**
 * Poser une question jusqu'à obtenir une réponse.
 *
 * `ask` ne doit pas lever : une panne est une réponse comme une autre, et c'est
 * `receive` qui décide si elle suffit — `true` arrête tout. Après `stop`,
 * `receive` n'est plus jamais appelé, même pour une question encore en vol :
 * une réponse en retard ne peut donc pas défaire ce qui s'est décidé entre-temps.
 *
 * On ne réessaie que devant les yeux du joueur. Une application oubliée en
 * arrière-plan pendant une panne n'a rien à demander ; elle repose la question
 * à l'instant où elle revient au premier plan, ou quand le réseau revient.
 */
export function keepTrying<T>(
  ask: () => Promise<T>,
  receive: (reply: T) => boolean,
  firstDelayMs = 0,
): Retrying {
  let failures = 0;
  let asking = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const attempt = async () => {
    if (asking || stopped) return;
    clearTimeout(timer);
    asking = true;
    const reply = await ask();
    asking = false;
    if (stopped) return;
    if (receive(reply)) return stop();
    timer = setTimeout(() => {
      if (document.visibilityState === 'visible') void attempt();
    }, backoffMs(failures++));
  };

  const now = () => {
    failures = 0;
    void attempt();
  };
  const wake = () => {
    if (document.visibilityState === 'visible') now();
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('online', wake);
    document.removeEventListener('visibilitychange', wake);
  };

  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  if (firstDelayMs > 0) timer = setTimeout(() => void attempt(), firstDelayMs);
  else void attempt();
  return { now, stop };
}
