import type {
  ActiveGame,
  ExpulsionNotice,
  GameHistoryEntry,
  HiddenPlayer,
  LeaderboardRow,
  PublicUser,
  UserStats,
} from '@zapzap/shared';
import { t } from './i18n';
import type { ErrorKey } from './i18n/errors';
import { isInstalled } from './install';

const TOKEN_KEY = 'zapzap.token';
const PROFILE_KEY = 'zapzap.profile';
const HISTORY_CACHE_KEY = 'zapzap.history-cache';
const SIGNED_OUT_KEY = 'zapzap.signed-out';
const PROBE_KEY = 'zapzap.probe';

/** Copie de travail : elle sert seule quand l'appareil refuse le stockage. */
let volatileToken: string | null = null;
/**
 * Cette copie n'a pas pu être rangée : elle passe devant le stockage.
 *
 * Plein, il se lit encore et rendrait la clé du compte d'avant.
 */
let onlyHere = false;

export function storedToken(): string | null {
  if (onlyHere) return volatileToken;
  try {
    return localStorage.getItem(TOKEN_KEY) ?? volatileToken;
  } catch {
    // Navigation privée sur iOS : `localStorage` peut lever. On joue sans
    // mémoire plutôt que d'afficher une page blanche.
    return volatileToken;
  }
}

export function storeToken(token: string): void {
  volatileToken = token;
  try {
    localStorage.setItem(TOKEN_KEY, token);
    onlyHere = false;
  } catch {
    // Sans mémoire, la session dure le temps de l'onglet — et l'écran le dit.
    onlyHere = true;
  }
}

/**
 * Entré par un code, cet appareil ne peut pas encore couper les autres du compte :
 * jusqu'à quand. `null` : rien à attendre.
 *
 * Lu dans le jeton, où le serveur l'a signé : la date le suit ainsi partout, sans
 * copie à tenir à jour. C'est lui qui juge ; ici, on évite seulement un bouton qui
 * serait refusé.
 */
export function heldUntil(): number | null {
  try {
    const claims = storedToken()!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { heldUntil: until } = JSON.parse(atob(claims)) as { heldUntil?: number };
    return until && until > Date.now() ? until : null;
  } catch {
    return null;
  }
}

/**
 * Cet appareil retient-il le compte ?
 *
 * Sans compte encore, la réponse vaut pour celui qu'on s'apprête à créer : c'est
 * avant de jouer deux heures qu'il faut le savoir, pas après.
 */
export function accountKept(): boolean {
  if (onlyHere) return false;
  try {
    if (localStorage.getItem(TOKEN_KEY)) return true;
    localStorage.setItem(PROBE_KEY, '1');
    localStorage.removeItem(PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Oublier le compte. Pour un invité, c'est définitif.
 *
 * Deux raisons seulement d'arriver ici : le joueur a supprimé son compte, ou
 * notre API a refusé le jeton en toutes lettres. Une panne n'en est pas une.
 */
export function clearToken(): void {
  volatileToken = null;
  onlyHere = false;
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(PROFILE_KEY);
  } catch {
    /* rien à nettoyer */
  }
  forgetHistory();
}

/**
 * Le joueur a déconnecté cet appareil depuis un autre : par où il peut revenir.
 *
 * Gardé jusqu'au prochain compte, pour l'expliquer encore après un rechargement.
 * Ni nom ni adresse : cet appareil n'est peut-être plus entre ses mains.
 */
export type WayBack = 'code' | 'mail';

export function storedSignedOut(): WayBack | null {
  try {
    return localStorage.getItem(SIGNED_OUT_KEY) as WayBack | null;
  } catch {
    return null;
  }
}

export function storeSignedOut(way: WayBack | null): void {
  try {
    if (way) localStorage.setItem(SIGNED_OUT_KEY, way);
    else localStorage.removeItem(SIGNED_OUT_KEY);
  } catch {
    /* sans mémoire, l'explication dure le temps de l'onglet */
  }
}

/**
 * Le dernier profil connu, pour ouvrir l'accueil sans attendre le serveur.
 *
 * Rangé avec la fin du jeton auquel il appartient : si celui-ci a changé sans
 * que le profil suive, on préfère ne rien montrer que montrer quelqu'un d'autre.
 */
export function storedProfile(token: string): PublicUser | null {
  try {
    const cached = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null') as {
      token: string;
      user: PublicUser;
    } | null;
    return cached?.user?.id && cached.token === token.slice(-16) ? cached.user : null;
  } catch {
    return null;
  }
}

export function storeProfile(token: string, user: PublicUser): void {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify({ token: token.slice(-16), user }));
  } catch {
    /* sans mémoire, l'accueil attendra le serveur */
  }
}

