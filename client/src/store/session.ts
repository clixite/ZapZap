import { create } from 'zustand';
import type { PublicUser } from '@zapzap/shared';
import { followCode } from '../accountCode';
import {
  ApiFailure,
  claimHandoff,
  clearToken,
  createGuest,
  deleteAccount,
  fetchMe,
  freshToken,
  openAccountCode,
  signOutOthers,
  storeProfile,
  storeSignedOut,
  storeToken,
  storedProfile,
  storedSignedOut,
  storedToken,
  type Opened,
  type WayBack,
} from '../api';
import { mayHaveLostStorage, rememberAccount } from '../handoff';
import { followAccount } from '../push';
import { backoffMs, keepTrying, type Retrying } from '../retry';
import { closeSocket, connectSocket, getSocket, type GameSocket } from '../socket';
import { hiddenReceived } from './hidden';

interface SessionState {
  user: PublicUser | null;
  /**
   * `true` tant qu'on n'a pas tranché entre « connecté » et « à créer ».
   *
   * L'inscription s'affiche quand `loading` est faux et `user` absent. Tant
   * qu'un jeton attend son verdict, `loading` reste donc vrai, panne comprise :
   * c'est ce qui interdit de proposer un nouveau compte par-dessus l'ancien.
   */
  loading: boolean;
  /** Le serveur n'a pas répondu au sujet du jeton ; on réessaie. */
  unreachable: boolean;
  connected: boolean;
  /** Sans compte parce que le joueur a déconnecté cet appareil : l'inscription le dit. */
  signedOut: WayBack | null;
  restore: () => void;
  /** Réessayer sans attendre le prochain essai — le bouton de l'écran d'attente. */
  retry: () => void;
  signIn: (pseudo: string, avatar: string) => Promise<void>;
  /** Le code recopié d'un autre appareil, sans compte ici. */
  openCode: (code: string) => Promise<void>;
  /** Le joueur vient d'accepter de quitter le compte d'ici pour celui qu'`open` rend. `erase` : et de le supprimer. */
  replaceWith: (open: () => Promise<Opened>, erase: boolean) => Promise<void>;
  /**
   * Fermer le compte partout sauf ici. Lève un `ApiFailure` si ce n'est pas fait :
   * recommencer est sans danger.
   */
  signOutOthers: () => Promise<void>;
  /** Adoption d'une identité venue d'ailleurs — le lien magique vérifié. */
  adopt: (token: string, user: PublicUser) => void;
  setUser: (user: PublicUser) => void;
}

/** La vérification du jeton en cours, s'il y en a une. */
let checking: Retrying | null = null;
/** Refus consécutifs du socket : chacun éloigne la vérification suivante. */
let denials = 0;
let wired: GameSocket | null = null;

/**
 * Qui joue.
 *
 * L'identité est délibérément légère : un pseudo et un avatar, gardés dans un
 * jeton sur l'appareil. Demander une inscription pour une partie de cartes
 * entre amis, c'est perdre la moitié de la table avant le premier coup.
 *
 * Le revers : ce jeton est la seule clé du compte, et personne ne peut la
 * refaire. Seul un refus explicite de `/api/me` l'efface. Une panne, quelle
 * qu'elle soit, le laisse en place et l'on réessaie — y compris quand c'est le
 * socket qui refuse : on demande confirmation à l'API avant de conclure.
 */
