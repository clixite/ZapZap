import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { play } from '../audio';
import { vibrate } from '../haptics';
import { useFocusFollow } from '../hooks/useFocusFollow';
import { useTitle } from '../hooks/useTitle';
import { useT } from '../i18n';
import { Avatar } from '../components/Avatar';
import { Centered } from '../components/Centered';
import { Confetti } from '../components/Confetti';
import { IconShare } from '../components/icons';
import { PlayerSheet, othersAt } from '../components/PlayerSheet';
import { shareResult } from '../shareCard';
import { sharedWinLine } from '../sharedWin';
import { useGame, useGameChannel, useView } from '../store/game';
import { say } from '../store/narrator';

/** Le classement final : gagne qui a le moins de points, à plusieurs si le total est le même. */
export function GameOver() {
  const t = useT();
  const clear = useGame((s) => s.clear);
  const send = useGame((s) => s.send);
  const busy = useGame((s) => s.busy);
  const view = useView();
  const navigate = useNavigate();
  const [shared, setShared] = useState(false);
  const [problem, setProblem] = useState(false);
  /** Le refus de la revanche, et lui seul : le magasin garde aussi celui du dernier coup. */
  const [refused, setRefused] = useState<string | null>(null);

  useGameChannel();
  useTitle(t.gameOver.title);
  // La table a disparu avec son dernier bouton : sans cela, l'écran s'ouvrait en
  // silence, sans dire qui a gagné.
  useFocusFollow(view ? 'end' : null, true);

  // La revanche a basculé la table sur une nouvelle partie : la vue redevient
  // un salon, on suit — que l'on soit l'hôte qui a cliqué ou un invité qui a
  // simplement entendu l'événement.
  useEffect(() => {
    if (view?.phase === 'lobby') navigate(`/salon/${view.code}`, { replace: true });
  }, [view?.phase, view?.code, navigate]);

  const iWon = view?.players.find((p) => p.id === view.you)?.finishRank === 1;

  // La fanfare — une fois, quand le résultat est là.
  const done = view?.phase === 'game-over';
  useEffect(() => {
    if (!done) return;
    play(iWon ? 'victory' : 'defeat');
    // La victoire se sent dans la main : c'est la seule récompense du jeu, et
    // celle dont on se souvient entre deux parties.
    vibrate(iWon ? 'success' : 'failure');
    // Le résultat ne change pas : ne rejouer ni sur re-rendu ni sur revanche.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  if (!view) {
    return (
      <Centered>
        <button type="button" onClick={() => navigate('/')} className="min-h-11 px-2 underline underline-offset-4">
          {t.gameOver.home}
        </button>
      </Centered>
    );
  }

  const standings = [...view.players].sort(
    (a, b) => (a.finishRank ?? 99) - (b.finishRank ?? 99) || a.totalScore - b.totalScore,
  );

  const sharedWin = sharedWinLine(view.players, view.you);

  const share = async () => {
    const outcome = await shareResult(view);
    if (outcome !== 'cancelled') {
      setShared(true);
      say(t.gameOver.shared);
      setTimeout(() => setShared(false), 2000);
    }
  };

  const rematch = async () => {
    setRefused(null);
    if (!(await send('room:rematch'))) setRefused(useGame.getState().error);
  };

  return (
    <div className="zz-safe mx-auto flex min-h-full w-full max-w-md flex-col gap-5 pb-8">
      {iWon && <Confetti />}
      <header className="text-center">
        <h1 className="zz-zap font-display text-3xl font-bold">
          {!iWon ? t.gameOver.title : sharedWin ? t.gameOver.sharedWin : t.gameOver.youWin}
        </h1>
        {/* Une phrase à part, et non le titre : à quatre noms longs, elle passe à la ligne sans l'écraser. */}
        {sharedWin && <p className="mt-2 font-medium text-balance wrap-anywhere">{sharedWin}</p>}
        <p className="mt-1 text-sm text-paper-300">
          {t.gameOver.roundsPlayed(view.roundIndex + 1)}
        </p>
      </header>

      <ol className="flex flex-col gap-2">
        {standings.map((player, i) => (
          <li
            key={player.id}
            className={`flex items-center gap-3 rounded-xl px-4 py-3 ${
              player.finishRank === 1 ? 'bg-flash-400/20' : 'bg-storm-800'
            }`}
          >
            <span className="w-6 shrink-0 text-center font-display text-lg font-bold text-paper-300">
              {player.finishRank ?? i + 1}
            </span>
            <Avatar emoji={player.avatar} photo={player.photo} size={30} />
            {/* Le sort du joueur se dit sous son nom : à côté du score, il ne laissait que trois lettres au nom. */}
            <span className="min-w-0 flex-1">
              <span className="block truncate">
                {player.pseudo}
                {player.id === view.you && <span className="ml-1 text-xs text-paper-300">{t.gameOver.you}</span>}
              </span>
              {(player.expelled || player.eliminated) && (
                <span className="block text-xs text-paper-300">
                  {player.expelled ? t.gameOver.expelled : t.gameOver.out}
                </span>
              )}
            </span>
            <span className="shrink-0 text-sm tabular-nums text-paper-300">
              {t.gameOver.points(player.totalScore)}
            </span>
          </li>
        ))}
      </ol>

      <button
        type="button"
        onClick={() => void share()}
        className="flex items-center justify-center gap-2 rounded-xl bg-storm-700 py-3 font-display font-bold"
      >
        <IconShare size={20} />
        {shared ? t.gameOver.shared : t.gameOver.share}
      </button>

      <div className="mt-auto flex flex-col gap-2">
        {refused && (
          <p role="alert" className="rounded-xl bg-danger/20 px-4 py-2 text-sm text-paper-50">
            {refused}
          </p>
        )}
        {/*
          À tout le monde, pas au seul hôte : c'est lui qui ferme son onglet en
          premier, et les autres restaient alors sans aucun moyen de rejouer
          ensemble. Le serveur garantit qu'il n'en sort qu'une seule table.
        */}
        <button
          type="button"
          onClick={() => void rematch()}
          disabled={busy}
          /*
            Une seule action pleine, et c'est celle qu'on veut faire.

            Les deux boutons étaient pleins — ambre pour la revanche, cyan pour
            l'accueil — donc l'écran finissait sur deux actions principales et
            aucune. L'ambre est en plus la couleur de l'annonce partout ailleurs
            dans le jeu ; l'employer pour rejouer désaccordait le seul code
            couleur que le joueur ait appris pendant la partie.

            La revanche prend l'accent, le retour à l'accueil devient une sortie
            discrète — ce qu'il est.
          */
          className="rounded-xl bg-volt-500 py-3.5 font-display text-lg font-bold text-storm-950 disabled:opacity-50"
        >
          {t.gameOver.rematch}
        </button>
        <button
          type="button"
          onClick={() => {
            clear();
            navigate('/');
          }}
          className="rounded-xl bg-storm-700 py-3.5 font-display text-lg font-bold text-paper-100"
        >
          {t.gameOver.home}
        </button>
        {/* Une seule ligne, tout en bas : le podium reste au vainqueur. */}
        {othersAt(view).length > 0 && (
          <button
            type="button"
            onClick={() => setProblem(true)}
            className="min-h-11 text-xs text-paper-300 underline underline-offset-4"
          >
            {t.parcours.problem}
          </button>
        )}
      </div>
      {problem && <PlayerSheet view={view} onClose={() => setProblem(false)} />}
    </div>
  );
}
