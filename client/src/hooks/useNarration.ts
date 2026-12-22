import { useEffect } from 'react';
import { eventText } from '../components/LiveFeedback';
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

/** Au salon : qui s'assoit, qui repart. Sans l'écran, l'hôte ne savait pas s'il pouvait commencer. */
export function useLobbyVoice(): void {
  useEffect(
    () =>
      useGame.subscribe(({ lastEvent, serverView }, before) => {
        if (!lastEvent || lastEvent === before.lastEvent || !serverView) return;
        if (lastEvent.type !== 'player-joined' && lastEvent.type !== 'player-left') return;
        const line = lastEvent.playerId === serverView.you ? null : eventText(lastEvent, serverView);
        if (line) say(line);
      }),
    [],
  );
}
