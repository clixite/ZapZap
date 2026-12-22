import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ELIMINATION_SCORE, type GameView } from '@zapzap/shared';
import { useT } from '../i18n';
import { useGame } from '../store/game';
import { FirstTimeTutorial, tutorialSeen } from './FirstTimeTutorial';
import { IconBack } from './icons';
import { TableMenu } from './TableMenu';

/** Les deux coins du tapis, et ce qui le couvre : le tutoriel et le menu. */
export function FeltOverlays({ view }: { view: GameView }) {
  const t = useT();
  const navigate = useNavigate();
  const send = useGame((s) => s.send);
  const setError = useGame((s) => s.setError);
  const [showMenu, setShowMenu] = useState(false);
  /*
   * Le tutoriel s'ouvre tout seul à la toute première partie.
   *
   * ZapZap ne ressemble à aucun jeu que le joueur connaît déjà : lâché sur le
   * tapis sans rien savoir, il défausse au hasard et croit que le jeu ne veut
   * rien dire. On ne le montre qu'une fois par appareil — celui qui connaît le
   * jeu ne doit pas avoir à le subir — et il se ferme d'un geste.
   */
  const [showTutorial, setShowTutorial] = useState(() => !tutorialSeen());
  const me = view.players.find((p) => p.id === view.you) ?? null;

  return (
    <>
      {/*
        Le menu : la porte de sortie, et tout ce qui n'est pas un coup de jeu.

        Décalé sous l'encoche, et douze pixels plus loin. `viewport-fit=cover`
        fait monter la page jusqu'au bord physique de l'écran : sur un iPhone,
        ce bouton — la seule sortie de la table — passait dessous ; ailleurs,
        à quatre pixels du bord, il semblait tomber de l'écran.
      */}
      <div className="absolute top-[var(--zz-edge-top)] left-3 z-20">
        <button
          type="button"
          onClick={() => setShowMenu(true)}
          aria-label={t.table.menu}
          className="flex h-11 w-11 items-center justify-center rounded-xl bg-storm-950/60 text-paper-300"
        >
          <IconBack />
        </button>
      </div>

      {/*
        Mon score, et ce qui me sépare de la sortie.

        Il n'apparaissait nulle part pendant le jeu : on ne le voyait qu'à la
        donne, et seulement quand c'était à soi de donner. Or c'est le chiffre
        qui commande la décision centrale du jeu — annoncer à 5, c'est risquer
        +30. À 60 points le pari est ordinaire ; à 85, il est mortel, et il
        faut le savoir **au moment de le prendre**, pas au décompte.

        En face du menu, dans l'autre coin : deux repères fixes qui encadrent
        le tapis, et rien au milieu où se jouent les cartes.
      */}
      {me && !me.eliminated && view.phase !== 'lobby' && (
        <div
          className="absolute top-[var(--zz-edge-top)] right-3 z-20 flex flex-col items-end"
        >
          {/*
            Lisible, mais pas annoncé.

            Un `role="status"` en aurait fait une région vivante, relue à
            chaque rendu — soit plusieurs fois par tour pour un chiffre qui ne
            bouge qu'une fois par manche. C'est du bruit pour un lecteur
            d'écran, et cela entrait en concurrence avec le bandeau de tour,
            qui est la seule chose qui doive vraiment s'annoncer ici. Le
            libellé porte donc la phrase complète, et on la lit quand on va
            la chercher.
          */}
          <span
            // Un `span` nu n'a pas droit à un libellé : les lecteurs d'écran l'ignorent.
            role="img"
            aria-label={t.table.myScoreSpoken(me.totalScore, ELIMINATION_SCORE - me.totalScore)}
            className={`flex h-11 items-center rounded-xl px-2.5 font-display text-sm font-bold tabular-nums ${
              ELIMINATION_SCORE - me.totalScore <= 15
                ? 'zz-alert bg-danger-solid text-white'
                : ELIMINATION_SCORE - me.totalScore <= 30
                  ? 'bg-storm-950/60 text-flash-300'
                  : 'bg-storm-950/60 text-paper-300'
            }`}
          >
            {t.table.myScore(me.totalScore, ELIMINATION_SCORE)}
          </span>
        </div>
      )}

      {showTutorial && view.phase !== 'game-over' && (
        <FirstTimeTutorial variants={view.variants} onClose={() => setShowTutorial(false)} />
      )}

      {showMenu && (
        <TableMenu
          view={view}
          onClose={() => setShowMenu(false)}
          onPause={async (away) => {
            setShowMenu(false);
            await send('game:away', { away });
          }}
          onMenu={async () => {
            setShowMenu(false);
            // On garde sa place, on la met en pause : la table continue de
            // tourner à son rythme au lieu d'attendre trente secondes par tour.
            if (view.phase !== 'game-over') await send('game:away', { away: true });
            setError(null);
            navigate('/');
          }}
          onQuit={async () => {
            setShowMenu(false);
            // Un départ définitif ne se suppose pas : sans l'accord du
            // serveur, on reste à table et le bandeau dit pourquoi.
            if (!(await send('room:forfeit'))) return;
            setError(null);
            navigate('/');
          }}
        />
      )}
    </>
  );
}
