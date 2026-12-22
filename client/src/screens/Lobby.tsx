import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MAX_PLAYERS, MIN_PLAYERS, isBotId, type ZapVariants } from '@zapzap/shared';
import { Avatar } from '../components/Avatar';
import { FirstTimeTutorial, tutorialSeen } from '../components/FirstTimeTutorial';
import { DeadInvite } from '../components/DeadInvite';
import { InviteButtons } from '../components/InviteButtons';
import { PageSheet, usePageSheet } from '../components/PageSheet';
import { PlayerSheet, othersAt } from '../components/PlayerSheet';
import { IconBolt, IconMore } from '../components/icons';
import { useLobbyVoice } from '../hooks/useNarration';
import { useTitle } from '../hooks/useTitle';
import { useT } from '../i18n';
import { useInviteStatus } from '../invite';
import { request } from '../socket';
import { useGame, useGameChannel, useView } from '../store/game';
import { useSession } from '../store/session';
import { rulesSummary } from '../tableRules';
import { walkRadios } from '../walk';

/**
 * Le salon.
 *
 * Deux choses à y faire : réunir du monde, et se mettre d'accord sur les
 * règles. Les réglages sont présentés comme des questions plutôt que comme des
 * options — « suite de deux cartes ? » se comprend sans avoir lu le règlement,
 * « minRun = 2 » non.
 */
