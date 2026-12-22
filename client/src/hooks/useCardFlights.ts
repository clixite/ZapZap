import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GameView, TransientEvent } from '@zapzap/shared';
import { Air, flightOf, flightsBetween, sameRound } from '../components/flights';
import type { FeltLayout } from '../components/tableLayout';

/**
 * Fait voler les cartes d'une place à l'autre, au fil des vues.
 *
 * @param drawing Je viens de toucher le talon, le serveur n'a pas répondu.
 * @param layout  La table a changé de taille : les places sont à relire.
 * @returns le ciel, où poser `ref`, et `mark`, à appeler au moment d'un geste —
 *   la main a pu être rangée ou une carte levée depuis la dernière vue.
 */
export function useCardFlights(
  view: GameView | null,
  event: TransientEvent | null,
  drawing: boolean,
  layout: FeltLayout,
): { skyRef: (node: HTMLDivElement | null) => void; mark: () => void } {
  const [sky, skyRef] = useState<HTMLDivElement | null>(null);
  const air = useMemo(() => sky && new Air(sky), [sky]);
  const seen = useRef<GameView | null>(null);
  // L'événement déjà là au montage date d'avant : on ne le rejoue pas.
  const heard = useRef(event);
  const you = view?.you;

  useLayoutEffect(() => {
    if (!air) return;
    const before = seen.current;
    seen.current = view;
    if (!view || still()) return air.clear();
    if (before && !sameRound(before, view)) air.clear();
    const flights = before && !document.hidden ? flightsBetween(before, view) : [];
    const pose = `pose:${view.you}`;
    air.play(flights, flights.some((f) => f.from === 'hand' || f.to === 'hand' || f.from === pose));
    air.await(drawing && !document.hidden);
  }, [air, view, drawing, layout]);

  useLayoutEffect(() => {
    if (heard.current === event) return;
    heard.current = event;
    if (!air || !event || !you || still() || document.hidden) return;
    const flight = flightOf(event, you);
    if (flight) air.play([flight], false);
  }, [air, event, you]);

  const mark = useCallback(() => {
    if (!still()) air?.mark();
  }, [air]);

  return { skyRef, mark };
}

/**
 * Rien ne vole si le joueur a demandé moins de mouvement, ou si son navigateur
 * ne sait pas animer sans nous : les cartes sont déjà à leur place.
 */
const still = (): boolean =>
  !('animate' in Element.prototype) || matchMedia('(prefers-reduced-motion: reduce)').matches;