export const useSession = create<SessionState>((set, get) => ({
  user: null,
  loading: true,
  unreachable: false,
  connected: false,
  signedOut: null,

  restore: () => {
    const token = storedToken();
    if (!token) {
      if (mayHaveLostStorage()) claim();
      else signUp();
      return;
    }
    const profile = storedProfile(token);
    set({ user: profile, loading: profile === null });
    // Le profil est connu : la connexion n'attend pas la vérification, le
    // serveur fait la sienne à la poignée de main.
    if (profile) attach(token);
    check(token);
  },

  retry: () => checking?.now(),

  signIn: async (pseudo, avatar) => {
    // Un autre onglet a pu créer le compte pendant que ce formulaire attendait :
    // en ranger un second par-dessus perdrait le premier pour de bon.
    if (storedToken()) return get().restore();
    const { token, user } = await createGuest(pseudo, avatar);
    get().adopt(token, user);
  },

  openCode: async (code) => {
    // Un autre onglet a pu créer un compte entre-temps : personne n'a choisi de le quitter.
    if (storedToken()) return get().restore();
    const { token, user } = await openAccountCode(code);
    get().adopt(token, user);
  },

  replaceWith: async (open, erase) => {
    const { token, user } = await open();
    // L'autre est ouvert : c'est le dernier moment où l'on tient encore la clé de celui-ci.
    if (erase && !(await eraseMine())) return;
    get().adopt(token, user);
  },

  signOutOthers: async () => {
    try {
      const { token } = await freshToken();
      const { user } = get();
      const held = storedProfile(storedToken() ?? '');
      // Un autre onglet a changé de compte pendant l'aller-retour : le sien reste.
      if (!user || (held && held.id !== user.id)) return get().restore();
      // La vérification en vol porte sur l'ancien jeton : son refus ne dirait plus rien.
      checking?.stop();
      storeToken(token);
      storeProfile(token, user);
      attach(token);
      await signOutOthers(getSocket()?.id);
    } catch (cause) {
      // Un autre appareil a appuyé avant celui-ci : l'écran va le dire.
      if (cause instanceof ApiFailure && cause.code === 'INVALID_TOKEN') get().restore();
      throw cause;
    }
    // Après seulement : tous les abonnements et tous les cookies viennent de tomber.
    void followAccount();
    rememberAccount();
  },

  adopt: (token, user) => {
    checking?.stop();
    // L'identité se présente à la poignée de main et plus jamais ensuite :
    // garder la connexion laisserait le serveur parler au joueur d'avant.
    const before = get().user;
    if (before && before.id !== user.id) closeSocket();
    storeToken(token);
    storeProfile(token, user);
    storeSignedOut(null);
    attach(token);
    void followAccount();
    rememberAccount();
    followCode(user.id);
    set({ user, loading: false, unreachable: false, signedOut: null });
  },

  setUser: (user) => {
    const token = storedToken();
    if (token) storeProfile(token, user);
    set({ user });
  },
}));

/**
 * Supprimer le compte d'ici, juste avant d'en adopter un autre. Lève si ce n'est
 * pas fait : on garde alors sa clé, et le même code se redemande.
 *
 * Faux si un autre onglet a changé de compte entre-temps : le sien reste.
 */
async function eraseMine(): Promise<boolean> {
  const { user, restore } = useSession.getState();
  const mine = storedToken();
  const kept = mine && storedProfile(mine);
  if (!mine || (kept && kept.id !== user?.id)) {
    restore();
    return false;
  }
  // Le serveur va fermer cette connexion : on y lirait que le compte est refusé.
  checking?.stop();
  closeSocket();
  const error = await deleteAccount();
  if (!error) return true;
  attach(mine);
  // La réponse a pu se perdre après coup : l'API dira si le compte existe encore.
  check(mine);
  throw new ApiFailure(error);
}

/** Demander à l'API qui l'on est, jusqu'à ce qu'elle réponde. */
function check(token: string, delayMs = 0): void {
  checking?.stop();
  checking = keepTrying(
    () => fetchMe(token),
    (reply) => {
      if (reply.kind === 'unreachable') {
        useSession.setState({ unreachable: true });
        return false;
      }
      if (reply.kind === 'refused') forget(token, reply.signedOut);
      else recognise(token, reply.user, reply.token);
      return true;
    },
    delayMs,
  );
}

