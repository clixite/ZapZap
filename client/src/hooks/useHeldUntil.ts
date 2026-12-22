import { useEffect, useState } from 'react';
import { heldUntil } from '../api';

/** L'attente de cet appareil, s'il est entré par un code. L'écran resté ouvert se débloque à l'heure dite. */
export function useHeldUntil(): number | null {
  const [, wake] = useState(0);
  const until = heldUntil();
  useEffect(() => {
    if (until === null) return;
    const timer = setTimeout(() => wake((n) => n + 1), until - Date.now());
    return () => clearTimeout(timer);
  }, [until]);
  return until;
}
