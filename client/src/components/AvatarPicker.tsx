import { AVATARS } from '@zapzap/shared';
import { walkRadios } from '../walk';

/** Le choix de l'avatar, à l'inscription comme au profil. */
export function AvatarPicker({
  avatar,
  label,
  nameOf,
  onChange,
  className = '',
}: {
  avatar: string;
  label: string;
  nameOf: (avatar: string) => string;
  onChange: (avatar: string) => void;
  className?: string;
}) {
  // Un avatar retiré de la liste n'y coche rien : Tab doit quand même y entrer.
  const stop = AVATARS.find((choice) => choice === avatar) ?? AVATARS[0];
  return (
    <div
      className={`flex flex-wrap gap-2 ${className}`}
      role="radiogroup"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={walkRadios}
    >
      {AVATARS.map((choice) => (
        <button
          key={choice}
          type="button"
          role="radio"
          aria-checked={avatar === choice}
          aria-label={nameOf(choice)}
          tabIndex={choice === stop ? 0 : -1}
          onClick={() => onChange(choice)}
          className={`flex h-11 w-11 items-center justify-center rounded-full text-xl transition-transform ${
            avatar === choice ? 'bg-volt-500 scale-110' : 'bg-storm-800'
          }`}
        >
          {choice}
        </button>
      ))}
    </div>
  );
}
