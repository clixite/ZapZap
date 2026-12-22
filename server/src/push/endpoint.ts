/**
 * Les services de push auxquels ce serveur accepte d'écrire.
 *
 * L'adresse d'un abonnement est fabriquée par le navigateur, mais elle nous
 * arrive par le client : c'est une donnée du réseau comme une autre, et c'est
 * le serveur qui ouvrira la connexion. On ne la croit donc que si elle mène
 * chez l'un des opérateurs que les navigateurs utilisent réellement. La liste
 * est courte parce que chaque navigateur n'en a qu'un, et stable parce que
 * chacun publie le sien :
 *
 *  - Google (Chrome, Edge sur Android, Samsung Internet, Opera, Brave) :
 *    `kFcmEndpoint` de Chromium, components/push_messaging ; le second hôte est
 *    celui de ses canaux de préversion ;
 *  - Mozilla (Firefox) : documentation d'autopush ;
 *  - Apple (Safari, applications installées sur iOS) : « allow URLs from
 *    *.push.apple.com », webkit.org/blog/13878 ;
 *  - Microsoft (Edge sur Windows) : « exactly notify.windows.com or ends with
 *    .notify.windows.com », documentation WNS.
 *
 * Un navigateur nouveau avec son propre service se verra refuser l'abonnement
 * (400) : c'est ici qu'on l'ajoute, une fois son domaine vérifié.
 */
const HOSTS = new Set(['fcm.googleapis.com', 'jmt17.google.com']);
/** Ces opérateurs répartissent leurs appareils sur des sous-domaines. */
const DOMAINS = ['push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];

/**
 * L'adresse à laquelle écrire, ou `null` si elle ne mène à aucun service connu.
 *
 * On rend la forme normalisée, et c'est elle qu'il faut contacter : la
 * bibliothèque d'envoi relit l'adresse avec un autre analyseur que `URL`, et
 * deux analyseurs peuvent voir deux hôtes différents dans un même texte tordu.
 * Une fois normalisée, il n'y en a plus qu'un.
 */
export function pushServiceUrl(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  // `port` est vide pour 443 : le port par défaut est le seul admis.
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return null;
  const host = url.hostname;
  // La comparaison se fait sur une frontière de point : sans elle, n'importe
  // quel domaine dont le nom se *termine* pareil passerait.
  const known = HOSTS.has(host) || DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  return known ? url.href : null;
}
