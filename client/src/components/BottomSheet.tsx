import type { ReactNode } from 'react';
import { useModal } from '../hooks/useModal';
import { useT } from '../i18n';
import { SheetVoice } from './Narrator';

/** Une feuille qui monte du bas de l'écran, par-dessus la table ou le salon. */
export function BottomSheet({
  label,
  closeLabel,
  describedBy,
  onClose,
  children,
}: {
  label: string;
  /** Ce que fait un appui à côté, s'il ne fait pas que fermer. */
  closeLabel?: string;
  describedBy?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const panel = useModal<HTMLDivElement>(onClose);
  return (
    <div
      ref={panel}
      /*
        `fixed` et non `absolute` : le menu était borné au tapis, et la main
        restait touchable sous le voile. Une feuille qui se dit modale doit
        couvrir tout ce qu'elle prétend neutraliser — sans quoi on défausse une
        carte en croyant fermer le menu.
      */
      className="fixed inset-0 z-40 flex flex-col justify-end bg-storm-950/70"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      aria-describedby={describedBy}
    >
      {/* Toucher à côté referme : c'est le geste attendu d'une feuille. */}
      <button type="button" className="flex-1" aria-label={closeLabel ?? t.menu.close} onClick={onClose} />

      <div className="zz-fade-up zz-scroll max-h-[85%] overflow-y-auto rounded-t-2xl bg-storm-900 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-storm-600" aria-hidden="true" />
        {children}
      </div>
      <SheetVoice />
    </div>
  );
}

/** Une ligne de feuille : ce qu'on fait, et au besoin ce que cela change. */
export function SheetRow({ onClick, title, detail, disabled }: {
  onClick: () => void;
  title: string;
  detail?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`mt-2 min-h-11 w-full rounded-xl bg-storm-800 px-4 text-left transition-transform active:scale-[0.99] ${
        detail ? 'py-3' : 'py-2'
      }`}
    >
      <span className="block text-sm font-bold">{title}</span>
      {detail && <span className="mt-0.5 block text-xs text-paper-300">{detail}</span>}
    </button>
  );
}