/** Un échec que l'écran saura dire : il porte un code, jamais une phrase. */
export class ApiFailure extends Error {
  constructor(readonly code: ErrorKey) {
    super(code);
  }
}

export async function createGuest(pseudo: string, avatar: string): Promise<{ token: string; user: PublicUser }> {
  const res = await fetch('/api/guest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pseudo, avatar }),
  }).catch(() => {
    throw new ApiFailure('OFFLINE');
  });
  // Le plafond de création est par adresse IP : derrière une box partagée, un
  // joueur peut se le prendre sans avoir rien fait de mal. Lui dire « réessayez »
  // sans dire quoi attendre, c'est le perdre — on nomme la cause et le délai.
  if (res.status === 429) {
    throw new ApiFailure('TOO_MANY_ACCOUNTS');
  }
  if (!res.ok) throw new ApiFailure('ACCOUNT_FAILED');
  return (await res.json()) as { token: string; user: PublicUser };
}

function authHeaders(): Record<string, string> {
  const token = storedToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}

/**
 * Ce que le serveur dit de notre jeton — ou qu'il n'a rien dit.
 *
 * Trois réponses et non deux : confondre « refusé » et « pas de réponse » a
 * effacé des comptes entiers à la première coupure de réseau.
 */
export type MeReply =
  | { kind: 'known'; user: PublicUser; stats: UserStats; token?: string }
  /** `signedOut` : le compte existe, mais le joueur a déconnecté cet appareil. */
  | { kind: 'refused'; signedOut: boolean }
  | { kind: 'unreachable' };

/** Au-delà, une requête partie dans un tunnel ne reviendra pas : autant la relancer. */
const ANSWER_TIMEOUT_MS = 8_000;

/** Un appel qui ne lève jamais : le statut et le corps, ou `null` sans réponse lisible. */
async function ask(
  url: string,
  headers?: Record<string, string>,
  method = 'GET',
  json?: unknown,
): Promise<{ status: number; body: unknown } | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ANSWER_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      headers: json === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: json === undefined ? undefined : JSON.stringify(json),
      signal: abort.signal,
    });
    // La page d'erreur d'un proxy est du HTML : `json()` lève, et c'est une panne.
    return { status: res.status, body: await res.json() };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Présente au serveur le jeton gardé sur l'appareil.
 *
 * `refused` exige le statut **et** le code de notre API : un 401 posé par un
 * proxy ou un portail d'hôtel ne dit rien du compte.
 */
export async function fetchMe(token: string): Promise<MeReply> {
  const reply = await ask('/api/me', { authorization: `Bearer ${token}` });
  const body = reply?.body as { user?: PublicUser; stats: UserStats; token?: string; error?: string; signedOut?: boolean } | null | undefined;
  if (reply?.status === 401 && body?.error === 'INVALID_TOKEN') return { kind: 'refused', signedOut: body.signedOut === true };
  if (reply?.status === 200 && body?.user?.id) {
    return { kind: 'known', user: body.user, stats: body.stats, token: body.token };
  }
  return { kind: 'unreachable' };
}

/**
 * Mes parties en cours, celle qui m'attend d'abord.
 *
 * En REST et pas par le socket : en asynchrone on joue depuis plusieurs
 * appareils, le serveur fait autorité sur « qui m'attend ».
 */
export async function fetchActiveGames(): Promise<{ games: ActiveGame[]; expulsions: ExpulsionNotice[] } | null> {
  try {
    const res = await fetch('/api/me/games', { headers: authHeaders() });
    if (!res.ok) return null;
    // Absentes d'un serveur revenu à la version d'avant.
    const { games, expulsions = [] } = (await res.json()) as { games: ActiveGame[]; expulsions?: ExpulsionNotice[] };
    return { games, expulsions };
  } catch {
    return null; // hors ligne : l'appelant garde ce qu'il sait
  }
}

