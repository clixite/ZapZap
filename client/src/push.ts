import { useEffect, useState } from 'react';
import { locale as currentLocale } from './i18n';
import { storedToken } from './api';
import { pushNeedsInstall } from './install';
import { keepTrying, type Retrying } from './retry';

/**
 * S'abonner aux notifications « c'est à vous ».
 *
 * Deux principes qui décident de tout le reste :
 *
 *  1. **L'autorisation se demande après avoir expliqué pourquoi.** Un navigateur
 *     ne pose la question qu'une fois : demander à l'ouverture, avant que le
 *     joueur ne sache ce que l'application fait, c'est se faire refuser
 *     définitivement par la moitié des gens. La demande part donc d'un bouton,
 *     dans le profil, sous une phrase qui dit à quoi ça sert.
 *  2. **Le refus n'est pas une panne.** Tout ici échoue en silence : pas de
 *     service worker, permission refusée, service de push injoignable — le jeu
 *     fonctionne exactement pareil, il faut simplement rouvrir l'application
 *     pour voir son tour arriver.
 */

export type PushState =
  | 'unsupported'
  /** Safari sur iPhone : possible, mais seulement depuis l'écran d'accueil. */
  | 'install'
  | 'default'
  | 'granted'
  | 'denied';

/** Ce navigateur sait-il s'abonner, ici et maintenant ? */
function canSubscribe(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function pushState(): PushState {
  if (typeof window === 'undefined') return 'unsupported';
  if (!canSubscribe()) return pushNeedsInstall() ? 'install' : 'unsupported';
  return Notification.permission as PushState;
}

/**
 * La clé publique du serveur, en octets — c'est ce que `subscribe` attend.
 *
 * Le type de retour est explicite : `Uint8Array.from` produit un tableau adossé
 * à un `ArrayBufferLike`, que TypeScript refuse là où la spécification exige un
 * `ArrayBuffer`. On alloue donc le tampon nous-mêmes.
 */
function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Le statut de la réponse, ou `null` s'il n'y en a pas eu. */
async function post(path: string, token: string, body: unknown): Promise<number | null> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return res.status;
  } catch {
    return null;
  }
}

/** Sous quel compte l'appareil est abonné : la fin du jeton, comme pour le profil rangé. */
const OWNER_KEY = 'zapzap.push-owner';
let owner: string | null = null;

function knownOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY) ?? owner;
  } catch {
    return owner;
  }
}

function rememberOwner(token: string): void {
  owner = token.slice(-16);
  try {
    localStorage.setItem(OWNER_KEY, owner);
  } catch {
    /* sans mémoire, on le redira à la prochaine ouverture : c'est sans effet */
  }
}

/** Abonner cet appareil au nom du compte présent. */
async function present(subscription: globalThis.PushSubscription): Promise<number | null> {
  const token = storedToken();
  if (!token) return 401;
  const status = await post('/api/push/subscribe', token, {
    subscription: subscription.toJSON(),
    locale: currentLocale(),
  });
  if (status === 200) rememberOwner(token);
  // Le compte a changé pendant l'aller-retour, et rien ne dit lequel des deux
  // appels le serveur a traité en dernier : on le lui redit.
  if (status === 200 && token !== storedToken()) void followAccount();
  return status;
}

let following: Retrying | null = null;

/**
 * Les notifications suivent le compte.
 *
 * L'abonnement appartient au navigateur. Sans ceci, changer de compte laissait
 * le serveur écrire ici au nom du précédent, et jamais pour le nouveau.
 *
 * Sans effet si l'appareil n'est pas abonné, ou l'est déjà pour ce compte. On
 * insiste tant que le serveur ne répond pas : c'est l'ancien compte qui recevrait
 * ses notifications ici entre-temps.
 */
export async function followAccount(): Promise<void> {
  following?.stop();
  const token = storedToken();
  if (!token || pushState() !== 'granted' || knownOwner() === token.slice(-16)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;
    following?.stop();
    following = keepTrying(
      () => present(subscription),
      (status) => status !== null && status < 500 && status !== 429,
    );
  } catch {
    /* navigateur qui refuse : rien n'arrive ici, pour personne */
  }
}

/**
 * Demande l'autorisation puis enregistre l'appareil.
 *
 * Rend `true` seulement si tout a abouti : l'appelant peut donc afficher un
 * état franc — abonné ou pas — sans avoir à deviner.
 */
export async function enablePush(): Promise<boolean> {
  if (!canSubscribe()) return false;

  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') return false;

  try {
    const registration = await navigator.serviceWorker.ready;
    const res = await fetch('/api/push/key');
    if (!res.ok) return false;
    const { key } = (await res.json()) as { key: string };

    // Un abonnement existant est réutilisé : en redemander un second au même
    // navigateur échoue si la clé du serveur a changé, et le message d'erreur
    // n'apprendrait rien au joueur.
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        // Obligatoire depuis Chrome 52 : on ne peut pas envoyer de notification
        // silencieuse, et c'est tant mieux.
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(key),
      }));

    return (await present(subscription)) === 200;
  } catch {
    return false;
  }
}

/** Coupe les notifications sur cet appareil, des deux côtés. */
export async function disablePush(): Promise<void> {
  if (!canSubscribe()) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;
    const token = storedToken();
    if (token) await post('/api/push/unsubscribe', token, { endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  } catch {
    /* rien à couper, ou navigateur qui refuse : sans conséquence */
  }
}

/** Cet appareil est-il déjà abonné ? */
export async function isSubscribed(): Promise<boolean> {
  if (pushState() !== 'granted') return false;
  try {
    const registration = await navigator.serviceWorker.ready;
    return (await registration.pushManager.getSubscription()) !== null;
  } catch {
    return false;
  }
}

/** L'état de l'abonnement, suivi pour un écran de réglages. */
export function usePushSubscription(): { state: PushState; subscribed: boolean; refresh: () => void } {
  const [state, setState] = useState<PushState>(pushState);
  const [subscribed, setSubscribed] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setState(pushState());
    void isSubscribed().then((yes) => alive && setSubscribed(yes));
    return () => {
      alive = false;
    };
  }, [tick]);

  return { state, subscribed, refresh: () => setTick((t) => t + 1) };
}
