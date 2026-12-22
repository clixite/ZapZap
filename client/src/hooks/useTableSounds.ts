import { useEffect } from 'react';
import type { GameView, TransientEvent } from '@zapzap/shared';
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
      case 'player-eliminated': {
        // Le serveur le dit **avant** l'annonce qui en est la cause : joué tout
        // de suite, ce son donnait le résultat pendant la voix.
        const mine = event.playerId === you;
        timers.set(mine ? 'out-me' : 'out', VERDICT_AT + 500, () => {
          play('eliminated');
          if (mine) vibrate('failure');
        });
        break;
      }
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

/** Ce que la vue seule fait entendre : mon tour qui commence, et le coup d'envoi. */
export function useTurnCues(view: GameView | null): void {
  // « C'est à toi » s'entend : le joueur a souvent l'écran dans la poche.
  const pendingSeatNow = view?.phase === 'dealing' ? view.round?.dealerSeat : view?.round?.currentSeat;
  const pendingIsMe =
    view !== null && view.players.find((p) => p.seat === pendingSeatNow)?.id === view.you;
  useEffect(() => {
    if (pendingIsMe) {
      play('yourTurn');
      vibrate('nudge');
    }
  }, [pendingIsMe]);

  /*
   * Le coup d'envoi : une fois, à la toute première donne de la partie.
   *
   * Le son existait dans la banque et n'était joué nulle part. C'est pourtant le
   * moment qui manquait le plus : on passait du salon au tapis sans que rien ne
   * marque que la partie venait de commencer.
   */
  const firstDeal = view?.phase === 'dealing' && view.roundIndex === 0;
  useEffect(() => {
    if (firstDeal) play('gameStart');
  }, [firstDeal]);
}
