/**
 * La sonde du banc de charge, préchargée dans le serveur mesuré (`node --import`).
 *
 * Elle mesure de l'intérieur ce que /proc ne dit pas : le retard de la boucle
 * d'événements, la mémoire vivante, et les tours joués par le minuteur. Le code
 * du serveur n'en sait rien et n'est pas modifié.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';

const RESOLUTION_MS = 10;
const boucle = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
boucle.enable();

/*
 * Un minuteur de tour qui va à son terme joue à la place de quelqu'un : il est
 * annulé dès que le joueur agit. On le reconnaît à sa durée, que le banc choisit
 * exprès pour qu'aucun autre minuteur du processus ne la porte.
 */
const TOUR_MS = Number(process.env.TURN_TIMEOUT_MS);
let toursAuMinuteur = 0;
const armer = globalThis.setTimeout;
globalThis.setTimeout = Object.defineProperties((rappel, duree, ...reste) => {
  if (duree !== TOUR_MS) return armer(rappel, duree, ...reste);
  return armer(() => {
    toursAuMinuteur++;
    rappel(...reste);
  }, duree);
}, Object.getOwnPropertyDescriptors(armer));

const retard = (ns) => ns / 1e6 - RESOLUTION_MS;

process.on('message', (demande) => {
  if (demande !== 'zero' && demande !== 'lire') return;
  // Le retard d'abord : le ramasse-miettes forcé qui suit le fausserait.
  const mesure = {
    retard_p50_ms: retard(boucle.percentile(50)),
    retard_p99_ms: retard(boucle.percentile(99)),
    retard_max_ms: retard(boucle.max),
    tours_au_minuteur: toursAuMinuteur,
  };
  globalThis.gc?.();
  const memoire = process.memoryUsage();
  process.send({
    [demande === 'zero' ? 'depart' : 'sonde']: {
      ...mesure,
      tas_mo: memoire.heapUsed / 1048576,
      externe_mo: memoire.external / 1048576,
    },
  });
  setImmediate(() => boucle.reset());
});
// Le canal vers le banc ne doit pas empêcher le serveur de s'arrêter.
process.channel?.unref();
