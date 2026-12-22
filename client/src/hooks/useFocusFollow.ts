import { useEffect, useRef } from 'react';

/** Où en est la partie, du point de vue de celui qui la joue au clavier. */
export type Stage = 'deal' | 'discard' | 'draw' | 'watch' | 'recap' | 'end' | null;

/**
 * Ce qui reçoit le focus à chaque étape.
 *
 * Le geste attendu quand c'est à moi ; ma main, sinon, d'où l'on repartira ; le
 * titre quand l'écran a changé, pour l'écouter depuis le début.
 */
const TARGETS: Record<Exclude<Stage, null>, string> = {
  deal: 'main h2',
  recap: 'main h2',
  end: 'main h1',
  discard: '[data-hand] [data-card][tabindex="0"]:not(:disabled)',
  draw: '[data-stock]:not(:disabled)',
  watch: '[data-hand]',
};

/**
 * Le focus suit la partie, au lieu de retomber en haut de page.
 *
 * Chaque coup éteint ou retire le bouton qui vient de servir, et le navigateur
 * rend alors le focus à la page : il fallait retraverser le menu, les cartes
 * passées et le tri pour chaque pose et chaque pioche.
 *
 * On ne le déplace que s'il est **perdu**, ou resté là où on l'avait posé.
 * Quelqu'un qui lit le menu ou les cartes passées garde sa place.
 */
export function useFocusFollow(stage: Stage, ready: boolean): void {
  const placed = useRef<Element | null>(null);

  useEffect(() => {
    if (stage === null || !ready) return;
    const now = document.activeElement;
    // Un bouton qui vient de s'éteindre garde le focus jusqu'à la prochaine image.
    const lost = !now || now === document.body || !now.isConnected || (now as HTMLButtonElement).disabled === true;
    if (!lost && now !== placed.current) return;
    if (document.querySelector('[aria-modal="true"]')) return;

    const target = document.querySelector<HTMLElement>(TARGETS[stage]);
    if (!target || target === now) return;
    // Un titre ne reçoit pas le focus de lui-même ; Tab continue ensuite de là.
    if (target.tagName !== 'BUTTON') target.tabIndex = -1;
    target.focus({ preventScroll: true });
    placed.current = target;
  }, [stage, ready]);
}
