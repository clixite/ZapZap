import { useNarrator } from '../store/narrator';

/**
 * La voix de l'application, invisible : voir `store/narrator.ts`.
 *
 * Deux zones, toujours là, vides la plupart du temps. L'une attend son tour,
 * l'autre coupe la parole.
 */
export function Narrator() {
  const lines = useNarrator((s) => s.lines);
  return (
    <>
      {[false, true].map((urgent) => (
        <div key={String(urgent)} aria-live={urgent ? 'assertive' : 'polite'} data-voice className="sr-only">
          {lines
            .filter((line) => line.urgent === urgent)
            .map((line) => (
              <p key={line.id}>{line.text}</p>
            ))}
        </div>
      ))}
    </>
  );
}
