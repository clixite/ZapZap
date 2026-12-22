import type { KeyboardEvent } from 'react';

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Passer d'un élément à l'autre avec les flèches, dans un groupe qui n'a qu'un
 * arrêt de tabulation.
 *
 * Une main de dix cartes demandait dix appuis sur Tab avant « Défausser », et un
 * choix de langue treize. Tab saute maintenant le groupe entier ; les flèches le
 * parcourent, Début et Fin vont aux bouts.
 *
 * Rend l'élément qui vient de recevoir le focus, ou `null` si la touche n'est
 * pas pour nous.
 */
export function walk(event: KeyboardEvent<HTMLElement>, selector: string, wrap = false): HTMLElement | null {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const at = items.indexOf((event.target as HTMLElement).closest<HTMLElement>(selector)!);
  let to: number;
  if (event.key === 'Home') to = 0;
  else if (event.key === 'End') to = items.length - 1;
  else if (event.key in STEPS) to = at < 0 ? 0 : at + STEPS[event.key];
  else return null;

  const target = items[wrap ? (to + items.length) % items.length : Math.max(0, Math.min(to, items.length - 1))];
  if (!target) return null;
  // Les flèches font défiler la page : ici, elles choisissent.
  event.preventDefault();
  target.focus();
  return target;
}

/**
 * Les boutons radio : se déplacer, c'est choisir — comme ceux du navigateur.
 *
 * À poser sur le groupe, avec `tabIndex={-1}` : il écoute, Tab ne s'y arrête pas.
 */
export function walkRadios(event: KeyboardEvent<HTMLElement>): void {
  walk(event, '[role="radio"]', true)?.click();
}
