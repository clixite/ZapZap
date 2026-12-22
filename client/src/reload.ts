import { lazy, type ComponentType } from 'react';
import type { Phase } from '@zapzap/shared';
import { accountKept, storedToken } from './api';

const KEY = 'zapzap.reloaded';
/** Deux rechargements rapprochés ne règlent plus rien : c'est une boucle. */
const COOLDOWN_MS = 5 * 60_000;

/**
 * Le compte ne vit-il que dans cette page ? La recharger le perdrait pour de bon.
 */
const wouldLoseAccount = (): boolean => storedToken() !== null && !accountKept();

/**
 * Recharger de nous-mêmes, une seule fois.
 *
 * Rend `false` quand il ne faut pas : on vient de le faire et cela n'a rien
 * changé, on ne peut pas s'en souvenir (stockage refusé, donc aucun moyen
 * d'arrêter une boucle), le compte y resterait, ou le réseau manque et la page
 * serait remplacée par celle du navigateur. À l'appelant, alors, de le dire au
 * joueur.
 */
export function reloadOnce(): boolean {
  if (navigator.onLine === false || wouldLoseAccount()) return false;
  try {
    const last = Number(sessionStorage.getItem(KEY));
    if (Date.now() - last < COOLDOWN_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

const SOUGHT = 'zapzap.soughtVersion';

/** A-t-on déjà rechargé pour ce protocole ? Sans moyen de s'en souvenir, c'est oui : rien n'arrêterait la boucle. */
export function alreadySought(version: number): boolean {
  try {
    return Number(sessionStorage.getItem(SOUGHT)) >= version;
  } catch {
    return true;
  }
}

/**
 * Recharger pour obtenir ce protocole-là, une fois et jamais deux.
 *
 * La page peut revenir aussi ancienne qu'avant, si un intermédiaire l'a gardée :
 * on joue alors avec elle.
 */
export function reloadFor(version: number): void {
  if (navigator.onLine === false || alreadySought(version)) return;
  try {
    sessionStorage.setItem(SOUGHT, String(version));
  } catch {
    return;
  }
  window.location.reload();
}

/**
 * Un écran chargé à la demande, dont le fichier peut avoir disparu.
 *
 * Chaque publication change le nom des fichiers. Une page ouverte avant réclame
 * l'ancien, qui n'existe plus : c'est l'invité arrivé par un lien, sans service
 * worker, qui n'aurait jamais vu l'écran de fin de sa partie. Recharger donne la
 * nouvelle version, au même endroit.
 *
 * Fait ici plutôt que sur l'événement `vite:preloadError` : lui se déclenche
 * aussi pour un simple préchargement ou une traduction, et recharger en plein
 * tour pour cela coûterait plus que le mal.
 */
export function lazyScreen(load: () => Promise<{ default: ComponentType }>) {
  return lazy(() =>
    load().catch((cause: unknown) => {
      if (!reloadOnce()) throw cause;
      // La page s'en va : ne rien rendre d'ici là, surtout pas une erreur.
      return new Promise<never>(() => {});
    }),
  );
}

/** Les premières secondes d'une page, tant que personne n'y a rien fait. */
const LAUNCH_MS = 30_000;
const startedAt = Date.now();
let touched = false;
if (typeof window !== 'undefined') {
  for (const gesture of ['pointerdown', 'keydown']) {
    window.addEventListener(gesture, () => (touched = true), { capture: true, once: true });
  }
}

/** Une manche se joue : recharger ferait perdre la sélection, et du temps de jeu. */
export function inRound(phase: Phase | undefined): boolean {
  return phase === 'dealing' || phase === 'playing';
}

/**
 * Peut-on recharger sans rien faire perdre au joueur ?
 *
 * Les premières secondes ne suffisaient pas à le dire : rouvrir l'application
 * sur son tour, après une notification, c'est choisir une carte tout de suite —
 * et la voir se déselectionner quand la nouvelle version arrivait.
 */
export function mayReload(phase: Phase | undefined): boolean {
  if (wouldLoseAccount()) return false;
  return !inRound(phase) || (!touched && Date.now() - startedAt < LAUNCH_MS);
}
