import type { ReactNode } from 'react';

/** Un écran qui n'a rien à montrer encore : une phrase, ou une porte de sortie, au milieu. */
export function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center text-paper-300">
      {children}
    </div>
  );
}
