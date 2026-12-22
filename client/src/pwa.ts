import { create } from 'zustand';
import { registerSW } from 'virtual:pwa-register';
import { alreadySought, reloadFor } from './reload';
import { whenOutdated } from './socket';

/**
 * La mise à jour de l'application.
 *
 * Une PWA installée ne se met pas à jour comme un site : le service worker sert
 * les fichiers déjà en cache, et une nouvelle version peut rester ignorée
 * pendant des jours. Deux règles règlent la question :
 *
 *  1. **On cherche une nouvelle version à chaque ouverture.** Le navigateur ne
 *     le fait de lui-même qu'au chargement initial du service worker ; sur un
 *     téléphone, l'application n'est presque jamais rechargée — elle est
 *     rouverte. On interroge donc le serveur à chaque retour au premier plan.
 *  2. **On l'applique tout seul.** Recharger est instantané et le joueur n'a
 *     rien à décider : ce n'est pas un choix, c'est un détail d'installation.
 *     **Au lancement, c'est tout de suite** — c'est là qu'on veut la certitude
 *     de jouer la dernière version. Dès qu'on a touché l'écran, ou passé les
 *     premières secondes, une manche en cours se termine d'abord : recharger y
 *     effacerait la sélection de cartes pendant que le tour s'écoule. Voir
 *     `mayReload`.
 *
 * Et quand le serveur dit parler un protocole plus récent, on cherche sans
 * attendre d'être rouvert. La suite est la même. Voir `seekUpdate`.
 *
 * Le mode `prompt` du plugin est conservé exprès : c'est lui qui laisse
 * l'application décider *quand* basculer. En `autoUpdate`, les fichiers
 * changeraient sous les pieds du joueur au milieu d'une manche.
 */
interface PwaState {
  /** Une nouvelle version est téléchargée et attend un rechargement. */
  updateReady: boolean;
  /** Recharge sur la nouvelle version. */
  apply: () => void;
}

let doUpdate: ((reload?: boolean) => Promise<void>) | undefined;
let look: (() => void) | undefined;
let seeking: ReturnType<typeof setTimeout> | undefined;

/**
 * Le temps sur lequel s'étalent les mises à jour demandées par le serveur.
 *
 * Il les demande à sa mise en ligne, à tout le monde à la fois. Cent cinquante
 * kilo-octets chacune : cinq mille applications en demanderaient sept cents
 * mégaoctets à la seconde où elles reviennent toutes à table.
 */
const SEEK_SPREAD_MS = 5 * 60_000;

export const usePwa = create<PwaState>(() => ({
  updateReady: false,
  apply: () => {
    void doUpdate?.(true);
  },
}));

/**
 * Le serveur parle un protocole plus récent que cette page.
 *
 * Installée, l'application cherche la version qui va avec. Un navigateur qui
 * n'installe rien tient sa page du réseau : la recharger suffit. Entre les deux
 * — un service worker aux commandes, mais injoignable —, recharger rendrait la
 * même page, et l'on attend.
 */
function seekUpdate(version: number): void {
  if (seeking) return;
  seeking = setTimeout(() => {
    seeking = undefined;
    if (look) return look();
    if (navigator.serviceWorker?.controller || alreadySought(version)) return;
    usePwa.setState({ updateReady: true, apply: () => reloadFor(version) });
  }, Math.random() * SEEK_SPREAD_MS);
}

export function initPwa(): void {
  if (typeof window === 'undefined') return;
  whenOutdated(seekUpdate);
  doUpdate = registerSW({
    onNeedRefresh() {
      usePwa.setState({ updateReady: true });
    },
    onRegisteredSW(_url, registration) {
      if (!registration) return;

      /*
       * Chercher une nouvelle version à chaque ouverture.
       *
       * `update()` va interroger le serveur pour le script du service worker ;
       * s'il a changé, l'installation démarre et `onNeedRefresh` suit. L'appel
       * est bon marché — une requête conditionnelle — et il est le seul moyen
       * de découvrir une publication sans que le joueur ait rechargé la page.
       */
      look = () => {
        if (document.visibilityState === 'visible') void registration.update().catch(() => {});
      };
      look();
      document.addEventListener('visibilitychange', look);
      // Et pendant les longues sessions ouvertes, un contrôle horaire : une
      // table qui reste ouverte tout un après-midi doit finir par se mettre à
      // jour elle aussi.
      setInterval(look, 60 * 60_000);
    },
  });
}
