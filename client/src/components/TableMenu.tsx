import { useEffect, useRef, useState } from 'react';
import type { GameView } from '@zapzap/shared';
import { useT } from '../i18n';
import { BottomSheet, SheetRow } from './BottomSheet';
import { PageSheet, usePageSheet, type SheetPage } from './PageSheet';
import { PlayerSheet, othersAt } from './PlayerSheet';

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
  const [problem, setProblem] = useState(false);
  if (problem) return <PlayerSheet view={props.view} onClose={props.onClose} />;
  if (sheet.page) return <PageSheet page={sheet.page} view={props.view} />;
  return <MenuPanel {...props} onOpen={sheet.open} onProblem={() => setProblem(true)} />;
}

function MenuPanel({
  view,
  onClose,
  onPause,
  onMenu,
  onQuit,
  onOpen,
  onProblem,
}: TableMenuProps & { onOpen: (page: SheetPage) => void; onProblem: () => void }) {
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
  const me = view.players.find((p) => p.id === view.you);
  const away = me?.away ?? false;
  const inGame = view.phase !== 'lobby' && view.phase !== 'game-over';

  return (
    <BottomSheet label={t.table.menu} onClose={onClose}>
      <button
        type="button"
        onClick={onClose}
        className="mb-2 w-full rounded-xl bg-volt-500 py-3 font-display text-base font-bold text-storm-950"
      >
        {t.menu.resume}
      </button>

      {inGame && (
        <SheetRow
          onClick={() => void onPause(!away)}
          title={away ? t.menu.unpause : t.menu.pause}
          detail={away ? t.menu.unpauseDetail : t.menu.pauseDetail}
        />
      )}

      <SheetRow
        onClick={() => void onMenu()}
        title={t.menu.mainMenu}
        detail={inGame ? t.menu.mainMenuInGame : t.menu.mainMenuLobby}
      />

      {/* Un titre suffit à ces trois-là : à 320 px, le départ définitif passait sous le pli. */}
      <div className="grid grid-cols-2 gap-2">
        <SheetRow onClick={() => onOpen('regles')} title={t.menu.rules} />
        <SheetRow onClick={() => onOpen('profil')} title={t.menu.profile} />
      </div>
      {othersAt(view).length > 0 && <SheetRow onClick={onProblem} title={t.parcours.problem} />}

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
    </BottomSheet>
  );
}
