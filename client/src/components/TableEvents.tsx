import { useImperativeHandle, type Ref } from 'react';
import type { GameView } from '@zapzap/shared';
import { useCardFlights } from '../hooks/useCardFlights';
import { useTableSounds } from '../hooks/useTableSounds';
import { useGame } from '../store/game';
import { EventTicker } from './LiveFeedback';
import type { FeltLayout } from './tableLayout';
import { ZapCallout } from './ZapCallout';

/**
 * Ce qui réagit aux événements, sans déranger la table.
 *
 * Chaque coup arrive en deux messages : la vue, puis l'événement qui la raconte.
 * La table écoutait les deux et redessinait à chacun les cartes et les sièges,
 * alors que l'événement ne change qu'une ligne de texte, un son et une carte en
 * vol. Chacun l'écoute donc pour son compte.
 */
const useLastEvent = () => useGame((s) => s.lastEvent);

/** La bande-son : rien à voir, tout à entendre. `you` est nul tant qu'on n'est pas assis. */
export function TableSounds({ you }: { you: string | null }) {
  useTableSounds(useLastEvent(), you);
  return null;
}

/** La ligne d'annonce, branchée sur la partie. */
export function LiveTicker({ view }: { view: GameView }) {
  return <EventTicker view={view} lastEvent={useLastEvent()} />;
}

/** « ZapZap ! » en grand, branché sur la partie. */
export function LiveCallout({ nameOf }: { nameOf: (id: string) => string }) {
  return <ZapCallout event={useLastEvent()} nameOf={nameOf} />;
}

/**
 * Le ciel : les cartes en l'air, au-dessus de la table, sous ses boutons et ses
 * feuilles.
 *
 * @param drawing Je viens de toucher le talon, le serveur n'a pas répondu.
 * @param mark    À appeler au moment d'un geste : voir `useCardFlights`.
 */
export function CardSky({
  view,
  drawing,
  layout,
  mark: markRef,
}: {
  view: GameView;
  drawing: boolean;
  layout: FeltLayout;
  mark: Ref<() => void>;
}) {
  const { skyRef, mark } = useCardFlights(view, useLastEvent(), drawing, layout);
  useImperativeHandle(markRef, () => mark, [mark]);
  return <div ref={skyRef} className="pointer-events-none fixed inset-0 z-[15] overflow-hidden" aria-hidden="true" />;
}