function recognise(token: string, user: PublicUser, renewed?: string): void {
  // Un autre onglet a pu ranger une autre clé pendant l'aller-retour : la
  // sienne reste, et la nôtre vaut toujours.
  if (renewed && storedToken() === token) storeToken(renewed);
  const key = renewed ?? token;
  storeProfile(key, user);

  const { user: shown, unreachable } = useSession.getState();
  /*
   * Le même profil garde le même objet.
   *
   * L'accueil recharge ses listes quand `user` change : remplacer l'objet par
   * son double doublait les requêtes à chaque ouverture. Au sortir d'une panne,
   * c'est l'inverse qu'on veut — ces listes ont échoué, il faut les redemander.
   */
  const same = !unreachable && JSON.stringify(shown) === JSON.stringify(user);
  attach(key, unreachable && !useSession.getState().connected);
  useSession.setState({ user: same ? shown : user, loading: false, unreachable: false });
  // Un changement de compte que le serveur n'a pas appris à temps se rattrape ici.
  void followAccount();
  rememberAccount();
  followCode(user.id);
}

/**
 * Aucun jeton, mais ce navigateur tenait peut-être un compte : le demander.
 *
 * L'inscription attend la réponse, panne comprise : la proposer trop tôt, c'est
 * faire repartir de zéro quelqu'un dont le compte arrivait.
 */
function claim(): void {
  checking?.stop();
  checking = keepTrying(claimHandoff, (reply) => {
    const { restore, adopt } = useSession.getState();
    // Un compte rangé ici entre-temps ne se remplace pas.
    if (storedToken()) restore();
    else if (reply.kind === 'known') adopt(reply.token, reply.user);
    else if (reply.kind === 'refused') signUp(reply.signedOut);
    else useSession.setState({ unreachable: true });
    return storedToken() !== null || reply.kind !== 'unreachable';
  });
}

/** Pas de compte ici : l'inscription, et pourquoi si le joueur l'a voulu ainsi d'ailleurs. */
function signUp(signedOut = false): void {
  const known = storedSignedOut() ?? useSession.getState().signedOut;
  useSession.setState({ loading: false, unreachable: false, signedOut: known ?? (signedOut ? 'code' : null) });
}

/** L'API a refusé ce jeton en toutes lettres : on repart d'un stockage vide. */
function forget(token: string, signedOut: boolean): void {
  const latest = storedToken();
  // Refusé, mais un autre onglet en a rangé un autre depuis : c'est lui qui vaut.
  closeSocket();
  if (latest !== null && latest !== token) return useSession.getState().restore();
  const way = signedOut ? (useSession.getState().user?.email ? 'mail' : 'code') : null;
  clearToken();
  storeSignedOut(way);
  useSession.setState({ user: null, loading: true, unreachable: false, connected: false, signedOut: way });
  useSession.getState().restore();
}

/**
 * Se connecter au nom de ce jeton, et suivre l'état de la connexion.
 *
 * `restart` n'attend pas le prochain essai de socket.io : on vient d'apprendre
 * que le serveur répond.
 */
function attach(token: string, restart = false): void {
  const socket = connectSocket(token, restart);
  useSession.setState({ connected: socket.connected });
  if (wired === socket) return;
  wired = socket;

  socket.on('players:hidden', hiddenReceived);
  socket.on('connect', () => {
    denials = 0;
    useSession.setState({ connected: true });
    // Le serveur est de retour : inutile d'attendre l'essai suivant.
    if (useSession.getState().unreachable) checking?.now();
  });
  socket.on('disconnect', (reason) => {
    useSession.setState({ connected: false });
    if (reason === 'io server disconnect') denied();
  });
  socket.on('connect_error', () => {
    // `active` : une panne, socket.io réessaiera de lui-même. Sinon c'est un
    // refus du serveur, et plus personne ne réessaie.
    if (!socket.active) denied();
  });
}

/**
 * Le serveur a fermé la porte à ce socket — sans que cela condamne le compte.
 *
 * On repasse par l'API, seule à pouvoir le faire. L'attente grandit à chaque
 * refus : si l'API accepte un jeton que le socket refuse, les deux se
 * relanceraient sinon l'un l'autre sans fin.
 */
function denied(): void {
  const token = storedToken();
  if (token) check(token, backoffMs(denials++));
}
