import { useEffect } from 'react';
import { create } from 'zustand';
import { turnOf, type CardId, type ErrorCode, type GameView, type RoomClosedCode, type TransientEvent } from '@zapzap/shared';
import { vibrate } from '../haptics';
import { markExpulsionSeen } from '../expulsions';
import { errorText, roomClosedText } from '../i18n/errors';
import { neutralEvent, neutralView } from '../shownNames';
import { dropConnection, getSocket, request } from '../socket';
import { onPhoneClock } from './clock';
import { useHidden } from './hidden';
import { applyPending, type Pending } from './optimistic';
import { useSession } from './session';

interface GameStore {
  /** La vue du serveur, aux noms neutres près (`shownNames.ts`). Les écrans lisent `view()`. */
  serverView: GameView | null;
  /** La même, telle qu'elle est arrivée : de quoi refaire l'autre quand on masque quelqu'un. */
  received: GameView | null;
  /** Le coup parti mais pas encore confirmé. */
  pending: Pending;
  /** Dernière erreur à montrer au joueur, dans sa langue, effacée dès qu'il agit. */
  error: string | null;
  /** Un coup est parti, on attend la réponse : sert à figer les boutons. */
  busy: boolean;
  lastEvent: TransientEvent | null;
  /**
   * La table où l'on veut être assis, indépendamment de ce qu'on a déjà reçu.
   *
   * Elle existe parce que l'intention précède la vue : au chargement direct de
   * `/table/ABCD`, on sait où l'on va bien avant que le serveur n'ait envoyé
   * quoi que ce soit. Sans elle, une connexion établie après le premier essai
   * de `room:join` ne pouvait pas savoir quoi rejoindre.
   */
  wantedCode: string | null;
  /**
   * La table dont on vient d'être sorti — exclusion, table close, départ.
   *
   * Contrepoids indispensable à `wantedCode` : dès lors que l'application sait
   * se rasseoir toute seule, il faut lui dire une fois où ne pas se rasseoir.
   * Sinon l'exclusion ne tient pas trois secondes — l'écran voit qu'il n'a plus
   * de vue et redemande poliment sa place.
   */
  denied: string | null;

  /** La vue à afficher : celle du serveur, plus le coup en vol. */
  view: () => GameView | null;

  listen: () => () => void;
  /** Rejoindre une table et s'en souvenir, pour pouvoir y revenir seul. */
  join: (code: string) => Promise<boolean>;
  setError: (error: string | null) => void;
  send: (event: Parameters<typeof request>[0], payload?: unknown) => Promise<boolean>;
  /** Un coup de jeu, montré immédiatement puis confirmé (ou repris) par le serveur. */
  play: (event: Parameters<typeof request>[0], payload: unknown, pending: Pending) => Promise<boolean>;
  clear: () => void;
}

/**
 * La vue d'après montre-t-elle l'effet de la demande ?
 *
 * Pour un coup, il suffit que le tour ait bougé : c'était le nôtre, nul autre ne
 * pouvait le faire avancer. Le départ et la pause se demandent à tout moment ;
 * là, seul notre propre siège répond.
 */
function tookEffect(event: string, before: GameView, after: GameView | null): boolean {
  if (!after) return false;
  const seat = (view: GameView) => view.players.find((p) => p.id === view.you);
  if (event === 'room:forfeit') return seat(after)?.eliminated ?? true;
  if (event === 'game:away') return seat(after)?.away !== seat(before)?.away;
  const moment = ({ phase, roundIndex, round }: GameView) =>
    [phase, roundIndex, round?.turnsPlayed, round?.currentSeat, round?.turnStep].join();
  return moment(after) !== moment(before);
}

/** Ce que le serveur répond à « me revoilà » quand la table n'existe plus pour nous. */
const GONE: ReadonlySet<ErrorCode> = new Set([
  'ROOM_NOT_FOUND',
  'GAME_ALREADY_STARTED',
  'EXPELLED',
  'OPEN_TABLES_PAUSED',
]);

