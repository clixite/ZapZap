import { forwardRef, type ComponentPropsWithoutRef, type MouseEvent } from 'react';

/**
 * Tous les boutons du jeu, au même endroit.
 *
 * Ils étaient réécrits à la main dans chaque écran : quatre hauteurs, trois
 * opacités pour dire « éteint », et la moitié ne s'enfonçait pas sous le doigt.
 *
 * Le ton dit ce que le geste engage :
 *  - `primary` : l'action qu'on attend ici. Une seule par écran ;
 *  - `secondary` : une autre voie. `outline` la même, en retrait ;
 *  - `ask`, puis `danger` : ce qui ne se défait pas se demande en rouge sur
 *    sombre, et se confirme en rouge plein ;
 *  - `quiet` : un chemin de sortie, écrit comme un lien.
 */
type Tone = 'primary' | 'secondary' | 'outline' | 'ask' | 'danger' | 'quiet';
/** `sm` parmi d'autres, `md` partout, `lg` pour ce qui fait avancer la partie, `tile` pour un titre et sa phrase. */
type Size = 'sm' | 'md' | 'lg' | 'tile';

interface Look {
  tone: Tone;
  size?: Size;
  /** La place du bouton dans son écran — marge, largeur —, jamais son aspect. */
  className?: string;
}

const TONES: Record<Tone, string> = {
  primary: 'bg-volt-500 text-storm-950',
  secondary: 'bg-storm-700 text-paper-50',
  outline: 'border border-storm-600 text-paper-100',
  ask: 'bg-storm-800 text-danger',
  danger: 'bg-danger-solid text-white',
  quiet: 'text-paper-300 underline underline-offset-4',
};

const CENTRED = 'inline-flex items-center justify-center gap-2 text-center';
const SIZES: Record<Size, string> = {
  sm: `${CENTRED} min-h-11 rounded-xl px-4 py-3 text-sm`,
  md: `${CENTRED} min-h-12 rounded-xl px-5 py-3 text-base`,
  lg: `${CENTRED} min-h-13 rounded-xl px-5 py-3 text-lg`,
  tile: 'block min-h-13 rounded-2xl px-4 py-4 text-left',
};

/*
 * Occupé, il attend un peu avant de pâlir : la plupart des envois reviennent avant,
 * et le bouton clignotait à chaque coup joué. Seule l'opacité attend, le
 * bouton se relève tout de suite sous le doigt.
 */
const PRESSED = 'transition-transform active:scale-[0.98]';
const OFF =
  'disabled:opacity-40 aria-busy:opacity-40 aria-busy:[transition:scale_var(--time-touch),opacity_var(--time-touch)_var(--time-patience)]';

/** L'aspect seul, pour un lien qui se présente comme un bouton. */
export function buttonClass({ tone, size = 'md', className = '' }: Look): string {
  if (tone === 'quiet') {
    // En petit, dans une ligne déjà pleine : le nom du joueur passe avant « retirer ».
    const text = size === 'sm' ? 'text-xs' : 'text-sm';
    return `inline-flex min-h-11 items-center justify-center px-2 text-center ${text} ${TONES.quiet} ${OFF} ${className}`.trimEnd();
  }
  // Rangée parmi d'autres, une action secondaire n'a pas à parler aussi fort que la principale.
  const weight = size === 'sm' && (tone === 'secondary' || tone === 'outline') ? 'font-medium' : 'font-display font-bold';
  return `${SIZES[size]} ${weight} ${TONES[tone]} ${PRESSED} ${OFF} ${className}`.trimEnd();
}

type ButtonProps = Look & {
  /**
   * Une réponse est en route : le geste est retenu, et rien ne bouge.
   *
   * Pas `disabled`, qui fait lâcher le focus : au clavier, on repartait du haut
   * de la page à chaque envoi.
   */
  busy?: boolean;
} & ComponentPropsWithoutRef<'button'>;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { tone, size, className, busy = false, onClick, type = 'button', ...rest },
  ref,
) {
  // La touche Entrée dans un champ clique elle aussi sur le bouton d'envoi.
  const held = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      onClick={busy ? held : onClick}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      className={buttonClass({ tone, size, className })}
    />
  );
});
