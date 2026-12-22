import type { ExpulsionNotice } from '@zapzap/shared';
import { markExpulsionSeen } from '../expulsions';
import { useT } from '../i18n';
import { shownPseudo } from '../shownNames';

/**
 * « Votre partie n'est plus là, voici pourquoi. »
 *
 * L'exclu rouvre l'application sur l'accueil bien plus souvent que sur sa table,
 * et sa partie y a simplement disparu de la liste.
 */
export function Expulsions({ notices, onSeen }: { notices: ExpulsionNotice[]; onSeen: (code: string) => void }) {
  const t = useT();
  return notices.map(({ code, pseudo, deleted, hidden }) => (
    <section
      key={code}
      className="flex items-center gap-3 rounded-2xl border border-flash-400/40 bg-storm-800/80 p-3"
    >
      {/* La phrase seule, sans la croix : elle arrive après l'écran, et doit s'entendre. */}
      <p role="alert" className="min-w-0 flex-1 text-sm">
        {pseudo === null ? t.home.expelled(code) : t.home.endedByExpulsion(code, shownPseudo({ pseudo, deleted, hidden }))}
      </p>
      <button
        type="button"
        onClick={() => {
          markExpulsionSeen(code);
          onSeen(code);
        }}
        aria-label={t.passed.close}
        className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center text-lg text-paper-300"
      >
        ×
      </button>
    </section>
  ));
}
