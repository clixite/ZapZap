import { useEffect } from 'react';

/**
 * Le titre de la page : l'écran, puis l'application.
 *
 * C'est ce que lit un lecteur d'écran en arrivant, et ce que montre un onglet
 * resté derrière : « À vous de jouer » s'y voit sans revenir à la table.
 *
 * Vide à l'accueil, qui est l'application elle-même. `null` pour une page
 * ouverte par-dessus une autre : dessous, la partie continue et garde son titre.
 */
export function useTitle(name: string | null): void {
  useEffect(() => {
    if (name === null) return;
    document.title = name ? `${name} — ZapZap` : 'ZapZap';
  }, [name]);
}
