import { create } from 'zustand';

/**
 * Ce que l'application dit à voix haute, d'où que cela vienne.
 *
 * Un lecteur d'écran n'annonce que ce qui **change dans une zone qu'il connaît
 * déjà** : une région insérée avec son texte passe souvent inaperçue. Les zones
 * vivent donc une fois pour toutes à la racine (`Narrator`), et les écrans y
 * déposent une phrase.
 *
 * Chaque phrase est une ligne nouvelle, et non un texte remplacé : deux fois la
 * même se dit deux fois, et la suivante n'efface pas celle qu'on écoute.
 */
export interface Line {
  id: number;
  text: string;
  /** Coupe la parole : réservé à ce qui n'attend pas. */
  urgent: boolean;
}

/** Le temps de la lire, puis elle disparaît : personne ne doit la retrouver en explorant. */
const KEPT_MS = 15_000;
let count = 0;

export const useNarrator = create<{ lines: Line[] }>(() => ({ lines: [] }));

export function say(text: string, urgent = false): void {
  const id = ++count;
  // La coche des confirmations se voit ; lue, elle deviendrait un mot de plus.
  const line = { id, text: text.replace('✓', '').trim(), urgent };
  useNarrator.setState(({ lines }) => ({ lines: [...lines, line] }));
  setTimeout(() => useNarrator.setState(({ lines }) => ({ lines: lines.filter((line) => line.id !== id) })), KEPT_MS);
}
