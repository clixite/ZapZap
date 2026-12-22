/**
 * Le mouvement, lu dans la feuille de style.
 *
 * Les cartes volent par `element.animate`, qui ne comprend pas `var(--…)`. Les
 * durées et le repos s'écrivaient donc deux fois, ici et en CSS, et les deux
 * avaient fini par différer. `styles/index.css` décide, on lui demande.
 */
const read = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Une des durées du jeu, en millièmes de seconde. */
export function timeOf(name: 'touch' | 'quick' | 'enter' | 'strong'): number {
  const value = read(`--time-${name}`);
  // Illisible, elle vaut zéro : la carte est à sa place, sans voler.
  return parseFloat(value) * (value.endsWith('ms') ? 1 : 1000) || 0;
}

export const curveOf = (name: 'travel'): string => read(`--ease-${name}`) || 'linear';

/** Le joueur a demandé moins de mouvement. */
export const still = (): boolean => read('--motion') === 'none';
