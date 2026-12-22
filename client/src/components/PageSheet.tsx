import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { GameView } from '@zapzap/shared';
import { useModal } from '../hooks/useModal';
import { useT } from '../i18n';
import { SheetVoice } from './Narrator';

// À la demande : ni les règles ni le profil n'ont à alourdir l'arrivée à table.
const Rules = lazy(() => import('../screens/Rules').then((m) => ({ default: m.Rules })));
const Profile = lazy(() => import('../screens/Profile').then((m) => ({ default: m.Profile })));

export type SheetPage = 'regles' | 'profil';

/**
 * Une page consultée par-dessus la table ou le salon, sans les quitter.
 *
 * Les règles et le profil étaient des liens vers d'autres écrans, dont le
 * retour menait à l'accueil : vérifier un point de règle en pleine manche
 * faisait perdre la table, et le tour se jouait pendant qu'on la cherchait.
 * L'écran du dessous reste monté — il continue de recevoir la partie.
 *
 * L'ouverture passe par l'historique, pour que le geste retour du téléphone
 * referme la feuille au lieu de quitter la partie. L'état local fait foi : après
 * un rechargement, l'entrée d'historique est encore marquée mais rien ne s'ouvre
 * tout seul.
 */
export function usePageSheet(onClosed?: () => void): { page: SheetPage | null; open: (page: SheetPage) => void } {
  const navigate = useNavigate();
  const location = useLocation();
  const [sheet, setSheet] = useState<{ page: SheetPage; mark: number } | null>(null);
  /** La marque de cette feuille est arrivée dans l'historique : la perdre, c'est revenir en arrière. */
  const landed = useRef(false);
  const marked = (location.state as { feuille?: number } | null)?.feuille;

  useEffect(() => {
    if (!sheet) return;
    // L'adresse suit d'un rendu : tant qu'elle n'y est pas, rien n'est fermé.
    if (marked === sheet.mark) landed.current = true;
    if (marked === sheet.mark || !landed.current) return;
    landed.current = false;
    setSheet(null);
    onClosed?.();
    // Le rappel est lu au moment de la fermeture : seul l'historique la décide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marked, sheet]);

  const open = (page: SheetPage) => {
    // Une marque par ouverture : l'historique garde celles d'avant un rechargement.
    const mark = Date.now();
    landed.current = false;
    setSheet({ page, mark });
    navigate(location.pathname + location.search, { state: { feuille: mark } });
  };

  return { page: sheet?.page ?? null, open };
}

export function PageSheet({ page, view }: { page: SheetPage; view: GameView }) {
  const t = useT();
  const navigate = useNavigate();
  const close = useCallback(() => void navigate(-1), [navigate]);
  const panel = useModal<HTMLDivElement>(close);

  const seat = view.players.find((p) => p.id === view.you);
  const myTurn = view.phase === 'playing' && !seat?.away && view.round?.currentSeat === seat?.seat;

  return (
    <div
      ref={panel}
      className="zz-scroll fixed inset-0 z-50 overflow-y-auto bg-storm-900"
      role="dialog"
      aria-modal="true"
      aria-label={page === 'regles' ? t.rules.title : t.profile.title}
    >
      <Suspense fallback={null}>
        {page === 'regles' ? (
          <Rules table={view} back={<BackButton view={view} onClick={close} myTurn={myTurn} />} />
        ) : (
          <Profile back={<BackButton view={view} onClick={close} myTurn={myTurn} />} />
        )}
      </Suspense>
      <SheetVoice />
    </div>
  );
}

/** Le retour, collé en haut : une page de règles se lit en défilant. */
function BackButton({ view, onClick, myTurn }: { view: GameView; onClick: () => void; myTurn: boolean }) {
  const t = useT();
  return (
    <div className="sticky top-0 z-10 -mx-5 -mt-5 -mb-4 flex items-center justify-between gap-3 bg-storm-900 px-5 pt-[max(0.25rem,env(safe-area-inset-top))] pb-1">
      <button
        type="button"
        onClick={onClick}
        className="inline-flex min-h-11 items-center text-sm font-medium text-volt-300 underline underline-offset-4"
      >
        {view.phase === 'lobby' ? t.parcours.backToLobby : t.parcours.backToTable}
      </button>
      {/*
        La table ne s'est pas arrêtée : lire les règles ne doit pas coûter son
        tour. Pour l'œil seulement : la voix du jeu le dit déjà, en mieux.
      */}
      {myTurn && (
        <span className="rounded-full bg-flash-400 px-3 py-1 text-xs font-bold text-storm-950">{t.home.yourTurn}</span>
      )}
    </div>
  );
}
