import { useEffect, useState } from 'react';

/** À partir d'ici, le temps presse : la jauge passe à l'ambre et le texte paraît. */
const URGENT_S = 10;

/** Combien de temps dure le tour, mesuré au moment où on le découvre. */
export function lengthOf(deadline: number): number {
  return Math.max(1, deadline - Date.now());
}

/**
 * Les dernières secondes d'un tour — et `null` avant.
 *
 * Tant que rien ne presse, personne ne lit le temps au chiffre près : la jauge
 * se vide toute seule, en CSS, et ce compteur dort jusqu'aux dix dernières
 * secondes. Une minuterie permanente redessinait la table quatre fois par
 * seconde pendant que tout le monde réfléchissait.
 */
export function useLastSeconds(deadline: number | null): number | null {
  const [seconds, setSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (deadline === null) {
      setSeconds(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setSeconds(left <= URGENT_S ? left : null);
      if (left === 0) return;
      const nextAt = deadline - (left > URGENT_S ? URGENT_S : left - 1) * 1000;
      timer = setTimeout(tick, Math.max(20, nextAt - Date.now()));
    };
    tick();
    return () => clearTimeout(timer);
  }, [deadline]);

  return seconds;
}