interface Failure {
  code: ErrorCode;
  /** Jusqu'à quand, pour un refus qui a une fin. */
  until?: number;
  /** La table n'est plus là, ou plus pour nous : inutile d'y rester. */
  gone: boolean;
}

const MOVES: ReadonlySet<string> = new Set(['game:deal', 'game:discard', 'game:draw', 'game:zap']);

/**
 * Un coup dit à quelle table et à quel moment il s'adresse.
 *
 * Ce qu'on annonce perdu peut encore arriver, et le joueur l'aura refait : le
 * serveur écarte alors le retardataire au lieu de jouer le tour suivant avec.
 */
function addressed(event: string, payload: unknown, view: GameView | null): unknown {
  if (!view || !MOVES.has(event)) return payload;
  return { ...(payload as object | undefined), code: view.code, turn: turnOf(view) ?? undefined };
}

/**
 * Demander, et savoir.
 *
 * Un silence du serveur ne dit pas si le coup est passé : la demande a pu
 * arriver et sa réponse se perdre. Annoncer un échec ferait rejouer un coup
 * déjà joué. On redemande donc la table : sur une même connexion tout arrive
 * dans l'ordre, et cette réponse-là prouve que la demande d'avant a été traitée
 * ou ne le sera plus. La partie a bougé : rien à signaler, la vue le montre.
 *
 * Muet encore, le lien est mort : on le referme, et la reconnexion ramène la vue.
 *
 * Rend l'échec, ou `null`.
 */
async function ask(
  view: () => GameView | null,
  event: Parameters<typeof request>[0],
  payload: unknown,
): Promise<Failure | null> {
  const before = view();
  const ack = await request(event, addressed(event, payload, before));
  if (ack.ok) return null;
  const { code, until } = ack.error;
  const refused = { code, until, gone: event === 'room:join' && GONE.has(code) };
  // Redemander la table d'un salon qu'on quitte nous y rassoirait.
  const inGame = event.startsWith('game:') || event === 'room:forfeit';
  // `NOT_IN_ROOM` mérite la même question : le serveur a redémarré et ne sait
  // plus quelle table on regarde, ou bien elle a disparu.
  if (!(code === 'TIMEOUT' || code === 'NOT_IN_ROOM') || !inGame || !before) return refused;

  const resync = await request('room:join', { code: before.code }, 4_000);
  if (resync.ok) return tookEffect(event, before, view()) ? null : refused;
  if (resync.error.code !== 'TIMEOUT') return { code: resync.error.code, gone: GONE.has(resync.error.code) };
  dropConnection();
  return { code: 'OFFLINE', gone: false };
}

/**
 * Ce que l'échec change à l'écran.
 *
 * Une table disparue ne se garde pas : « À vous », la main et le compte à
 * rebours y restaient affichés, et plus rien ne répondait. L'écran voit
 * `denied` et ramène à l'accueil, qui dit pourquoi. Seule exception, une partie
 * finie : le serveur l'efface vite, et ses scores ne changeront plus.
 */
function afterFailure({ serverView, wantedCode }: GameStore, { code, until, gone }: Failure): Partial<GameStore> {
  if (!gone) return { error: errorText(code, until) };
  if (serverView?.phase === 'game-over') return { pending: null, wantedCode: null };
  return {
    serverView: null,
    pending: null,
    error: errorText(code, until),
    wantedCode: null,
    denied: wantedCode ?? serverView?.code ?? null,
  };
}

/**
 * L'état de la partie, tel que le serveur le dit.
 *
 * Il n'y a délibérément aucune logique de jeu ici : le client affiche la vue
 * qu'on lui envoie et transmet les intentions. Recalculer côté client ce que le
 * serveur arbitre déjà, c'est se garantir deux vérités qui finiront par diverger
 * — et donner au joueur l'impression d'un coup refusé sans raison.
 *
 * La seule liberté prise est d'avance, pas d'autorité : `pending` montre
 * immédiatement un coup que le serveur a déjà déclaré légal, et la première vue
 * reçue l'efface. Voir `optimistic.ts`.
 */
