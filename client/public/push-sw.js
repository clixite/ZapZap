/*
 * La partie du service worker qui reçoit les notifications.
 *
 * Elle vit dans un fichier à part, importé par le service worker généré : le
 * plugin PWA fabrique lui-même la mise en cache et on ne veut pas reprendre ce
 * travail à la main pour ajouter deux écouteurs.
 *
 * Deux comportements, et le second compte autant que le premier :
 *
 *  - **on affiche** la notification reçue, une ligne par table qui attend ;
 *  - **on ramène le joueur là où il était attendu** quand il la touche. Ouvrir
 *    l'accueil l'obligerait à retrouver sa table, et un onglet déjà ouvert doit
 *    être réutilisé plutôt que dupliqué — sinon on se retrouve avec cinq
 *    fenêtres du même jeu.
 */

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    // Charge utile illisible : on notifie quand même, sans détail. Mieux vaut
    // un « à vous de jouer » nu que rien du tout.
  }
  event.waitUntil(show(payload));
});

async function show(payload) {
  const tag = payload.table ? `zapzap-${payload.table}` : 'zapzap-turn';
  const id = Math.random();
  // Montrer d'abord, ranger ensuite : Apple retire l'abonnement à qui reçoit un
  // message sans rien montrer. https://webkit.org/blog/16535/meet-declarative-web-push/
  await self.registration.showNotification(payload.title || 'ZapZap', {
    body: payload.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    // La nouvelle remplace l'ancienne de la même table.
    tag,
    // L'appareil vient de sonner pour une autre table : celle-ci s'ajoute sans bruit.
    renotify: !payload.silent,
    ...(payload.silent && { silent: true }),
    data: { url: payload.url || '/', id },
  });
  await Promise.allSettled([dropOlder(tag, id), showCount(payload.waiting)]);
}

/**
 * Retire les notifications précédentes de la même table.
 *
 * Chrome et Firefox l'ont déjà fait, sur la foi de l'étiquette. Safari ne s'en
 * sert pas pour remplacer (https://bugs.webkit.org/show_bug.cgi?id=258922). On
 * attend de voir la nouvelle dans la liste avant de toucher aux autres : iOS met
 * parfois un instant à l'y mettre.
 */
async function dropOlder(tag, id) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const shown = await self.registration.getNotifications({ tag });
    if (shown.some((notification) => notification.data?.id === id)) {
      for (const notification of shown) if (notification.data?.id !== id) notification.close();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** La pastille de l'icône, là où elle existe : iPhone, iPad, et les ordinateurs où l'application est installée. */
async function showCount(waiting) {
  if (typeof waiting === 'number') await self.navigator.setAppBadge?.(waiting);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(goTo((event.notification.data && event.notification.data.url) || '/'));
});

/**
 * On navigue une fenêtre existante : le joueur retrouve sa session, son compte
 * et sa connexion, au lieu d'en ouvrir une seconde. De préférence celle qui
 * montre déjà la table — à une adresse près : Safari donne celle du chargement,
 * pas celle d'aujourd'hui, d'où la navigation dans tous les cas. Une fenêtre que
 * ce service worker ne contrôle pas ne se navigue pas : elle ne compte pas.
 */
async function goTo(target) {
  const windows = await self.clients.matchAll({ type: 'window' });
  const client = windows.find(({ url }) => new URL(url).pathname === target) || windows[0];
  if (!client) return self.clients.openWindow(target);
  client.navigate(target).catch(() => {});
  return client.focus();
}