/**
 * L'historique, servi depuis le cache d'abord.
 *
 * L'écran s'affiche instantanément avec ce que l'appareil connaît, puis se
 * rafraîchit en arrière-plan — la liste de ses parties passées ne mérite pas
 * une page blanche le temps d'un aller-retour réseau.
 */
export function readCachedHistory(userId: string): GameHistoryEntry[] | null {
  try {
    const raw = localStorage.getItem(HISTORY_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as { userId: string; games: GameHistoryEntry[] };
    return cached.userId === userId ? cached.games : null;
  } catch {
    return null;
  }
}

export async function fetchHistory(userId: string): Promise<GameHistoryEntry[] | null> {
  try {
    const res = await fetch('/api/me/history', { headers: authHeaders() });
    if (!res.ok) return null;
    const { history } = (await res.json()) as { history: GameHistoryEntry[] };
    cacheHistory(userId, history);
    return history;
  } catch {
    return null;
  }
}

function cacheHistory(userId: string, games: GameHistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_CACHE_KEY, JSON.stringify({ userId, games }));
  } catch {
    /* sans cache, la liste attendra le serveur la prochaine fois */
  }
}

export function forgetHistory(): void {
  try {
    localStorage.removeItem(HISTORY_CACHE_KEY);
  } catch {
    /* rien à purger */
  }
}

/* ------------------------------------------------------------------ */
/* Compte                                                              */
/* ------------------------------------------------------------------ */

/** Ceux que ce compte a masqués, sous leur vrai nom : c'est pour les reconnaître. */
export async function fetchHiddenPlayers(): Promise<HiddenPlayer[] | null> {
  try {
    const res = await fetch('/api/me/hidden', { headers: authHeaders() });
    if (!res.ok) return null;
    return ((await res.json()) as { hidden: HiddenPlayer[] }).hidden;
  } catch {
    return null;
  }
}

/**
 * Le classement entre joueurs qui se connaissent.
 *
 * Pas de cache : contrairement à l'historique, il change à chaque partie de
 * n'importe lequel des adversaires, et un classement périmé est pire qu'un
 * classement qui met une seconde à venir.
 */
export async function fetchLeaderboard(): Promise<LeaderboardRow[] | null> {
  try {
    const res = await fetch('/api/me/leaderboard', { headers: authHeaders() });
    if (!res.ok) return null;
    return ((await res.json()) as { leaderboard: LeaderboardRow[] }).leaderboard;
  } catch {
    return null;
  }
}

export async function updateProfile(pseudo: string, avatar: string): Promise<PublicUser | null> {
  const res = await fetch('/api/me', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ pseudo, avatar }),
  }).catch(() => null); // hors ligne : à l'écran de le dire
  if (!res?.ok) return null;
  return ((await res.json()) as { user: PublicUser }).user;
}

export async function uploadPhoto(photo: string | null): Promise<PublicUser | null> {
  const res = await fetch('/api/me/photo', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ photo }),
  }).catch(() => null);
  if (!res?.ok) return null;
  return ((await res.json()) as { user: PublicUser }).user;
}

/** Rend ce qui a échoué, ou `null` si le compte est supprimé. */
export async function deleteAccount(): Promise<ErrorKey | null> {
  const res = await fetch('/api/me', { method: 'DELETE', headers: authHeaders() }).catch(() => null);
  if (!res) return 'OFFLINE';
  if (!res.ok) return ((await res.json().catch(() => null)) as { error?: ErrorKey } | null)?.error ?? 'INTERNAL';
  clearToken();
  return null;
}

/** L'envoi d'e-mails est-il configuré sur ce serveur ? */
export async function mailEnabled(): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/mail-status');
    if (!res.ok) return false;
    return ((await res.json()) as { enabled: boolean }).enabled;
  } catch {
    return false;
  }
}

/** Demande d'un lien magique. Rend ce qui a échoué, dans la langue du joueur, ou null si parti. */
export async function requestMagicLink(email: string): Promise<string | null> {
  const { errors, session } = t();
  const res = await fetch('/api/auth/magic-link', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ email }),
  }).catch(() => null);
  if (!res) return errors.OFFLINE;
  if (res.ok) return null;
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  switch (body?.error) {
    case 'INVALID_PAYLOAD':
      return session.invalidEmail;
    case 'MAIL_DISABLED':
      return session.mailDisabled;
    case 'RATE_LIMITED':
      return session.mailBusy;
    case 'CODE_DEVICE':
      return errors.CODE_DEVICE;
    default:
      return errors.MAIL_FAILED;
  }
}

