import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameView } from '@zapzap/shared';
import { VERDICT_AT } from '../components/ZapCallout';
import { useTimers } from './useTimers';

/**
 * La vue telle qu'on la montre : un temps de retard, une seule fois par manche.
 *
 * L'annonce est mise en scène — le nom, puis le verdict quand la voix a fini de
 * le dire. Mais le serveur envoie le décompte **avec** l'annonce, et l'écran
 * l'affichait aussitôt sous un voile transparent à 45 % : « Annonce ratée », les
 * mains de tous et le nouveau score se lisaient huit cents millisecondes avant
 * le tampon « Contré ! ». Le geste signature du jeu se dévoilait lui-même.
 *
 * Tant que le suspense dure, on garde donc la dernière vue de jeu, éteinte. Rien
 * du résultat n'entre dans le document — ni à l'œil, ni au lecteur d'écran.
 *
 * Quand on arrive en plein décompte — rechargement, retour à table — il n'y a
 * pas eu d'annonce à l'écran, donc rien à retenir : la vue passe telle quelle.
 */
export interface StagedView {
  view: GameView | null;
  /** Celui qui vient d'annoncer, tant que le verdict n'est pas tombé. */
  caller: string | null;
}

/** L'instant qui suit le tampon, pour que l'ordre se lise même sans animation. */
export const REVEAL_AT = VERDICT_AT + 60;

export function useStagedView(live: GameView | null): StagedView {
  const timers = useTimers();
  const lastPlayed = useRef<GameView | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);

  const keyOf = (view: GameView) => `${view.code}:${view.round?.roundIndex}`;
  const call = live?.phase === 'round-scoring' ? (live.round?.zapCall ?? null) : null;
  const key = live && call ? keyOf(live) : null;
  const before = lastPlayed.current;
  const held = key !== null && key !== revealed && before !== null && keyOf(before) === key;

  useEffect(() => {
    if (live?.phase === 'playing') lastPlayed.current = live;
  }, [live]);

  useEffect(() => {
    if (key !== null) timers.set('reveal', REVEAL_AT, () => setRevealed(key));
  }, [key, timers]);

  const quiet = useMemo<GameView | null>(() => {
    if (!held || !before?.round) return null;
    return {
      ...before,
      turnDeadline: null,
      round: { ...before.round, canZap: false, legalCombos: null, drawOptions: null },
    };
  }, [held, before]);

  return quiet && call ? { view: quiet, caller: call.playerId } : { view: live, caller: null };
}
