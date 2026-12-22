import { useEffect } from 'react';
import { createNarrator } from '../narration';
import { useGame } from '../store/game';
import { say } from '../store/narrator';

/**
 * Brancher le narrateur sur la partie.
 *
 * Il écoute le magasin et non les rendus : deux événements arrivés dans la même
 * image ne laisseraient à un composant que le second, et une carte posée puis
 * piochée d'un coup se raconterait à moitié.
 */
export function useNarration(): void {
  useEffect(() => {
    const narrator = createNarrator(say);
    narrator.see(useGame.getState().serverView);
    const off = useGame.subscribe((now, before) => {
      if (now.pending !== before.pending && now.pending?.kind === 'discard') narrator.played(now.pending.cardIds);
      if (now.serverView !== before.serverView) narrator.see(now.serverView);
      if (now.lastEvent !== before.lastEvent && now.lastEvent) narrator.hear(now.lastEvent);
    });
    return () => {
      off();
      narrator.stop();
    };
  }, []);
}