/** Un compte ouvert sur cet appareil : sa clé, et qui c'est. */
export interface Opened {
  token: string;
  user: PublicUser;
}

/** Un compte retrouvé par un lien ou une reprise — avec la même distinction que `MeReply`. */
export type FoundReply =
  | ({ kind: 'known' } & Opened)
  | { kind: 'refused'; signedOut?: boolean }
  | { kind: 'unreachable' };

const PROOF_KEY = 'zapzap.link-proof';
let volatileProof: LinkProof | null = null;
/** `link` n'est que la fin du lien : de quoi le reconnaître, pas de quoi l'ouvrir. */
interface LinkProof {
  link: string;
  proof: string;
}

function storedProof(): LinkProof | null {
  try {
    return (JSON.parse(localStorage.getItem(PROOF_KEY) ?? 'null') as LinkProof | null) ?? volatileProof;
  } catch {
    return volatileProof;
  }
}

/**
 * Ce qui permet à cet appareil, et à lui seul, de rouvrir un lien déjà consommé.
 *
 * Un lien ne sert qu'une fois, et la réponse peut se perdre : sans preuve, le
 * serveur ne saurait pas distinguer le joueur qui recommence de quelqu'un qui a
 * trouvé le lien. Rangée avant l'envoi, pour survivre à un rechargement ; une
 * par lien, pour ne pas devenir un matricule de l'appareil.
 */
function linkProof(link: string): string {
  const tail = link.slice(-16);
  const known = storedProof();
  if (known?.link === tail && known.proof) return known.proof;
  // `getRandomValues` et non `randomUUID` : lui manque à Safari 14.
  const proof = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, '0')).join('');
  volatileProof = { link: tail, proof };
  try {
    localStorage.setItem(PROOF_KEY, JSON.stringify(volatileProof));
  } catch {
    /* sans mémoire, on ne peut recommencer que depuis cette page */
  }
  return proof;
}

export async function verifyMagicLink(link: string): Promise<FoundReply> {
  const reply = await ask(`/api/auth/verify?t=${encodeURIComponent(link)}`, { 'x-zapzap-device': linkProof(link) });
  const body = reply?.body as { error?: string } | null | undefined;
  if (reply?.status === 400 && body?.error) return { kind: 'refused' };
  return found(reply);
}

/** Regarder n'ouvre rien : le lien reste bon. `free` : il n'y a pas d'autre compte à quitter ici. */
async function peekLink(link: string): Promise<LinkPeek | { kind: 'free' } | { kind: 'refused' } | { kind: 'unreachable' }> {
  const reply = await ask('/api/auth/link/peek', { ...authHeaders(), 'x-zapzap-device': linkProof(link) }, 'POST', { link });
  const body = reply?.body as { error?: string; opens?: CodePeek['opens']; here?: CodePeek['here'] & { id: string } } | null;
  if (reply?.status === 200 && body?.opens && body.here) {
    return body.opens.id === body.here.id ? { kind: 'free' } : { kind: 'another', opens: body.opens, here: body.here };
  }
  // Le compte d'ici n'existe plus, ou a été déconnecté d'ailleurs : l'application est en train de l'apprendre.
  if (reply?.status === 401 && body?.error === 'INVALID_TOKEN') return { kind: 'free' };
  return reply?.status === 400 && body?.error ? { kind: 'refused' } : { kind: 'unreachable' };
}

/**
 * Ouvrir le lien, sauf s'il fait quitter un autre compte : on dit alors lequel, et
 * c'est au joueur de choisir.
 */
export async function followLink(link: string): Promise<FoundReply | LinkPeek> {
  const mine = storedToken();
  if (mine) {
    const peek = await peekLink(link);
    if (peek.kind !== 'free') return peek;
  }
  const reply = await verifyMagicLink(link);
  // Un autre onglet a pu ranger un compte ici pendant l'aller-retour. La preuve permet de redemander.
  return reply.kind === 'known' && storedToken() !== mine ? followLink(link) : reply;
}

