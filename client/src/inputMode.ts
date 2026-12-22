/**
 * Le dernier geste venait-il du doigt ou du clavier ?
 *
 * Écrit sur la racine du document, pour la feuille de style : le focus déplacé
 * par le jeu ne se cerne que pour qui joue au clavier.
 */
export function watchInput(): void {
  const note = (input: 'pointer' | 'keys') => () => {
    document.documentElement.dataset.input = input;
  };
  addEventListener('pointerdown', note('pointer'), true);
  addEventListener('keydown', note('keys'), true);
}
