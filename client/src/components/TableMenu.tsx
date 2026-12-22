import { useEffect, useRef, useState } from 'react';
import type { GameView } from '@zapzap/shared';
import { useModal } from '../hooks/useModal';
import { useT } from '../i18n';
import { PageSheet, usePageSheet, type SheetPage } from './PageSheet';

/**
 * Le menu de la table : tout ce qui n'est pas un coup de jeu.
 *
 * Avant, le coin haut gauche ne proposait qu'une chose — quitter la table —
 * et cette chose ne faisait pas ce qu'elle promettait : partie commencée, elle
 * laissait le joueur assis, marqué absent, joué par le serveur à chaque tour et
 * attendu à la manche suivante. Il n'existait donc **aucun** moyen de dire « je
 * ne reviens pas », ni de revenir au menu principal sans casser la partie des
 * autres.
 *
 * Les trois sorties sont donc distinguées, parce qu'elles ne veulent pas dire
 * la même chose :
 *
 *  - **la pause** — je reste à la table, je m'absente une minute, un robot joue
 *    mes tours. C'est la sortie de loin la plus fréquente : le téléphone sonne,
 *    le bus arrive ;
 *  - **le menu principal** — je vais voir autre chose dans l'application. Ma
 *    place m'attend, en pause, et je la reprends en rouvrant la table ;
 *  - **quitter définitivement** — je sors de cette partie. Elle continue sans
 *    moi, mon score reste au tableau, et personne ne m'attend plus.
 *
 * Le menu porte aussi les règles et le profil : ce sont les deux écrans qu'on
 * veut atteindre depuis une table — vérifier un point de règle en cours de
 * manche, montrer son avatar — et une application en plein écran n'a pas de
 * barre de navigation pour y aller. Ils s'ouvrent **par-dessus** la partie, et
 * leur retour ramène au tapis, pas au menu : on était venu vérifier une chose.
 */

export interface TableMenuProps {
  view: GameView;
  onClose: () => void;
  onPause: (away: boolean) => void | Promise<void>;
  onMenu: () => void | Promise<void>;
  onQuit: () => void | Promise<void>;
}

export function TableMenu(props: TableMenuProps) {
  const sheet = usePageSheet(props.onClose);
  if (sheet.page) return <PageSheet page={sheet.page} view={props.view} />;
  return <MenuPanel {...props} onOpen={sheet.open} />;
}

function MenuPanel({
  view,
  onClose,
  onPause,
  onMenu,
  onQuit,
  onOpen,
}: TableMenuProps & { onOpen: (page: SheetPage) => void }) {
  const t = useT();
  const [confirmQuit, setConfirmQuit] = useState<boolean | null>(null);
  /*
   * La question remplace le bouton qui la pose, et « Annuler » la remplace à son
   * tour : le focus passe à chaque fois au bouton qui défait le geste.
   */
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirmQuit !== null) undo.current?.focus();
  }, [confirmQuit]);
  const panel = useModal<HTMLDivElement>(onClose);
  const me = view.players.find((p) => p.id === view.you);
  const away = me?.away ?? false;
  const inGame = view.phase !== 'lobby' && view.phase !== 'game-over';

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
      aria-label={t.table.menu}
    >
      {/* Toucher à côté referme : c'est le geste attendu d'une feuille. */}
      <button type="button" className="flex-1" aria-label={t.menu.close} onClick={onClose} />

      <div className="zz-fade-up zz-scroll max-h-[85%] overflow-y-auto rounded-t-2xl bg-storm-900 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-storm-600" aria-hidden="true" />

        <button
          type="button"
          onClick={onClose}
          className="mb-2 w-full rounded-xl bg-volt-500 py-3 font-display text-base font-bold text-storm-950"
        >
          {t.menu.resume}
        </button>

        {inGame && (
          <MenuRow
            onClick={() => void onPause(!away)}
            title={away ? t.menu.unpause : t.menu.pause}
            detail={away ? t.menu.unpauseDetail : t.menu.pauseDetail}
          />
        )}

        <MenuRow
          onClick={() => void onMenu()}
          title={t.menu.mainMenu}
          detail={inGame ? t.menu.mainMenuInGame : t.menu.mainMenuLobby}
        />

        <MenuRow onClick={() => onOpen('regles')} title={t.menu.rules} detail={t.menu.rulesDetail} />
        <MenuRow onClick={() => onOpen('profil')} title={t.menu.profile} detail={t.menu.profileDetail} />

        {/*
          Le départ définitif est en dernier, en rouge, et en deux temps : il ne
          se défait pas, et il change la partie de tout le monde.
        */}
        {confirmQuit ? (
          <div className="mt-2 rounded-xl bg-danger/15 p-3">
            <p id="quit-question" className="text-sm text-paper-100">
              {inGame ? t.menu.quitInGame : t.menu.quitLobby}
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => void onQuit()}
                className="min-h-11 flex-1 rounded-lg bg-danger-solid px-3 font-bold text-white"
              >
                {t.menu.quitConfirm}
              </button>
              <button
                ref={undo}
                type="button"
                aria-describedby="quit-question"
                onClick={() => setConfirmQuit(false)}
                className="min-h-11 rounded-lg px-4 text-sm text-paper-300"
              >
                {t.menu.cancel}
              </button>
            </div>
          </div>
        ) : (
          <button
            ref={undo}
            type="button"
            onClick={() => setConfirmQuit(true)}
            className="mt-2 min-h-11 w-full rounded-xl px-4 py-3 text-left text-sm font-medium text-danger"
          >
            {t.menu.quit}
          </button>
        )}
      </div>
    </div>
  );
}

function MenuRow({ onClick, title, detail }: { onClick: () => void; title: string; detail: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-2 w-full rounded-xl bg-storm-800 px-4 py-3 text-left transition-transform active:scale-[0.99]"
    >
      <span className="block text-sm font-bold">{title}</span>
      <span className="mt-0.5 block text-xs text-paper-300">{detail}</span>
    </button>
  );
}
