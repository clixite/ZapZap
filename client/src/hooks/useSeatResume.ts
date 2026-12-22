import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import type { GameView } from '@zapzap/shared';
import { useGame } from '../store/game';
import { useSession } from '../store/session';

/**
 * S'asseoir à la table que l'adresse nomme, et reprendre sa place si on y était.
 *
 * @returns vrai si je suis en pause : un robot joue mes tours.
 */
export function useSeatResume(code: string | undefined, view: GameView | null): boolean {
  const navigate = useNavigate();
  const connected = useSession((s) => s.connected);
  const send = useGame((s) => s.send);
  const join = useGame((s) => s.join);
  const denied = useGame((s) => s.denied);

  // On ne demande à s'asseoir qu'une fois la connexion établie : au chargement
  // direct de l'écran, la session est encore en train de se rétablir, et une
  // demande partie trop tôt n'aboutit nulle part. Et on demande la table que
  // l'URL nomme : sur `!view`, passer d'une partie à l'autre gardait la
  // première à l'écran, puisqu'une vue était déjà là.
  useEffect(() => {
    if (connected && code && view?.code !== code && denied !== code) void join(code);
  }, [connected, code, view?.code, join, denied]);

  // Retiré de la table, ou table close : on repart de l'accueil plutôt que de
  // rester devant un tapis qui ne se remplira plus.
  useEffect(() => {
    if (denied === code) navigate('/', { replace: true });
  }, [denied, code, navigate]);

  /*
   * Revenir à table, c'est reprendre sa place.
   *
   * Quitter vers le menu principal met la place en pause — un robot joue
   * l'intervalle. Rouvrir la table doit donc la rendre, sans un geste de plus :
   * personne ne pense à « reprendre » avant de jouer, et découvrir qu'un robot
   * a joué son tour alors qu'on regardait l'écran serait insupportable.
   *
   * Une seule fois par arrivée : sinon la pause demandée depuis cet écran même
   * serait annulée dans la seconde.
   */
  const resumed = useRef(false);
  const iAmAway = view?.players.find((p) => p.id === view.you)?.away ?? false;
  useEffect(() => {
    if (!view || resumed.current) return;
    resumed.current = true;
    if (iAmAway) void send('game:away', { away: false });
  }, [view, iAmAway, send]);

  return iAmAway;
}