export const useGame = create<GameStore>((set, get) => ({
  serverView: null,
  received: null,
  pending: null,
  error: null,
  busy: false,
  lastEvent: null,
  wantedCode: null,
  denied: null,

  view: () => {
    const { serverView, pending } = get();
    return serverView ? applyPending(serverView, pending) : null;
  },

  listen: () => {
    const socket = getSocket();
    if (!socket) return () => {};

    /*
     * Toute vue serveur fait autorité — celle de la table qu'on regarde.
     *
     * En asynchrone on est assis à plusieurs tables, et le serveur ne pousse la
     * vue qu'aux onglets rattachés ; mais entre le moment où l'on demande à
     * changer de table et celui où le serveur nous décroche de l'ancienne, une
     * vue en retard pouvait arriver et remplacer la nouvelle. L'écran affichait
     * alors l'autre partie, avec sa main et son tour à elle. On garde la table
     * demandée quand elle est connue ; avant elle, la première vue reçue.
     */
    const onView = (view: GameView) => {
      const wanted = get().wantedCode;
      if (wanted && view.code !== wanted) return;
      const received = onPhoneClock(view);
      set({ received, serverView: neutralView(received, useHidden.getState().ids), pending: null });
      // L'écran de fin dit qui a été exclu : l'accueil n'a plus à le faire.
      if (view.phase === 'game-over' && view.players.some((p) => p.expelled)) markExpulsionSeen(view.code);
    };
    const onEvent = (event: TransientEvent) => {
      const lastEvent = neutralEvent(event, get().serverView, useHidden.getState().ids);
      if (lastEvent) set({ lastEvent });
      /*
       * La revanche bascule toute la table : l'hôte a ouvert une nouvelle
       * partie, chacun la rejoint de lui-même en entendant l'événement.
       *
       * Par `join` et non par `send` : c'est `join` qui inscrit la table
       * demandée. Sans elle, on restait pointé sur la partie terminée — et la
       * vue du nouveau salon, portant un autre code, était écartée à l'arrivée.
       * L'hôte cliquait « Revanche » et ne quittait jamais l'écran de fin.
       */
      if (event.type === 'rematch') void get().join(event.code);
    };
    const onClosed = ({ code, until }: { code?: RoomClosedCode; until?: number }) => {
      const table = get().serverView?.code ?? get().wantedCode ?? null;
      if (code === 'EXPELLED' && table) markExpulsionSeen(table);
      set({ serverView: null, pending: null, error: roomClosedText(code, until), wantedCode: null, denied: table });
    };
    /**
     * Connexion établie : on se rassoit d'office à la table.
     *
     * Deux situations, une seule réponse. La coupure réseau d'abord : sans cet
     * appel, l'écran restait figé sur la dernière vue reçue et le serveur ne
     * nous comptait plus à la table. Le **chargement direct** ensuite —
     * rouvrir l'application sur `/table/ABCD`, recharger la page, suivre un
     * lien d'invitation : l'écran demandait à rejoindre avant que la session
     * n'ait produit une connexion, la demande partait dans le vide et rien ne
     * la relançait. On repartait donc de « Pas de connexion au serveur » sans
     * aucune issue. C'est `wantedCode` qui permet de rattraper les deux, la
     * vue reçue n'étant plus la seule mémoire de l'endroit où l'on va.
     *
     * Rejoindre est idempotent côté serveur : membre, on est simplement
     * rattaché et on reçoit une vue fraîche.
     */
    const onReconnect = () => {
      const code = get().wantedCode ?? get().serverView?.code;
      if (code) void get().join(code);
    };

    socket.on('game:view', onView);
    socket.on('game:event', onEvent);
    socket.on('room:closed', onClosed);
    socket.on('connect', onReconnect);
    return () => {
      socket.off('game:view', onView);
      socket.off('game:event', onEvent);
      socket.off('room:closed', onClosed);
      socket.off('connect', onReconnect);
    };
  },

  join: async (code) => {
    set({ wantedCode: code, denied: null });
    return get().send('room:join', { code });
  },

  setError: (error) => set({ error }),

  send: async (event, payload) => {
    set({ busy: true, error: null });
    // On quitte la table qu'on a sous les yeux, et on la nomme : le serveur qui
    // redémarre ne sait plus laquelle on regardait, et l'on peut en avoir cinq.
    const leaving = event === 'room:leave' || event === 'room:forfeit';
    const code = get().serverView?.code;
    const failure = await ask(() => get().serverView, event, payload ?? (leaving && code ? { code } : undefined));
    set({ busy: false });
    if (failure) {
      // Un refus se sent : le bandeau est en bas de l'écran, sous le pouce, et
      // le joueur qui regarde sa main ne le voyait pas passer.
      vibrate('failure');
      const { wantedCode } = get();
      if (failure.code === 'EXPELLED' && wantedCode) markExpulsionSeen(wantedCode);
      set(afterFailure(get(), failure));
      return false;
    }
    return true;
  },

  play: async (event, payload, pending) => {
    // On montre d'abord, on demande ensuite : le geste doit répondre au doigt.
    set({ pending, error: null, busy: true });
    const failure = await ask(() => get().serverView, event, payload);
    set({ busy: false });
    if (failure) {
      // Refusé : on remet la vue du serveur telle quelle et on dit pourquoi.
      // Le cas est rare — le coup venait de la liste des coups légaux — mais il
      // existe : minuteur expiré, tour passé entre-temps.
      vibrate('failure');
      set({ pending: null, ...afterFailure(get(), failure) });
      return false;
    }
    // On ne vide pas `pending` ici : la vue serveur qui suit s'en charge, et
    // l'effacer avant son arrivée ferait clignoter la carte à sa place initiale.
    return true;
  },

  clear: () =>
    set({
      serverView: null,
      received: null,
      pending: null,
      error: null,
      lastEvent: null,
      wantedCode: null,
      denied: null,
    }),
}));

