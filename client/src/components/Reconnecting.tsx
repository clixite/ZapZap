import { useTitle } from '../hooks/useTitle';
import { useT } from '../i18n';
import { IconBolt } from './icons';

/**
 * L'attente d'un serveur qui ne répond pas.
 *
 * Ce n'est pas une page d'erreur : rien n'est perdu et il n'y a rien à faire.
 * L'écran le dit, l'application réessaie seule, et le bouton n'est là que pour
 * celui qui sait que son réseau vient de revenir.
 */
export function Reconnecting({ title, detail, onRetry }: { title: string; detail: string; onRetry: () => void }) {
  const t = useT();
  useTitle(title);
  return (
    <div className="zz-safe mx-auto flex min-h-full w-full max-w-sm flex-col items-center justify-center gap-4 pb-10 text-center">
      <IconBolt size={36} className="animate-pulse text-volt-300" />
      <div role="status" className="flex flex-col gap-2">
        <h1 className="font-display text-xl font-bold">{title}</h1>
        <p className="text-sm text-paper-300">{detail}</p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="mt-2 min-h-11 rounded-xl border border-storm-600 px-5 py-3 text-sm font-medium text-paper-100 transition-transform active:scale-[0.99]"
      >
        {t.session.retry}
      </button>
    </div>
  );
}
