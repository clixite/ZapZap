import { useEffect } from 'react';
import { fetchActiveGames } from '../api';
import { hasSomethingToKeep, keepWaiting, tableSeen } from '../waiting';

/**
 * À la table : retire son appel dès qu'on la regarde, et recompte les autres
 * chaque fois que c'est à moi, ou que cela cesse de l'être.
 *
 * Le compte se redemande au serveur : la table ne sait rien des autres. En
 * direct, personne n'est prévenu, et il n'y a rien à recompter.
 */
export function useTableCalls(code: string | undefined, awaitsMe: boolean, async: boolean): void {
  useEffect(() => {
    if (!code) return;
    const look = () => {
      if (document.visibilityState === 'visible') void tableSeen(code);
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [code]);

  useEffect(() => {
    if (!async || !hasSomethingToKeep()) return;
    void fetchActiveGames().then((mine) => mine && keepWaiting(mine.games));
  }, [code, awaitsMe, async]);
}
