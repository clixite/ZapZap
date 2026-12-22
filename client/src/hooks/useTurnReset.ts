import { useEffect, useState } from 'react';
import type { GameView } from '@zapzap/shared';

/** Les cartes choisies et l'annonce armée : ce qui ne vaut que pour ce tour-ci. */
export function useTurnReset(view: GameView | null) {
  const [selected, setSelected] = useState<string[]>([]);
  /**
   * Premier tap sur ZapZap : armé, pour ce temps-là. Deuxième : envoyé. Un raté
   * coûte 30 points.
   */
  const [zapArmed, setZapArmed] = useState(0);

  // Ni la sélection ni l'annonce armée ne survivent au tour : garder l'une
  // ferait poser autre chose que ce qu'on croit, garder l'autre ferait annoncer
  // sur un simple tap au tour suivant.
  const step = view?.round?.turnStep;
  const seat = view?.round?.currentSeat;
  useEffect(() => {
    // Déjà vide, la vider en crée une autre : la table se redessinait pour rien.
    setSelected((now) => (now.length === 0 ? now : []));
    setZapArmed(0);
  }, [step, seat, view?.phase]);

  useEffect(() => {
    if (!zapArmed) return;
    const timer = setTimeout(() => setZapArmed(0), zapArmed);
    return () => clearTimeout(timer);
  }, [zapArmed]);

  return { selected, setSelected, zapArmed, setZapArmed };
}