export function Lobby() {
  const t = useT();
  const { code } = useParams<{ code: string }>();
  useTitle(t.spoken.lobby(code ?? ''));
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const error = useGame((s) => s.error);
  const busy = useGame((s) => s.busy);
  const send = useGame((s) => s.send);
  const setError = useGame((s) => s.setError);
  const join = useGame((s) => s.join);
  const denied = useGame((s) => s.denied);
  const view = useView();
  const user = useSession((s) => s.user);
  const connected = useSession((s) => s.connected);
  /** Le coup d'envoi avec robots prend trois demandes : le bouton ne change pas de sens entre-temps. */
  const [starting, setStarting] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [novice, setNovice] = useState(() => !tutorialSeen());
  const [showTutorial, setShowTutorial] = useState(false);
  const sheet = usePageSheet();
  /** Le joueur dont on a touché les trois points : le masquer, le signaler. */
  const [about, setAbout] = useState<string | null>(null);

  useGameChannel();
  useLobbyVoice();

  /*
   * On demande la table que l'URL nomme — pas « une » table.
   *
   * La condition portait sur `!view` : tant qu'une vue était en mémoire, on ne
   * redemandait rien. Depuis une table ouverte, aller sur le salon d'une autre
   * partie affichait donc l'ancienne, indéfiniment. On attend toujours la
   * connexion (sinon le premier chargement d'un lien d'invitation part dans le
   * vide sans jamais réessayer), et on ne redemande pas sa place là où on vient
   * d'être retiré.
   */
  useEffect(() => {
    if (connected && code && view?.code !== code && denied !== code) void join(code);
  }, [connected, code, view?.code, join, denied]);

  // Exclu, ou table close : on ne reste pas sur un écran vide à se demander.
  useEffect(() => {
    if (denied === code) navigate('/', { replace: true });
  }, [denied, code, navigate]);

  useEffect(() => {
    if (view && view.phase !== 'lobby') navigate(`/table/${view.code}`, { replace: true });
  }, [view?.phase, view?.code, navigate, view]);

  /*
   * Une table ouverte à tous où personne n'est encore venu.
   *
   * C'est l'état du salon qui décide, pas le paramètre d'URL : retoucher
   * « Jouer maintenant » depuis l'accueil ramène à cette même table sans que
   * le serveur la dise nouvelle, et l'annonce serait perdue. Elle s'efface
   * d'elle-même dès qu'un humain s'assoit.
   */
  const searching =
    view?.hostId === view?.you &&
    view?.visibility === 'public' &&
    view.players.filter((p) => !isBotId(p.id)).length === 1;

  /*
   * Renoncer à une partie rapide que personne n'a rejointe, c'est la fermer.
   *
   * Revenir à l'accueil garde d'ordinaire le siège : on y a des amis qui
   * arrivent. Ici il n'y a que des inconnus à venir, et la table resterait
   * proposée à tous — le suivant s'assoirait face à un hôte reparti lire
   * l'accueil. Au démontage plutôt que sur le lien « Menu principal », parce
   * qu'on repart aussi avec le geste retour du téléphone.
   */
  const abandoned = useRef<string | null>(null);
  useEffect(() => {
    abandoned.current = view && searching && params.has('rapide') ? view.code : null;
  });
  useEffect(
    () => () => {
      if (abandoned.current && location.pathname === '/') void request('room:leave', { code: abandoned.current });
    },
    [],
  );

  if (!view || !user) {
    // `?rapide=1` : l'accueil sait déjà que personne n'attendait. On l'annonce
    // sans attendre la vue du salon, qui le confirmera.
    const waiting = params.has('rapide') ? t.parcours.searching : t.lobby.connecting;
    if (error && code) return <Refused code={code} reason={error} onRetry={() => void join(code)} />;
    return <div className="flex h-full items-center justify-center px-6 text-center text-paper-300">{waiting}</div>;
  }

  const isHost = view.hostId === view.you;
  const others = othersAt(view);
  const enough = view.players.length >= MIN_PLAYERS;
  const alone = searching && view.players.length === 1;

  const rulesLine = rulesSummary(t, view).join(' · ');

  /*
   * Commencer sans attendre — mais seulement si le joueur le décide.
   *
   * La table reste publique pendant qu'on installe les robots : si quelqu'un
   * s'assoit à ce moment-là, il joue aussi. Un refus laisse le salon tel quel,
   * avec son message, et « Commencer » prend le relais.
   */
  const startWithBots = async () => {
    setStarting(true);
    for (let i = 0; i < 2; i++) {
      if (!(await send('room:addBot'))) return setStarting(false);
    }
    await send('game:start');
    setStarting(false);
  };

  const leave = async () => {
    await send('room:leave');
    setError(null);
    navigate('/');
  };

  const setVariants = (patch: Partial<ZapVariants>) =>
    void send('room:setVariants', { variants: { ...view.variants, ...patch } });

  return (
    <div className="flex h-full flex-col">
      <h1 className="sr-only">{t.spoken.lobby(view.code)}</h1>
      <div className="zz-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="zz-safe mx-auto flex w-full max-w-md flex-col gap-5 pb-6">
          {/*
            Le retour au menu ne dépend d'aucun état : c'est la première chose qu'on
            cherche quand on ne sait plus où l'on est.
          */}
          <div className="-mb-2 flex items-center justify-between">
            <Link
              to="/"
              className="flex min-h-11 items-center rounded-xl px-2 text-sm text-paper-300 underline underline-offset-4"
            >
              {t.lobby.mainMenu}
            </Link>
            <button
              type="button"
              onClick={() => sheet.open('profil')}
              className="flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm text-paper-300"
            >
              <Avatar emoji={user.avatar} photo={user.photo} size={24} />
              <span className="underline underline-offset-4">{t.lobby.profile}</span>
            </button>
          </div>

          {/*
            L'invitation en premier, et expliquée.

            Un code seul ne dit pas ce qu'on doit en faire. La consigne tient en une
            phrase — « envoyez ce code, ils l'entrent à l'accueil » — et elle
            transforme un nombre affiché en une action à faire.

            Sauf pour qui voulait « jouer maintenant » : il n'a personne à inviter,
            et lui répondre « Invitez vos amis » passe à côté de ce qu'il a demandé.
            On lui dit d'abord où en est sa recherche ; le code reste, en second.
          */}
          {searching ? (
            <header className="rounded-2xl bg-storm-900/70 px-4 py-4 text-center">
              <p className="flex items-center justify-center gap-2 font-display text-xl font-bold text-volt-300" role="status">
                <IconBolt size={20} className="shrink-0 animate-pulse" />
                {t.parcours.searching}
              </p>
              <p className="mt-1 text-sm text-balance text-paper-100">{t.parcours.searchingDetail}</p>
              <p className="mt-4 text-xs text-paper-300">
                {t.parcours.orInvite}{' '}
                <span className="ml-1 font-display text-lg font-bold tracking-[0.2em] text-volt-300">{view.code}</span>
              </p>
              <div className="mt-2">
                <InviteButtons code={view.code} />
              </div>
            </header>
          ) : (
            <header className="rounded-2xl bg-storm-900/70 px-4 py-4 text-center">
              <p className="text-sm font-medium text-paper-100">{t.lobby.inviteTitle}</p>
              <p className="mt-0.5 text-xs text-paper-300">{t.lobby.inviteDetail}</p>
              <p className="mt-2 font-display text-5xl font-bold tracking-[0.2em] text-volt-300">{view.code}</p>
              <div className="mt-3">
                <InviteButtons code={view.code} />
              </div>
            </header>
          )}

          {!isHost && (
            <p className="rounded-xl bg-storm-800 px-4 py-3 text-center text-sm text-paper-300">
              {t.lobby.hostRuns(view.players.find((p) => p.id === view.hostId)?.pseudo ?? t.lobby.theHost)}
            </p>
          )}

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-medium tracking-wide text-paper-300 uppercase">
              {t.lobby.players(view.players.length, MAX_PLAYERS)}
            </h2>
            <ul className="flex flex-col gap-2">
              {view.players.map((player) => (
                <li key={player.id} className="flex items-center gap-3 rounded-xl bg-storm-800 px-4 py-2.5">
                  <Avatar emoji={player.avatar} photo={player.photo} size={30} />
                  <span className="min-w-0 flex-1 truncate">
                    {player.pseudo}
                    {player.id === view.hostId && <span className="ml-1 text-xs text-flash-300">{t.lobby.host}</span>}
                    {player.id === view.you && <span className="ml-1 text-xs text-paper-300">{t.lobby.you}</span>}
                  </span>
                  {isHost && player.id !== view.you && (
                    <button
                      type="button"
                      onClick={() =>
                        void send(isBotId(player.id) ? 'room:removeBot' : 'room:kick', { playerId: player.id })
                      }
                      aria-label={t.lobby.removeNamed(player.pseudo)}
                      className="-my-2.5 flex h-11 shrink-0 items-center px-3 text-xs text-paper-300 underline underline-offset-2"
                    >
                      {t.lobby.remove}
                    </button>
                  )}
                  {others.includes(player) ? (
                    <button
                      type="button"
                      onClick={() => setAbout(player.id)}
                      aria-label={t.parcours.aboutPlayer(player.pseudo)}
                      className={`-my-2.5 -mr-3 flex h-11 w-11 shrink-0 items-center justify-center text-paper-300 ${
                        isHost ? '-ml-3' : ''
                      }`}
                    >
                      <IconMore />
                    </button>
                  ) : (
                    // Un robot n'a pas ce bouton, mais son « retirer » s'aligne sur celui des autres.
                    isHost && player.id !== view.you && others.length > 0 && <span className="-mr-3 -ml-3 w-11 shrink-0" />
                  )}
                </li>
              ))}
            </ul>

            {isHost && view.players.length < MAX_PLAYERS && (
              <button
                type="button"
                onClick={() => void send('room:addBot')}
                disabled={busy}
                className="min-h-11 rounded-xl border border-dashed border-storm-500 py-3 text-sm text-paper-300 disabled:opacity-50"
              >
                {t.lobby.addBot}
              </button>
            )}
          </section>

          {/*
            Apprendre en attendant.

            À la table, le tutoriel s'ouvre quand la manche est lancée : entre
            humains, on le lit pendant que le chronomètre tourne et que les
            autres patientent. Le salon est le bon moment, personne n'attend.
            Proposé et non imposé : celui qui est venu inviter ses amis n'a pas
            à fermer quatre écrans d'abord.
          */}
          {novice && (
            <button
              type="button"
              onClick={() => setShowTutorial(true)}
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-volt-500/50 px-4 py-2.5 text-left"
            >
              <span className="min-w-0 flex-1 text-sm text-paper-100">{t.parcours.newHere}</span>
              <span className="shrink-0 text-sm font-medium text-volt-300 underline underline-offset-2">
                {t.tutorial.title}
              </span>
            </button>
          )}

          {/* L'invité ne règle rien, mais il a le droit de savoir à quoi il va jouer. */}
          {!isHost && (
            <section className="flex flex-col gap-2">
              <h2 className="text-xs font-medium tracking-wide text-paper-300 uppercase">{t.lobby.settings}</h2>
              <p className="rounded-xl bg-storm-800 px-4 py-2.5 text-sm text-paper-100">{rulesLine}</p>
              {view.pace === 'async' && <p className="px-1 text-xs text-paper-300">{t.lobby.asyncRule}</p>}
            </section>
          )}

          {isHost && (
            <section className="flex flex-col gap-2">
              {/*
                Les réglages repliés, mais pas muets.

                Sept questions entre l'arrivée et le coup d'envoi, alors que la
                plupart des tables gardent les règles de référence. La ligne dit
                ce qu'on va jouer ; celui qui veut autre chose la touche.
              */}
              <h2 className="text-xs font-medium tracking-wide text-paper-300 uppercase">{t.lobby.settings}</h2>
              <button
                type="button"
                onClick={() => setShowSettings(!showSettings)}
                aria-expanded={showSettings}
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl bg-storm-800 px-4 py-2.5 text-left"
              >
                <span className="min-w-0 flex-1 text-sm text-paper-100">{rulesLine}</span>
                <span className="shrink-0 text-xs font-medium text-volt-300 underline underline-offset-2">
                  {showSettings ? t.parcours.closeRules : t.parcours.editRules}
                </span>
              </button>

              {showSettings && (
                <>
                  <Choice
                    label={t.lobby.whoCanEnter}
                    value={view.visibility}
                    options={[
                      ['private', t.lobby.onCode],
                      ['public', t.lobby.everyone],
                    ]}
                    onChange={(v) => void send('room:setVisibility', { visibility: v })}
                  />
                  <Choice
                    label={t.lobby.pace}
                    note={view.pace === 'async' ? t.lobby.asyncRule : undefined}
                    value={view.pace}
                    options={[
                      ['live', t.lobby.live],
                      ['async', t.lobby.async],
                    ]}
                    onChange={(v) => void send('room:setPace', { pace: v })}
                  />
                  <Choice
                    label={t.lobby.zapAt}
                    value={String(view.variants.zapThreshold)}
                    options={[
                      ['5', t.lobby.points(5)],
                      ['7', t.lobby.points(7)],
                    ]}
                    onChange={(v) => setVariants({ zapThreshold: Number(v) as 5 | 7 })}
                  />
                  <Choice
                    label={t.lobby.runs}
                    value={view.variants.sameSuitRuns ? 'same' : 'any'}
                    options={[
                      ['same', t.lobby.sameSuit],
                      ['any', t.lobby.anySuit],
                    ]}
                    onChange={(v) => setVariants({ sameSuitRuns: v === 'same' })}
                  />
                  <Choice
                    label={t.lobby.minRun}
                    value={String(view.variants.minRun)}
                    options={[
                      ['3', t.lobby.cards(3)],
                      ['2', t.lobby.cards(2)],
                    ]}
                    onChange={(v) => setVariants({ minRun: Number(v) as 2 | 3 })}
                  />
                  <Choice
                    label={t.lobby.pickMiddle}
                    note={view.variants.pickMiddle ? t.felt.anyCard : t.felt.onlyEnds}
                    value={view.variants.pickMiddle ? 'on' : 'off'}
                    options={[
                      ['off', t.lobby.no],
                      ['on', t.lobby.yes],
                    ]}
                    onChange={(v) => setVariants({ pickMiddle: v === 'on' })}
                  />
                  <Choice
                    label={t.lobby.rebound}
                    value={view.variants.rebound ? 'on' : 'off'}
                    options={[
                      ['on', t.lobby.yes],
                      ['off', t.lobby.no],
                    ]}
                    onChange={(v) => setVariants({ rebound: v === 'on' })}
                  />
                  <Choice
                    label={t.lobby.jokers}
                    value={view.variants.jokers ? 'on' : 'off'}
                    options={[
                      ['off', t.lobby.without],
                      ['on', t.lobby.with],
                    ]}
                    onChange={(v) => setVariants({ jokers: v === 'on' })}
                  />
                  {/*
                    La fin de partie n'est plus un choix : dès qu'un joueur dépasse 100,
                    la partie s'arrête pour tout le monde et on en relance une. C'est la
                    règle du jeu, elle est rappelée ici plutôt que proposée.
                  */}
                  <p className="pt-1 text-xs text-paper-300">{t.lobby.endRule}</p>
                </>
              )}
            </section>
          )}

          <button
            type="button"
            onClick={() => void leave()}
            className="min-h-11 py-3 text-sm text-paper-300 underline underline-offset-4"
          >
            {t.lobby.leave}
          </button>
        </div>
      </div>

      {/*
        Le coup d'envoi ne défile pas.

        Il était au bout de la page, après sept réglages : à 375 px de large il
        fallait faire défiler un écran et demi pour trouver le bouton qui lance
        la partie. Il tient maintenant sa propre bande, sous le pouce, quel que
        soit le nombre de joueurs — et le message d'un refus s'affiche juste
        au-dessus, là où l'on vient d'appuyer.
      */}
      <footer className="shrink-0 border-t border-storm-700 bg-storm-950/80 sm:border-transparent sm:bg-transparent sm:pb-6">
        <div className="mx-auto flex w-full max-w-md flex-col gap-2 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {error && (
            <p role="alert" className="rounded-xl bg-danger/20 px-4 py-2 text-sm text-paper-50">
              {error}
            </p>
          )}
          {!isHost ? (
            <p className="flex min-h-11 items-center justify-center text-center text-sm text-paper-300">
              {t.lobby.waitingHost}
            </p>
          ) : alone || starting ? (
            <button
              type="button"
              onClick={() => void startWithBots()}
              disabled={busy || starting}
              className="rounded-xl bg-volt-500 py-3.5 font-display text-lg font-bold text-storm-950 disabled:opacity-40"
            >
              {t.parcours.startWithBots}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void send('game:start')}
              disabled={!enough || busy}
              className="rounded-xl bg-volt-500 py-3.5 font-display text-lg font-bold text-storm-950 disabled:opacity-40"
            >
              {enough ? t.lobby.start : t.lobby.needPlayers(MIN_PLAYERS)}
            </button>
          )}
        </div>
      </footer>

      {sheet.page && <PageSheet page={sheet.page} view={view} />}
      {about && <PlayerSheet view={view} about={about} onClose={() => setAbout(null)} />}

      {showTutorial && (
        <FirstTimeTutorial
          variants={view.variants}
          lastLabel={t.parcours.gotIt}
          onClose={() => {
            setShowTutorial(false);
            setNovice(false);
          }}
        />
      )}
    </div>
  );
}

