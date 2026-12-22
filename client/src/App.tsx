import { Suspense, useEffect, useState } from 'react';
import { Navigate, Route, BrowserRouter as Router, Routes, useLocation, useParams } from 'react-router-dom';
import { storedToken } from './api';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Narrator } from './components/Narrator';
import { Reconnecting } from './components/Reconnecting';
import { SignIn } from './components/SignIn';
import { useT } from './i18n';
import { pageAt } from './i18n/addresses';
import { usePwa } from './pwa';
import { inRound, lazyScreen, mayReload } from './reload';
import { Home } from './screens/Home';
import { Lobby } from './screens/Lobby';
import { Table } from './screens/Table';
import { useGame, useView } from './store/game';
import { useSession } from './store/session';

/*
 * Chargés à la demande.
 *
 * Accueil, salon et table sont le chemin critique : on les garde dans le
 * premier paquet. Les autres écrans — règles, historique, profil, fin de
 * partie, vérification d'e-mail — ne sont visités qu'occasionnellement et
 * n'ont aucune raison de retarder l'affichage du jeu.
 */
const loadGameOver = () => import('./screens/GameOver').then((m) => ({ default: m.GameOver }));
const GameOver = lazyScreen(loadGameOver);
const History = lazyScreen(() => import('./screens/History').then((m) => ({ default: m.History })));
const Profile = lazyScreen(() => import('./screens/Profile').then((m) => ({ default: m.Profile })));
const Rules = lazyScreen(() => import('./screens/Rules').then((m) => ({ default: m.Rules })));
const VerifyEmail = lazyScreen(() => import('./screens/VerifyEmail').then((m) => ({ default: m.VerifyEmail })));

export function App() {
  const t = useT();
  const restore = useSession((s) => s.restore);
  const connected = useSession((s) => s.connected);
  const user = useSession((s) => s.user);
  const updateReady = usePwa((s) => s.updateReady);
  const applyUpdate = usePwa((s) => s.apply);
  // La phase seule : abonnée à toute la vue, l'application se redessinait à chaque coup.
  const phase = useGame((s) => s.serverView?.phase);

  const disconnected = useLasting(user !== null && !connected, 1_000);

  useEffect(() => restore(), [restore]);

  /*
   * La nouvelle version s'installe d'elle-même.
   *
   * Demander « voulez-vous recharger ? » revenait à faire arbitrer au joueur un
   * détail d'installation dont il ne peut rien savoir — et à laisser tourner des
   * versions anciennes chez ceux qui répondent non, ou qui ne lisent pas le
   * bandeau.
   *
   * **Quand**, c'est `mayReload` qui le dit : tout de suite au lancement ou hors
   * d'une manche ; sinon au décompte, qui rejoue cet effet en changeant la phase.
   */
  useEffect(() => {
    if (updateReady && mayReload(phase)) applyUpdate();
  }, [updateReady, phase, applyUpdate]);

  return (
    <Router>
      <Narrator />
      {/*
        La perte de connexion est signalée en permanence plutôt qu'en fugace :
        sur un téléphone qui change de réseau, le joueur doit comprendre
        pourquoi ses coups ne partent pas, sans avoir à deviner.

        Une seconde de patience, pourtant : l'accueil s'ouvre avant que la
        connexion ne soit faite, et le bandeau clignoterait à chaque lancement.
      */}
      {disconnected && (
        <div
          className="fixed inset-x-0 top-0 z-50 bg-flash-400 py-1 text-center text-xs font-medium text-storm-950"
          role="status"
        >
          {t.app.reconnecting}
        </div>
      )}
      {/*
        En pleine manche, la version prête ne s'installe pas : on la signale, et
        celui qui préfère ne pas attendre la fin peut la prendre tout de suite.
      */}
      {updateReady && inRound(phase) && (
        <button
          type="button"
          onClick={applyUpdate}
          className="fixed inset-x-4 top-2 z-50 rounded-xl bg-volt-500 px-4 py-3 text-sm font-bold text-storm-950 shadow-lg"
        >
          {t.app.updateReady}
        </button>
      )}
      {/* Une seule zone principale, pour tous les écrans : les règles et le profil s'ouvrent aussi dans la table. */}
      <main className="h-full">
      <Guarded>
        <Suspense fallback={<div className="h-full" />}>
          <Routes>
          <Route
            path="/"
            element={
              <WhileUnreachable>
                <Home />
              </WhileUnreachable>
            }
          />
          <Route
            path="/salon/:code"
            element={
              <RequireAccount>
                <Lobby />
              </RequireAccount>
            }
          />
          <Route
            path="/table/:code"
            element={
              <RequireAccount>
                <AtTable />
              </RequireAccount>
            }
          />
          <Route
            path="/fin/:code"
            element={
              <RequireAccount>
                <AtEnd />
              </RequireAccount>
            }
          />
          <Route path="/regles" element={<Rules />} />
          <Route
            path="/historique"
            element={
              <RequireAccount>
                <History />
              </RequireAccount>
            }
          />
          <Route
            path="/profil"
            element={
              <RequireAccount>
                <Profile />
              </RequireAccount>
            }
          />
        {/* L'atterrissage du lien magique reçu par e-mail. */}
          <Route path="/verify" element={<VerifyEmail />} />
        {/* Lien d'invitation court : /j/CODE ouvre directement le salon. */}
          <Route path="/j/:code" element={<InviteLink />} />
          <Route path="*" element={<Elsewhere />} />
          </Routes>
        </Suspense>
      </Guarded>
      </main>
    </Router>
  );
}