/*
 * Une partie appartient à celui qui la regardait.
 *
 * Changer de compte sans rien effacer laissait à l'écran la vue de l'ancien —
 * sa main, son siège — et l'écran, voyant la bonne table déjà affichée, ne
 * demandait jamais à s'y asseoir sous le nouveau nom.
 */
useSession.subscribe((now, before) => {
  if (before.user && now.user?.id !== before.user.id) useGame.getState().clear();
});

/** Masquer quelqu'un se voit aussitôt, sans attendre le coup suivant. */
useHidden.subscribe(({ ids }) => {
  const { received, serverView } = useGame.getState();
  if (received && serverView) useGame.setState({ serverView: neutralView(received, ids) });
});

/**
 * Brancher l'écoute de la partie — et la rebrancher quand la connexion arrive.
 *
 * `listen` ne peut s'abonner qu'à une connexion existante. Or au **chargement
 * direct** d'un écran de partie, la session est encore en train de valider le
 * jeton : la connexion n'existe pas, `listen` ne s'abonne à rien, et comme il
 * ne se rejouait qu'une fois, il ne s'abonnait jamais. L'écran restait sur
 * « Connexion à la table… » alors que tout, en dessous, fonctionnait — les vues
 * arrivaient bien, personne ne les écoutait.
 *
 * Réabonner à chaque bascule de connexion règle le cas de départ comme celui de
 * la coupure, et le désabonnement du rendu précédent évite les doublons.
 */
export function useGameChannel(): void {
  const listen = useGame((s) => s.listen);
  const connected = useSession((s) => s.connected);
  useEffect(() => listen(), [listen, connected]);
}

/** Raccourci de lecture : la vue affichée, réactive. */
export function useView(): GameView | null {
  const serverView = useGame((s) => s.serverView);
  const pending = useGame((s) => s.pending);
  return serverView ? applyPending(serverView, pending) : null;
}

export type { CardId };
