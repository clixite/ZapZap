import { useEffect, useRef } from 'react';

/**
 * Des minuteries qui portent un nom, et qui survivent à ce qui les a lancées.
 *
 * Le voile de l'annonce, les bulles de réaction, la ligne d'annonce et le son
 * du verdict s'effaçaient — ou se jouaient — depuis un effet dépendant du
 * dernier événement reçu. Or React nettoie l'effet précédent dès que sa
 * dépendance change : une donne, une réaction ou la pose d'un robot arrivant
 * dans les deux secondes annulait la minuterie, l'effet suivant n'était pas
 * concerné et sortait, et plus rien n'effaçait l'affichage. Le tapis restait
 * assombri sous « ZapZap ! » pendant toute la manche suivante.
 *
 * Une minuterie appartient à ce qu'elle doit effacer, pas à l'événement qui l'a
 * lancée. Relancer un nom remplace la sienne, et seulement la sienne ; tout
 * s'arrête quand le composant disparaît.
 */
export interface Timers {
  set: (name: string, delayMs: number, run: () => void) => void;
  clear: (name: string) => void;
  clearAll: () => void;
}

export function createTimers(): Timers {
  const running = new Map<string, ReturnType<typeof setTimeout>>();
  const clear = (name: string) => {
    const timer = running.get(name);
    if (timer !== undefined) clearTimeout(timer);
    running.delete(name);
  };
  return {
    clear,
    set: (name, delayMs, run) => {
      clear(name);
      running.set(
        name,
        setTimeout(() => {
          running.delete(name);
          run();
        }, delayMs),
      );
    },
    clearAll: () => [...running.keys()].forEach(clear),
  };
}

export function useTimers(): Timers {
  const ref = useRef<Timers | null>(null);
  ref.current ??= createTimers();
  const timers = ref.current;
  useEffect(() => () => timers.clearAll(), [timers]);
  return timers;
}