/**
 * L'écran de fin, qui sait aussi s'ouvrir tout seul.
 *
 * Il n'affichait que la vue laissée par la table : rechargé, il ne montrait
 * plus aucun score. Il redemande donc sa table, comme les autres écrans.
 */
function AtEnd() {
  const { code } = useParams<{ code: string }>();
  const { join, denied } = useGame();
  const connected = useSession((s) => s.connected);
  const view = useView();
  useEffect(() => {
    if (connected && code && !view && denied !== code) void join(code);
  }, [connected, code, view, join, denied]);
  return <GameOver />;
}

/** Une erreur ne coûte que l'écran où elle est née : en changer suffit à repartir. */
function Guarded({ children }: { children: React.ReactNode }) {
  return <ErrorBoundary place={useLocation().pathname}>{children}</ErrorBoundary>;
}

/**
 * La table, avec son propre filet.
 *
 * Une erreur y vient presque toujours d'une vue que cet écran ne sait pas lire.
 * On l'oublie et on redemande la table : le serveur a l'état, rien ne se perd.
 */
function AtTable() {
  // L'écran de fin se charge pendant qu'on joue. Demandé seulement au dernier
  // coup, il pouvait manquer : réseau coupé, ou nouvelle version entre-temps.
  useEffect(() => void loadGameOver().catch(() => {}), []);
  return (
    <ErrorBoundary recover={useGame.getState().clear}>
      <Table />
    </ErrorBoundary>
  );
}

/** `/nl`, `/nl/spelregels` : les adresses par langue. Toute autre ramène à l'accueil. */
function Elsewhere() {
  const page = pageAt(useLocation().pathname)?.page;
  if (page === 'rules') return <Rules />;
  if (page === 'home')
    return (
      <WhileUnreachable>
        <Home />
      </WhileUnreachable>
    );
  return <Navigate to="/" replace />;
}

function InviteLink() {
  const { code } = useParams<{ code: string }>();
  return <Navigate to={`/salon/${(code ?? '').toUpperCase()}`} replace />;
}

/** Vrai quand la condition dure depuis `ms`, et faux dès qu'elle cesse. */
function useLasting(condition: boolean, ms: number): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!condition) return;
    const timer = setTimeout(() => setLasting(true), ms);
    return () => {
      clearTimeout(timer);
      setLasting(false);
    };
  }, [condition, ms]);
  return condition && lasting;
}

/**
 * Le serveur se tait, et l'on n'a aucun profil à montrer.
 *
 * L'inscription n'a pas sa place ici : elle proposerait de créer un compte à
 * quelqu'un qui en a déjà un, et l'accepter écraserait la seule clé du premier.
 *
 * Sans jeton, on ne sait pas encore s'il y avait un compte : ne pas le promettre.
 */
function WhileUnreachable({ children }: { children: React.ReactNode }) {
  const t = useT();
  const waiting = useSession((s) => s.loading && s.unreachable);
  const retry = useSession((s) => s.retry);
  if (!waiting) return <>{children}</>;
  if (!storedToken()) {
    return <Reconnecting title={t.app.reconnecting} detail={t.session.linkWaitingDetail} onRetry={retry} />;
  }
  return <Reconnecting title={t.session.recovering} detail={t.session.recoveringDetail} onRetry={retry} />;
}

/**
 * Le passage obligé par le compte — et le point de rupture de l'invitation.
 *
 * Un ami reçoit le lien par WhatsApp, le touche, arrive sur `/salon/ABCD` et…
 * n'a pas de compte. L'écran attendait une session qui ne viendrait jamais et
 * affichait « Connexion au salon… » indéfiniment : l'invitation ne menait
 * nulle part, et c'est celui qu'on invite — donc le nouveau joueur, celui qu'on
 * ne peut pas se permettre de perdre — qui restait dehors.
 *
 * L'inscription se fait donc **sur place**, sans détour par l'accueil et sans
 * perdre le code : le formulaire s'affiche à la place de l'écran demandé, en
 * disant à quelle table on est attendu, puis l'écran s'ouvre de lui-même — la
 * route n'a pas changé, seul le compte manquait.
 */
function RequireAccount({ children }: { children: React.ReactNode }) {
  const t = useT();
  const { user, loading, signIn } = useSession();
  const { code } = useParams<{ code: string }>();

  if (loading) {
    return (
      <WhileUnreachable>
        <div className="flex h-full items-center justify-center text-paper-300">{t.app.loading}</div>
      </WhileUnreachable>
    );
  }
  if (user) return <>{children}</>;

  return (
    <SignIn
      onSubmit={signIn}
      intro={
        code ? (
          <p className="text-center text-sm text-paper-300">{t.signIn.invited(code)}</p>
        ) : undefined
      }
    />
  );
}
