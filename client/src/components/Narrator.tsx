import { useEffect, useState } from 'react';
import { takeVoice, useNarrator } from '../store/narrator';

/**
 * La voix de l'application, invisible : voir `store/narrator.ts`.
 *
 * Deux zones, toujours là, vides la plupart du temps. L'une attend son tour,
 * l'autre coupe la parole.
 */
export function Narrator() {
  return <Zones />;
}

/**
 * La même, dans une feuille modale : elle parle à la place de la racine.
 *
 * Tant qu'une feuille `aria-modal` est ouverte, Safari ne dit plus rien de ce qui
 * est derrière (https://bugs.webkit.org/show_bug.cgi?id=276553), et les autres
 * le disent encore. Une phrase n'est donc que d'un côté : devant.
 */
export function SheetVoice() {
  const [sheet] = useState(() => Symbol('feuille'));
  useEffect(() => takeVoice(sheet), [sheet]);
  return <Zones sheet={sheet} />;
}

function Zones({ sheet }: { sheet?: symbol }) {
  const lines = useNarrator((s) => s.lines);
  return (
    <>
      {[false, true].map((urgent) => (
        <div key={String(urgent)} aria-live={urgent ? 'assertive' : 'polite'} data-voice className="sr-only">
          {lines
            .filter((line) => line.urgent === urgent && line.sheet === sheet)
            .map((line) => (
              <p key={line.id}>{line.text}</p>
            ))}
        </div>
      ))}
    </>
  );
}