function found(reply: { status: number; body: unknown } | null): FoundReply {
  const body = reply?.body as { token?: string; user?: PublicUser } | null | undefined;
  if (reply?.status === 200 && body?.token && body.user?.id) {
    return { kind: 'known', token: body.token, user: body.user };
  }
  return { kind: 'unreachable' };
}

/** Compte en main : que ce navigateur sache le retrouver. Rend le statut, `null` sans réponse. */
export async function postHandoff(): Promise<number | null> {
  return fetch('/api/auth/handoff', { method: 'POST', headers: authHeaders() }).then(
    (res) => res.status,
    () => null,
  );
}

/** Stockage vide : le compte que ce navigateur tenait, ou celui de Safari pour l'application installée. */
export async function claimHandoff(): Promise<FoundReply> {
  const reply = await ask('/api/auth/handoff/claim', { 'x-zapzap-device': isInstalled() ? 'app' : 'browser' }, 'POST');
  const body = reply?.body as { error?: string; signedOut?: boolean } | null | undefined;
  if (reply?.status === 404 && body?.error === 'NO_HANDOFF') return { kind: 'refused', signedOut: body.signedOut === true };
  return found(reply);
}

/** Un code recopié : à qui il est, et ce que l'on quitterait en l'ouvrant. */
export interface CodePeek {
  /** Sans identifiant : un compte que le lien va créer. */
  opens: { id: string | null; pseudo: string; games: number };
  here: { games: number; playing: boolean };
}
export type LinkPeek = { kind: 'another' } & CodePeek;

/** La réponse, ou un échec que l'écran saura dire. */
const askAuth = async <T>(path: string, headers: Record<string, string>, json?: unknown): Promise<T> =>
  answered<T>(await ask(`/api/auth/${path}`, headers, 'POST', json));

/** Ce que le serveur garde de lui, à emporter. */
export const fetchMyData = async (): Promise<unknown> => answered(await ask('/api/me/data', authHeaders()));

/** Le corps d'une réponse, ou un `ApiFailure` qui dit pourquoi il n'y en a pas. */
function answered<T>(reply: { status: number; body: unknown } | null): T {
  if (!reply) throw new ApiFailure('OFFLINE');
  if (reply.status !== 200) {
    throw new ApiFailure(((reply.body as { error?: string } | null)?.error ?? 'INTERNAL') as ErrorKey);
  }
  return reply.body as T;
}

/** « Afficher un code » : le précédent s'éteint. */
export const showCode = () => askAuth<{ id: string; code: string }>('code', authHeaders());

/** Regarder n'ouvre rien : le code reste bon. */
export const peekCode = (code: string) => askAuth<CodePeek>('code/peek', authHeaders(), { code });

/**
 * Ouvrir le compte. La preuve permet de redemander une réponse perdue ; elle ne
 * retient que la fin du code, qui n'ouvre rien à elle seule.
 */
export const openAccountCode = (code: string) =>
  askAuth<Opened>(
    'code/open',
    { 'x-zapzap-device': linkProof(`code:${code.replace(/[\s-]/g, '').slice(-4).toUpperCase()}`) },
    { code },
  );

/**
 * « Déconnecter les autres appareils », en deux temps : un jeton neuf d'abord, à
 * ranger, puis les autres se ferment. Une réponse perdue ne coûte ainsi jamais la
 * clé de cet appareil. Voir server/src/auth/devices.ts.
 */
export const freshToken = () => askAuth<{ token: string }>('devices/token', authHeaders());
/** `socket` : la connexion temps réel d'ici, que le serveur laisse ouverte. */
export const signOutOthers = (socket: string | undefined) =>
  askAuth<{ ok: true }>('devices/sign-out-others', authHeaders(), { socket });

/** Ce que devient un code affiché ici. `null` : pas de réponse, on ne sait pas. */
export async function codeState(id: string): Promise<'live' | 'used' | 'gone' | null> {
  const reply = await ask(`/api/auth/code/${id}`, authHeaders());
  const body = reply?.body as { state?: 'live' | 'used' | 'gone'; error?: string } | null | undefined;
  if (body?.error === 'NO_CODE' || body?.error === 'INVALID_TOKEN') return 'gone';
  return reply?.status === 200 ? (body?.state ?? null) : null;
}
