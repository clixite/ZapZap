import type { MouseEvent, RefObject } from 'react';
import type { GameView } from '@zapzap/shared';
import { play } from '../audio';
import type { HandMoves } from '../components/HandPanel';
import { vibrate } from '../haptics';
import { useT } from '../i18n';
import { useGame } from '../store/game';
import { say } from '../store/narrator';
import { useTurnReset } from './useTurnReset';

/**
 * Les gestes du joueur : choisir, poser, piocher, annoncer.
 *
 * @param mark Relève la place des cartes juste avant qu'elles ne partent.
 */
export function useTableMoves(view: GameView | null, mark: RefObject<(() => void) | null>) {
  const t = useT();
  const playMove = useGame((s) => s.play);
  const { selected, setSelected, zapArmed, setZapArmed } = useTurnReset(view);

  const toggle = (id: string) => {
    vibrate('tap');
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  };

  const discard = async () => {
    if (selected.length === 0) return;
    // Le son et l'haptique partent avec le geste, pas avec la réponse : c'est
    // le doigt qui doit être récompensé, pas le réseau.
    play('discard');
    vibrate('play');
    mark.current?.();
    setSelected([]);
    await playMove('game:discard', { cardIds: selected }, { kind: 'discard', cardIds: selected });
  };

  const draw = async (from: { source: 'stock' } | { source: 'discard'; cardId: string }) => {
    play('draw');
    vibrate('play');
    mark.current?.();
    await playMove('game:draw', from, {
      kind: 'draw',
      from: from.source,
      cardId: from.source === 'discard' ? from.cardId : undefined,
    });
  };

  const zap = async (event: MouseEvent) => {
    if (!zapArmed) {
      // `detail` compte les clics d'un pointeur : zéro, c'est le clavier ou un
      // lecteur d'écran. Entendre la question prend déjà les trois secondes.
      setZapArmed(event.detail === 0 ? 12_000 : 3_000);
      say(t.spoken.confirmZap);
      return;
    }
    setZapArmed(0);
    await playMove('game:zap', undefined, { kind: 'zap' });
  };

  const hand: HandMoves = { selected, onToggle: toggle, onDiscard: discard, onZap: zap, zapArmed: zapArmed > 0 };
  return { hand, draw };
}
