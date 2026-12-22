/** Le bouton touché vient de disparaître : le focus passe à ce qui le remplace, qui se lit alors. */
export const focusOnce = (node: HTMLElement | null) => node?.focus();
