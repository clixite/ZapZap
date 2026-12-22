import { useEffect } from 'react';
import type { TransientEvent } from '@zapzap/shared';
import { play } from '../audio';
import { VERDICT_AT } from '../components/ZapCallout';
import { vibrate } from '../haptics';
import { useTimers } from './useTimers';

/** La bande-son de la table : chaque événement s'entend, l'haptique suit. */
export function useTableSounds(event: TransientEvent | null, you: string | null): void {
  const timers = useTimers();

  useEffect(() => {
    if (!event || you === null) return;
    switch (event.type) {
      case 'dealt':
        play('deal');
        break;
      case 'discarded':
        if (event.playerId !== you) play('discard');
        break;
      case 'drew-stock':
      case 'drew-discard':
        if (event.playerId !== you) play('draw');
        break;
      case 'zap-called': {
        // La voix d'abord — c'est l'annonce qu'on entend à une vraie table —
        // puis le verdict, le temps qu'elle finisse de le dire.
        play('zapCall');
        const { success } = event;
        timers.set('verdict', VERDICT_AT, () => {
          play(success ? 'zapWin' : 'zapFail');
          vibrate(success ? 'success' : 'failure');
        });
        break;
      }
      case 'player-eliminated':
        play('eliminated');
        if (event.playerId === you) vibrate('failure');
        break;
      case 'player-joined':
        play('join');
        break;
      default:
        break;
    }
    // Réagir à l'événement seul : la vue change à chaque diffusion d'état.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event]);
}
