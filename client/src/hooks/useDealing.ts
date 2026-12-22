import { useEffect, useState } from 'react';
import type { GameView } from '@zapzap/shared';

/** Vrai pendant la seconde qui suit la donne : la main entre carte par carte. */
export function useDealing(view: GameView | null): boolean {
  const [dealing, setDealing] = useState(false);

  // La distribution s'anime une fois par manche, au passage en jeu.
  const roundIndex = view?.round?.roundIndex;
  const inPlay = view?.phase === 'playing';
  useEffect(() => {
    if (!inPlay) return;
    setDealing(true);
    const timer = setTimeout(() => setDealing(false), 900);
    return () => clearTimeout(timer);
  }, [inPlay, roundIndex]);

  return dealing;
}