function Choice<T extends string>({
  label,
  note,
  value,
  options,
  onChange,
}: {
  label: string;
  /** Ce que le réglage choisi entraîne, quand son nom ne suffit pas à le dire. */
  note?: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-storm-800 px-3 py-2">
      {/* Une question se lit en entier : faute de place, elle passe au-dessus des réponses. */}
      <span className="text-sm">{label}</span>
      <div className="ml-auto flex max-w-full gap-1" role="radiogroup" aria-label={label} tabIndex={-1} onKeyDown={walkRadios}>
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={value === key}
            tabIndex={value === key ? 0 : -1}
            onClick={() => onChange(key)}
            className={`min-h-11 min-w-11 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              value === key ? 'bg-volt-500 text-storm-950' : 'bg-storm-700 text-paper-300'
            }`}
          >
            {text}
          </button>
        ))}
      </div>
      {note && <p className="w-full pt-0.5 text-xs text-balance text-paper-300">{note}</p>}
    </div>
  );
}

/**
 * Le salon n'a pas voulu de moi : pourquoi, et où jouer à la place.
 *
 * Il n'y a pas de barre de navigation dans une application plein écran : un
 * refus sans porte n'a d'autre issue que de fermer l'application. Une table qui
 * n'existe plus ne passe pas ici, le store ramène à l'accueil qui le dit.
 */
function Refused({ code, reason, onRetry }: { code: string; reason: string; onRetry: () => void }) {
  const t = useT();
  const { status, recheck } = useInviteStatus(code);
  return (
    <div className="zz-safe mx-auto flex min-h-full w-full max-w-sm flex-col justify-center">
      <h1 className="sr-only">{t.spoken.lobby(code)}</h1>
      <DeadInvite
        code={code}
        // Une place vient de se libérer : ce n'est plus « complète », et réessayer suffit.
        status={status === 'open' ? null : status}
        reason={reason}
        onRetry={() => {
          recheck();
          onRetry();
        }}
      />
    </div>
  );
}
