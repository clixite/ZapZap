import { useEffect, useRef } from 'react';

/**
 * Ce qu'une fenêtre modale doit faire, et que la nôtre ne faisait pas.
 *
 * Trois panneaux se superposent au tapis — le menu de la partie, le tutoriel de
 * première partie, les cartes déjà passées. Tous les trois portaient
 * `role="dialog"` et `aria-modal="true"`, ce qui **promet** au lecteur d'écran
 * que le reste de la page est inerte. Aucun ne tenait la promesse : la
 * tabulation continuait de descendre dans le tapis derrière le voile, et le
 * joueur au clavier se retrouvait à sélectionner des cartes qu'il ne voyait
 * plus, sans aucun moyen de revenir. Échap ne faisait rien non plus.
 *
 * Trois choses, donc, et rien d'autre :
 *
 *  - **le focus entre** dans le panneau à l'ouverture, sinon un lecteur d'écran
 *    continue de lire là où il était, derrière ;
 *  - **il y reste** : la tabulation boucle sur les éléments du panneau ;
 *  - **Échap ferme**, et le focus revient d'où il venait — c'est ce qui rend la
 *    fermeture réversible plutôt que désorientante.
 *
 * Tout cela se fait **une fois**, à l'ouverture. L'effet dépendait de `onClose`,
 * que les appelants recréent à chaque rendu : à chaque coup joué à la table, le
 * focus repartait au premier bouton, qui fermait le panneau.
 *
 * Le focus se pose sur l'élément marqué `data-autofocus` s'il y en a un, sinon
 * sur le panneau lui-même — jamais d'office sur le premier bouton : dans nos
 * feuilles, c'est la zone de fond, et Entrée refermait ce qu'on venait d'ouvrir.
 */
/**
 * Les fenêtres ouvertes, la dernière au-dessus : elle seule tient le clavier.
 *
 * Une suite dépliée ne cache pas la table au lecteur d'écran, qui peut donc ouvrir
 * le menu par-dessus : il se faisait reprendre le focus à chaque Tab, et Échap
 * fermait les deux.
 */
const opened: object[] = [];

export function useModal<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const previous = document.activeElement as HTMLElement | null;

    /** Ce qui peut recevoir le focus, dans l'ordre du document. */
    const focusables = (): HTMLElement[] =>
      [
        ...panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0);

    const chosen = panel.querySelector<HTMLElement>('[data-autofocus]');
    if (chosen) chosen.focus();
    else {
      panel.tabIndex = -1;
      panel.focus();
    }

    const self = {};
    opened.push(self);

    const onKeyDown = (event: KeyboardEvent) => {
      if (opened[opened.length - 1] !== self) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const edge = event.shiftKey ? items[0] : items[items.length - 1];
      // Seulement au bord : partout ailleurs, la tabulation native fait très
      // bien son travail, et la lui reprendre casserait l'ordre du document.
      const at = document.activeElement;
      if (at === edge || !panel.contains(at) || (at === panel && event.shiftKey)) {
        event.preventDefault();
        (event.shiftKey ? items[items.length - 1] : items[0]).focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      opened.splice(opened.indexOf(self), 1);
      // `isConnected` : après une navigation, l'élément d'où l'on venait n'est
      // plus dans le document et lui rendre le focus ne ferait rien de bon.
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return ref;
}
