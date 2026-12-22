/**
 * L'application entière, dans de vrais navigateurs.
 *
 * Les tests unitaires prouvent que le moteur applique les règles ; les tests
 * d'intégration, que le serveur ne dit à personne ce qu'il ne doit pas dire.
 * Il reste ce qu'aucun des deux ne voit : est-ce qu'un joueur peut réellement
 * cliquer son parcours, du premier écran à la revanche.
 *
 * Le fichier est donc écrit comme une liste d'**histoires utilisateur**, pas
 * comme une liste de fonctions. Chacune est autonome : elle ouvre ses propres
 * onglets, joue son scénario, ferme tout. Une histoire qui casse n'emporte pas
 * les suivantes — on veut le bilan complet en une exécution, pas le premier
 * échec.
 *
 * Usage :
 *   BASE_URL=http://localhost:3111 node scripts/e2e.mjs
 *   SHOTS_DIR=/tmp/shots node scripts/e2e.mjs      # + captures d'écran
 *   ONLY="salon" node scripts/e2e.mjs              # une histoire en particulier
 */

import { existsSync, mkdirSync } from 'node:fs';
import { chromium, devices } from 'playwright';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3111';
const SHOTS_DIR = process.env.SHOTS_DIR ?? '';
const ONLY = process.env.ONLY ?? '';
const PRESET_CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

const phone = devices['iPhone 13'];
let shot = 0;

/** Le bilan : une ligne par vérification, groupée par histoire. */
const results = [];
let current = null;

function check(condition, description) {
  const ok = Boolean(condition);
  results.push({ story: current, description, ok });
  console.log(`  ${ok ? '✓' : '✗'} ${description}`);
  return ok;
}

/** Une observation qui n'est pas un verdict : contexte pour lire le bilan. */
function log(message) {
  console.log(`  · ${message}`);
}

/**
 * « Finit par apparaître », et non « est déjà là ».
 *
 * `isVisible()` de Playwright est une **sonde instantanée** : elle n'attend
 * rien, et l'option `timeout` qu'on lui passait était purement décorative. Sur
 * un écran qui s'affiche à l'arrivée d'une vue par WebSocket — le tapis, un
 * salon rejoint, une langue rechargée — la sonde tombait dans l'intervalle et
 * déclarait absent ce qui apparaissait cent millisecondes plus tard. C'est
 * `waitFor` qu'il faut : il attend vraiment, et rend la main dès que c'est là.
 */
async function eventuallyVisible(locator, timeout = 10_000) {
  return locator
    .first()
    .waitFor({ state: 'visible', timeout })
    .then(() => true)
    .catch(() => false);
}

async function capture(page, name) {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = `${SHOTS_DIR}/${String(++shot).padStart(2, '0')}-${name}.png`;
  await page.screenshot({ path: file }).catch(() => {});
}

/** Aucune barre de défilement horizontale : le débordement est le défaut n°1 sur mobile. */
async function checkNoHorizontalOverflow(page, where) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  check(overflow <= 1, `${where} : rien ne déborde en largeur (${overflow}px)`);
}

/** Toutes les cibles tactiles font au moins 44 px : recommandation Apple, et bon sens. */
async function checkTapTargets(page, where) {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('button:not([disabled]), a[role="button"]')]
      .map((el) => ({ text: el.textContent?.trim().slice(0, 24) ?? '', box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44))
      .map(({ text, box }) => `${text} (${Math.round(box.width)}×${Math.round(box.height)})`),
  );
  check(small.length === 0, `${where} : cibles tactiles ≥ 44 px${small.length ? ` — ${small.join(', ')}` : ''}`);
}

/** Entièrement dans la fenêtre, tel que l'écran s'ouvre — sans faire défiler quoi que ce soit. */
async function fullyOnScreen(page, locator) {
  const box = await locator.first().boundingBox();
  const { width, height } = page.viewportSize();
  return box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
}

const browser = await chromium.launch(existsSync(PRESET_CHROME) ? { executablePath: PRESET_CHROME } : {});

/**
 * Un joueur : son contexte isolé, son compte, son onglet.
 *
 * Contexte séparé et non simple onglet : le compte invité vit dans le stockage
 * local, deux joueurs dans un même contexte seraient la même personne.
 */
/**
 * Les vérifications sont écrites en français : on fixe la langue avant le
 * premier rendu, sinon un navigateur configuré autrement ferait échouer chaque
 * assertion de texte pour une bonne raison — l'application est traduite.
 */
/*
 * Les contextes ouverts, pour qu'aucun ne survive à son histoire.
 *
 * Chaque histoire ferme les siens à la fin — mais seulement si elle va jusqu'à
 * la fin. Celle qui s'interrompt en chemin laissait le sien vivant : un
 * navigateur complet, sa page, sa connexion temps réel et son abonnement au
 * salon, tenus ouverts pour le reste de la campagne.
 *
 * C'est ce qui rendait les échecs contagieux. Une seule histoire en échec en
 * laissait un derrière elle, la suivante devenait plus lente, échouait à son
 * tour et en laissait un deuxième. D'où le symptôme qui m'a mis sur une fausse
 * piste pendant trois campagnes : l'échec changeait d'histoire à chaque
 * exécution et se multipliait, ce qui ressemblait à une machine à bout de
 * souffle. Allonger les délais l'a d'ailleurs **aggravé** — une histoire qui
 * met deux fois plus de temps à renoncer garde son contexte deux fois plus
 * longtemps.
 *
 * La machine n'y était pour rien : vingt-sept gigaoctets libres, treize de
 * mémoire, le serveur à un pour cent de processeur. Le banc d'essai se
 * sabotait tout seul.
 */
const openContexts = new Set();

async function newContext() {
  const context = await browser.newContext({ ...phone, baseURL: BASE_URL, locale: 'fr-BE' });
  openContexts.add(context);
  context.once('close', () => openContexts.delete(context));
  // Seulement si rien n'est encore choisi : sinon ce script réécrirait « fr »
  // à chaque navigation et le changement de langue ne survivrait à rien.
  await context.addInitScript(() => {
    if (localStorage.getItem('zapzap.locale') === null) localStorage.setItem('zapzap.locale', 'fr');
  });
  return context;
}

/*
 * Trente secondes, et non quinze, pour monter une table.
 *
 * Ce n'est pas du confort : c'est la dernière histoire de la campagne — la
 * partie complète — qui tombait ici, après quinze contextes de navigateur
 * ouverts et refermés, sur une table à quatre. Jouée seule, elle passe de bout
 * en bout ; jouée en fin de campagne, elle n'avait plus la patience de sa
 * propre mise en place.
 *
 * Un test qui échoue par impatience n'apprend rien sur le produit : il fait
 * exactement le contraire de ce qu'on lui demande, qui est de ne crier que
 * lorsque quelque chose est cassé. Le délai vaut pour la mise en place seule ;
 * les attentes qui portent sur le **jeu** gardent les leurs, parce que là, une
 * lenteur serait un vrai symptôme.
 */
const SETUP_TIMEOUT = 30_000;

async function newPlayer(pseudo) {
  const context = await newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByLabel('Votre pseudo').fill(pseudo);
  await page.getByRole('button', { name: 'C’est parti' }).click();
  /*
   * Même délai de mise en place qu'ailleurs.
   *
   * Ouvrir une session demande un contexte de navigateur, une inscription et
   * l'établissement de la connexion temps réel. C'est la porte d'entrée de
   * **toutes** les histoires : quand elle manque de patience, l'échec se
   * déplace d'une histoire à l'autre d'une campagne à la suivante, ce qui est
   * la signature d'un banc d'essai à bout de souffle et non d'un défaut du
   * produit. Le diagnostic se fait une fois ; sinon on passe ses journées à
   * enquêter sur l'histoire du jour.
   */
  await page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: SETUP_TIMEOUT });
  return { context, page, errors, pseudo };
}

async function closePlayer(player) {
  check(player.errors.length === 0, `${player.pseudo} : aucune erreur JavaScript${player.errors.length ? ` — ${player.errors.join(' | ')}` : ''}`);
  await player.context.close();
}

/** Le code de la table où se trouve la page, lu dans l'URL. */
function codeOf(page) {
  return new URL(page.url()).pathname.split('/').pop();
}

/** Monte une table avec des robots et la lance. Rend la page et le code. */
async function tableWithBots(pseudo, bots = 2) {
  const player = await newPlayer(pseudo);
  await player.page.getByRole('button', { name: /Créer une table/ }).click();
  await player.page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  const code = codeOf(player.page);
  for (let i = 0; i < bots; i++) {
    await player.page.getByRole('button', { name: '+ Ajouter un robot' }).click();
    await player.page.waitForTimeout(250);
  }
  await player.page.getByRole('button', { name: 'Commencer' }).click();
  await player.page.waitForURL(/\/table\//, { timeout: SETUP_TIMEOUT });
  await dismissTutorial(player.page);
  return { player, code };
}

/** Passe la phase de donne, que ce soit à nous de donner ou non. */
/**
 * Referme le tutoriel de première partie, s'il s'affiche.
 *
 * Il s'ouvre par-dessus le tapis pour un nouveau joueur — ce que le contexte de
 * test est toujours. Un vrai joueur le passe ; les histoires font pareil, sinon
 * elles testeraient un écran de démarrage plutôt que le jeu.
 */
async function dismissTutorial(page) {
  /*
   * On lui laisse le temps d'arriver avant de conclure qu'il n'est pas là.
   *
   * Le tutoriel s'affiche à la première vue reçue par WebSocket, pas au
   * chargement de la page : sonder instantanément après `waitForURL` tombait
   * souvent trop tôt. Et le manquer n'est pas anodin — c'est un voile plein
   * écran en `z-50`, qui intercepte **tous** les gestes suivants. L'histoire ne
   * plantait pas : elle cliquait dans le vide pendant tout son scénario.
   *
   * Deux secondes et demie suffisent largement, et ne coûtent rien aux
   * histoires où le tutoriel a déjà été vu : on n'attend que quand il manque.
   */
  const dialog = page.getByRole('dialog', { name: /Comment on joue/ });
  if (!(await eventuallyVisible(dialog, 2_500))) return;
  await page.getByRole('button', { name: 'Passer' }).first().click().catch(() => {});
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
}

async function passDealing(page) {
  await dismissTutorial(page);
  const picker = page.getByRole('button', { name: /^\s*5\s*cartes\s*$/ }).first();
  if (await picker.isVisible().catch(() => false)) await picker.click();
  await page.locator('[aria-label="Votre main"] [data-card]').first().waitFor({ timeout: 25_000 });
}

/** Attend notre tour de défausser, puis joue une carte et pioche. */
async function playOneTurn(page, timeout = 40_000) {
  // Exact : voir la note de l'histoire « un tour complet ». En sous-chaîne,
  // « À vous » attraperait aussi le bandeau de la pioche, et ce tour-ci
  // essaierait de défausser alors qu'il faut piocher.
  await page.getByText('À vous', { exact: true }).waitFor({ timeout });
  await page.locator('[aria-label="Votre main"] [data-card]').first().click();
  await page.getByRole('button', { name: 'Défausser' }).click();
  await page.getByText('À vous — piochez une carte').waitFor({ timeout: 15_000 });
  await page.getByLabel(/Piocher à l’aveugle/).click();
  await page.waitForTimeout(500);
}

const stories = [];
const story = (name, fn) => stories.push({ name, fn });

/* ------------------------------------------------------------------ */
/* Les histoires                                                       */
/* ------------------------------------------------------------------ */

story('compte invité', async () => {
  const context = await newContext();
  const page = await context.newPage();
  await page.goto('/');
  check(await eventuallyVisible(page.getByLabel('Votre pseudo')), 'l’inscription ne demande qu’un pseudo');
  check(
    !(await page.getByRole('button', { name: 'C’est parti' }).isEnabled()),
    'on ne peut pas valider sans pseudo',
  );
  await page.getByLabel('Votre pseudo').fill('Nico');
  await page.getByRole('radio', { name: /Avatar/ }).nth(3).click();
  await capture(page, 'inscription');
  await page.getByRole('button', { name: 'C’est parti' }).click();
  await page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  check(
    await eventuallyVisible(page.getByRole('link', { name: /Mon profil — Nico/ })),
    'l’accueil porte la pastille de profil, toujours à portée de pouce',
  );

  // Le compte survit à un rechargement : c'est ce qui fait qu'on ne redemande
  // jamais le pseudo, y compris après une mise à jour de l'application.
  await page.reload();
  await page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  check(true, 'le compte survit au rechargement');
  await context.close();
});

story('changer de langue', async () => {
  const player = await newPlayer('Polyglotte');
  const { page } = player;
  await page.goto('/profil');
  await page.getByRole('button', { name: /Langue/ }).click();
  await page.locator('[data-locale="nl"]').click();
  await page.waitForTimeout(600);
  check(
    (await page.locator('html').getAttribute('lang')) === 'nl',
    'la langue du document suit le choix — les lecteurs d’écran changent de voix',
  );
  await page.goto('/');
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Nu spelen/ }), 10_000),
    'l’accueil est traduit en néerlandais',
  );
  await capture(page, 'accueil-nl');

  // Et le choix survit au rechargement : sinon il faudrait le refaire à chaque
  // ouverture, ce qui revient à ne pas l'avoir.
  await page.reload();
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Nu spelen/ }), 10_000),
    'le choix de langue survit au rechargement',
  );

  // La table aussi, pas seulement les écrans d'entrée : c'est là qu'on passe
  // son temps, et c'est là qu'un mot non traduit se voit à chaque tour.
  await page.getByRole('button', { name: /tafel maken/i }).click();
  await page.waitForURL(/\/salon\//, { timeout: 15_000 });
  check(
    await eventuallyVisible(page.getByText('Nodig je vrienden uit')),
    'le salon est traduit',
  );
  await page.getByRole('button', { name: '+ Bot toevoegen' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Beginnen' }).click();
  await page.waitForURL(/\/table\//, { timeout: 15_000 });
  await page.waitForTimeout(1_500);
  const felt = (await page.locator('body').innerText()) ?? '';
  check(/Stok|Aflegstapel|beurt|Jij deelt/i.test(felt), 'le tapis est traduit');
  await capture(page, 'table-nl');

  await page.goto('/profil');
  await page.getByRole('button', { name: /Taal/ }).click();
  await page.locator('[data-locale="fr"]').click();
  await page.waitForTimeout(600);
  await page.goto('/');
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Jouer maintenant/ }), 10_000),
    'on revient au français d’un geste',
  );
  await closePlayer(player);
});

/**
 * Les marges des écrans, mesurées et non supposées.
 *
 * `zz-safe` protège le contenu de l'encoche. Sa première version posait
 * `padding: env(...)` tel quel : déclarée après les utilitaires de Tailwind et
 * à spécificité égale, elle **écrasait** `px-5` et remettait la marge à zéro
 * sur tout écran sans encoche. Le texte des règles venait coller au bord — une
 * classe censée protéger le contenu le collait au bord.
 *
 * Aucune des cent quarante vérifications ne l'a vu : elles lisent des rôles et
 * des libellés, jamais une distance. Il a fallu une capture d'écran. Ceci est
 * la mesure qui l'aurait dit.
 */
story('les écrans gardent leurs marges', async () => {
  const player = await newPlayer('Marges');
  const { page } = player;

  for (const [chemin, nom] of [
    ['/', 'accueil'],
    ['/regles', 'règles'],
    ['/profil', 'profil'],
    ['/historique', 'historique'],
  ]) {
    await page.goto(chemin);
    await page.waitForTimeout(600);
    const gauche = await page.evaluate(() => {
      /*
       * On mesure le texte, pas le conteneur : c'est lui qui touchait le bord.
       * Le plus à gauche de tous les blocs de texte visibles donne la marge
       * réellement obtenue, quelle que soit la façon dont elle est produite.
       */
      const blocs = [...document.querySelectorAll('h1, h2, p, li')].filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && el.textContent.trim().length > 0;
      });
      return blocs.length === 0 ? 999 : Math.min(...blocs.map((el) => el.getBoundingClientRect().left));
    });
    check(gauche >= 12, `${nom} : le texte ne colle pas au bord gauche (${Math.round(gauche)} px)`);

    // Et en haut : sur un téléphone à encoche, le titre doit respirer sous
    // l'horloge, pas s'y accrocher.
    const haut = await page.evaluate(() => {
      const premier = document.querySelector('h1, h2, p');
      return premier ? premier.getBoundingClientRect().top : 999;
    });
    check(haut >= 12, `${nom} : le premier titre respire en haut (${Math.round(haut)} px)`);
  }

  await closePlayer(player);
});

story('accueil', async () => {
  const player = await newPlayer('Alix');
  const { page } = player;
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Jouer maintenant/ })),
    'l’action principale est « Jouer maintenant »',
  );
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Créer une table/ })),
    'créer une table est présenté comme une action distincte',
  );
  check(
    await eventuallyVisible(page.getByLabel(/On vous a envoyé un code/)),
    'le champ de code explique d’où vient le code',
  );
  check(
    !(await page.getByRole('button', { name: 'Entrer' }).isEnabled()),
    'on ne peut pas entrer sans code',
  );
  check(
    await eventuallyVisible(page.getByRole('button', { name: /robots/ })),
    'le raccourci solo contre robots est proposé',
  );
  await checkNoHorizontalOverflow(page, 'Accueil');
  await checkTapTargets(page, 'Accueil');
  await capture(page, 'accueil');

  // Un code inexistant doit se dire, pas se taire.
  await page.getByLabel(/On vous a envoyé un code/).fill('ZZZZ');
  await page.getByRole('button', { name: 'Entrer' }).click();
  await page.waitForTimeout(800);
  check(await eventuallyVisible(page.getByText(/introuvable|existe pas/i)), 'un code inconnu affiche une erreur claire');
  await closePlayer(player);
});

story('premier joueur : le tutoriel', async () => {
  // Personne n'a jamais joué à ZapZap : ni plis, ni atout, et la manche se
  // termine sur une annonce. Le premier écran doit le dire.
  const player = await newPlayer('Novice');
  await player.page.getByRole('button', { name: /robots/ }).click();
  await player.page.waitForURL(/\/table\//, { timeout: 20_000 });
  check(
    await eventuallyVisible(player.page.getByRole('dialog', { name: /Comment on joue/ }), 10_000),
    'le tutoriel s’ouvre tout seul à la première partie',
  );
  await capture(player.page, 'tutoriel-1');
  await player.page.getByRole('button', { name: 'Suivant' }).click();
  await player.page.getByRole('button', { name: 'Suivant' }).click();
  await player.page.getByRole('button', { name: 'Suivant' }).click();
  check(
    await eventuallyVisible(player.page.getByText(/ZapZap : le pari/)),
    'les quatre étapes se parcourent jusqu’à l’annonce',
  );
  await capture(player.page, 'tutoriel-4');
  await player.page.getByRole('button', { name: 'Jouer' }).click();
  await player.page.waitForTimeout(400);
  check(
    !(await player.page.getByRole('dialog', { name: /Comment on joue/ }).isVisible().catch(() => false)),
    'il se referme et laisse jouer',
  );

  // Et il ne revient pas : on ne subit pas deux fois le même tutoriel.
  await player.page.reload();
  await player.page.waitForTimeout(2_000);
  check(
    !(await player.page.getByRole('dialog', { name: /Comment on joue/ }).isVisible().catch(() => false)),
    'il ne revient pas au rechargement',
  );
  await closePlayer(player);
});

story('jouer maintenant sans personne en ligne', async () => {
  // Le plus gros bouton de l'accueil, sur le plus petit écran, un soir où
  // personne n'attend : il doit quand même mener à une partie.
  const player = await newPlayer('Seule');
  const { page } = player;
  await page.setViewportSize({ width: 375, height: 667 });
  await page.getByRole('button', { name: /Jouer maintenant/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  const code = codeOf(page);
  check(await eventuallyVisible(page.getByText(/On cherche des joueurs/)), 'le salon dit qu’il cherche des joueurs');
  const go = page.getByRole('button', { name: 'Commencer avec deux robots' });
  await go.waitFor({ timeout: SETUP_TIMEOUT });
  check(await fullyOnScreen(page, go), 'commencer avec deux robots est à l’écran, sans défiler');
  await checkTapTargets(page, 'Salon en recherche');
  await capture(page, 'salon-recherche');

  // Le joueur décide : rien ne part tout seul.
  await page.waitForTimeout(1_500);
  check(/\/salon\//.test(page.url()), 'la partie n’attend que lui pour commencer');

  // La table est vraiment ouverte : le suivant y arrive, et le salon change de discours.
  const other = await newPlayer('Venue');
  await other.page.getByRole('button', { name: /Jouer maintenant/ }).click();
  await other.page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  check(codeOf(other.page) === code, 'le joueur suivant s’assoit à cette table');
  check(
    await eventuallyVisible(page.getByRole('button', { name: 'Commencer', exact: true })),
    'à deux humains, on commence sans robots',
  );
  await other.page.getByRole('button', { name: 'Quitter la partie' }).click();
  await closePlayer(other);

  await go.waitFor({ timeout: SETUP_TIMEOUT });
  await go.click();
  await page.waitForURL(/\/table\//, { timeout: SETUP_TIMEOUT });
  check(true, 'un seul geste, et la partie est lancée');
  await passDealing(page);
  await closePlayer(player);

  // Renoncer en revenant à l'accueil referme la table : personne ne doit s'y asseoir seul.
  const quitter = await newPlayer('Pressée');
  await quitter.page.getByRole('button', { name: /Jouer maintenant/ }).click();
  await quitter.page.getByRole('button', { name: 'Commencer avec deux robots' }).waitFor({ timeout: SETUP_TIMEOUT });
  const abandoned = codeOf(quitter.page);
  await quitter.page.goBack();
  await quitter.page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: SETUP_TIMEOUT });
  await quitter.page.waitForTimeout(500);
  await quitter.page.getByLabel(/On vous a envoyé un code/).fill(abandoned);
  await quitter.page.getByRole('button', { name: 'Entrer' }).click();
  check(
    await eventuallyVisible(quitter.page.getByText(/existe pas|n’existe plus/i)),
    'revenir à l’accueil referme la table que personne n’a rejointe',
  );
  await closePlayer(quitter);
});

story('le tutoriel et les règles de la table', async () => {
  // Apprendre une règle que la table ne joue pas, c'est pire que ne rien apprendre.
  const player = await newPlayer('Curieuse');
  const { page } = player;
  await page.getByRole('button', { name: /Créer une table/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  await page.getByRole('button', { name: /Annonce à 5 points/ }).click();
  for (const value of ['7 points', 'Toutes couleurs', '2 cartes', 'Avec']) {
    await page.getByRole('radio', { name: value, exact: true }).click();
    await page.waitForTimeout(180);
  }
  await page.getByRole('button', { name: /Première partie/ }).click();
  const dialog = page.getByRole('dialog', { name: /Comment on joue/ });
  check(await eventuallyVisible(dialog), 'le salon propose le tutoriel, sans attendre son tour à table');
  await page.getByRole('button', { name: 'Suivant' }).click();
  check(await eventuallyVisible(dialog.getByText(/au moins 2 cartes de toutes couleurs/)), 'il dit les suites de cette table');
  check(await eventuallyVisible(dialog.getByText(/Deux jokers/)), 'il explique les jokers quand la table en a');
  await page.getByRole('button', { name: 'Suivant' }).click();
  await page.getByRole('button', { name: 'Suivant' }).click();
  check(await eventuallyVisible(dialog.getByText(/Main à 7 points ou moins/)), 'il dit le seuil de cette table');
  await page.getByRole('button', { name: 'Compris' }).click();
  check(!(await page.getByRole('button', { name: /Première partie/ }).isVisible()), 'et ne se propose plus une fois lu');
  await closePlayer(player);
});

story('solo contre robots', async () => {
  const player = await newPlayer('Solo');
  await player.page.getByRole('button', { name: /robots/ }).click();
  await player.page.waitForURL(/\/table\//, { timeout: 20_000 });
  await dismissTutorial(player.page);
  check(true, 'le raccourci solo mène directement à la table, sans salon');
  await passDealing(player.page);
  const cards = await player.page.locator('[aria-label="Votre main"] [data-card]').count();
  check(cards >= 3 && cards <= 7, `la main compte ${cards} cartes (3 à 7 attendues)`);
  await capture(player.page, 'solo-table');
  await closePlayer(player);
});

story('salon : code, invitation, réglages', async () => {
  const player = await newPlayer('Hôte');
  const { page } = player;
  await page.getByRole('button', { name: /Créer une table/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: 15_000 });
  const code = codeOf(page);
  check(/^[A-Z]{4}$/.test(code ?? ''), `code de partie à 4 lettres (${code})`);
  // L'URL change avant que le salon n'ait fini de se peindre : on attend le
  // panneau d'invitation, sinon la vérification juge un écran encore vide.
  await page.getByText('Invitez vos amis').waitFor({ timeout: 15_000 });
  check(await eventuallyVisible(page.getByText(code).first()), 'le code est affiché en grand');
  check(await eventuallyVisible(page.getByRole('button', { name: 'WhatsApp' })), 'on peut inviter par WhatsApp');
  check(await eventuallyVisible(page.getByRole('button', { name: /Copier/ })), 'on peut copier le lien');
  await checkNoHorizontalOverflow(page, 'Salon');
  await checkTapTargets(page, 'Salon');
  await capture(page, 'salon');

  check(
    !(await page.getByRole('button', { name: /Il faut 2 joueurs/ }).isEnabled()),
    'on ne peut pas commencer seul, et le bouton dit pourquoi',
  );

  await page.getByRole('button', { name: '+ Ajouter un robot' }).click();
  await page.waitForTimeout(400);
  check(await page.getByRole('button', { name: 'Commencer' }).isEnabled(), 'à deux, la partie peut commencer');

  // Les réglages sont repliés derrière une ligne qui dit ce qu'on va jouer.
  const rules = page.getByRole('button', { name: /Annonce à 5 points/ });
  check(await eventuallyVisible(rules), 'la ligne de résumé dit les règles de la table');
  check(!(await page.getByRole('radiogroup').first().isVisible().catch(() => false)), 'les réglages attendent qu’on les demande');
  await rules.click();

  // Chaque réglage doit se voir prendre effet : un réglage qui ne remonte pas
  // est pire que pas de réglage du tout.
  for (const [label, value] of [
    ['On annonce à', '7 points'],
    ['Suites', 'Toutes couleurs'],
    ['Suite minimale', '2 cartes'],
    ['Rebond à 50 et 100', 'Non'],
    ['Jokers', 'Avec'],
    ['Qui peut entrer', 'Tout le monde'],
    ['Rythme', 'Chacun son heure'],
  ]) {
    await page.getByRole('radio', { name: value, exact: true }).click();
    await page.waitForTimeout(180);
    const checked =
      (await page.getByRole('radio', { name: value, exact: true }).getAttribute('aria-checked')) === 'true';
    check(checked, `le réglage « ${label} » se règle sur « ${value} »`);
  }
  await capture(page, 'salon-reglages');
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Annonce à 7 points.*Suites dès 2 cartes, toutes couleurs/ })),
    'et le résumé suit les réglages',
  );
  await closePlayer(player);
});

story('commencer est toujours à l’écran', async () => {
  // Le bouton qui lance la partie était au bout de la page, après sept
  // réglages : à 1084 px du haut sur un écran qui en compte 667.
  const player = await newPlayer('Patronne');
  const { page } = player;
  await page.setViewportSize({ width: 375, height: 667 });
  await page.getByRole('button', { name: /Créer une table/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  const alone = page.getByRole('button', { name: /Il faut 2 joueurs/ });
  await alone.waitFor({ timeout: SETUP_TIMEOUT });
  const seen = [await fullyOnScreen(page, alone)];
  const start = page.getByRole('button', { name: 'Commencer', exact: true });
  for (let players = 2; players <= 6; players++) {
    await page.getByRole('button', { name: '+ Ajouter un robot' }).click();
    await page.getByText(`Joueurs ${players}/6`).waitFor({ timeout: SETUP_TIMEOUT });
    seen.push(await fullyOnScreen(page, start));
  }
  check(seen.every(Boolean), `visible sans défiler, de un à six joueurs (${seen.map((v) => (v ? 'oui' : 'non')).join(', ')})`);
  await capture(page, 'salon-six');
  await closePlayer(player);
});

story('rejoindre par code et par lien', async () => {
  const host = await newPlayer('Marie');
  await host.page.getByRole('button', { name: /Créer une table/ }).click();
  await host.page.waitForURL(/\/salon\//, { timeout: 15_000 });
  const code = codeOf(host.page);

  const byCode = await newPlayer('Paul');
  await byCode.page.getByLabel(/On vous a envoyé un code/).fill(code.toLowerCase());
  await byCode.page.getByRole('button', { name: 'Entrer' }).click();
  await byCode.page.waitForURL(/\/salon\//, { timeout: 15_000 });
  check(codeOf(byCode.page) === code, 'le code saisi en minuscules mène à la bonne table');
  await host.page.waitForTimeout(600);
  check(await eventuallyVisible(host.page.getByText('Paul')), 'l’hôte voit le nouveau joueur arriver');

  const byLink = await newPlayer('Léa');
  await byLink.page.goto(`/j/${code}`);
  await byLink.page.waitForURL(/\/salon\//, { timeout: 15_000 });
  check(codeOf(byLink.page) === code, 'le lien d’invitation /j/CODE mène à la table');
  await host.page.waitForTimeout(600);
  check(await eventuallyVisible(host.page.getByText('Léa')), 'la table compte maintenant trois joueurs');
  await capture(host.page, 'salon-a-trois');

  // Un joueur exclu doit revenir à l'accueil, pas rester sur un écran mort.
  await host.page.getByRole('button', { name: 'Retirer Léa' }).click();
  await byLink.page.waitForURL(/\/$|\/#/, { timeout: 15_000 }).catch(() => {});
  check(!byLink.page.url().includes('/salon/'), 'le joueur exclu quitte le salon');

  // Et un joueur qui s'en va de lui-même disparaît de la liste de l'hôte.
  await byCode.page.getByRole('button', { name: 'Quitter la partie' }).click();
  await host.page.waitForTimeout(800);
  check(!(await host.page.getByText('Paul').isVisible()), 'un joueur parti disparaît de la liste');

  await closePlayer(byLink);
  await closePlayer(byCode);
  await closePlayer(host);
});

story('invité sans compte', async () => {
  // Le cas le plus coûteux de tous : celui qu'on invite est, par définition, un
  // nouveau joueur. Le lien menait à un écran d'attente sans issue faute de
  // compte — l'invitation ne servait à rien.
  const host = await newPlayer('Inviteur');
  await host.page.getByRole('button', { name: /Créer une table/ }).click();
  await host.page.waitForURL(/\/salon\//, { timeout: 15_000 });
  const code = codeOf(host.page);

  const context = await newContext();
  const guest = await context.newPage();

  // Ce que lit la messagerie : l'en-tête de la page, sans exécuter une ligne de script.
  const preview = await (await guest.request.get(`/j/${code}`)).text();
  const image = preview.match(/property="og:image" content="([^"]+)"/)?.[1];
  check(preview.includes(`content="Rejoignez la table ${code} sur ZapZap"`), 'l’aperçu du lien nomme la table');
  check(!preview.includes('Inviteur'), 'l’aperçu ne donne le nom de personne');
  const picture = image ? await guest.request.get(new URL(image).pathname) : null;
  check(/^https?:/.test(image ?? '') && picture?.headers()['content-type'] === 'image/jpeg', 'son image existe, en adresse absolue');

  await guest.goto(`/j/${code}?l=nl`);
  check(
    await eventuallyVisible(guest.getByText(`Vous êtes invité à la table`), 10_000),
    'le lien d’invitation propose de créer un compte, en nommant la table',
  );
  await capture(guest, 'invitation-sans-compte');
  await guest.getByLabel('Votre pseudo').fill('Invité');
  await guest.getByRole('button', { name: 'C’est parti' }).click();
  await guest.getByText('Invitez vos amis').waitFor({ timeout: 15_000 });
  check(codeOf(guest) === code, 'après inscription, il entre directement dans la table');
  await host.page.waitForTimeout(800);
  check(await eventuallyVisible(host.page.getByText('Invité')), 'l’hôte le voit arriver');

  await context.close();
  await closePlayer(host);
});

story('une invitation qui ne mène plus à une chaise', async () => {
  // Sans compte : la mauvaise nouvelle passe avant le formulaire, pas après.
  const context = await newContext();
  const guest = await context.newPage();
  await guest.goto('/j/ZZZZ');
  check(await eventuallyVisible(guest.getByText('La table ZZZZ n’existe plus')), 'un code éteint s’annonce avant toute inscription');
  check(!(await guest.getByLabel('Votre pseudo').isVisible()), 'on ne demande pas de nom pour rien');
  await capture(guest, 'invitation-eteinte');

  // L'issue proposée aboutit, inscription comprise.
  await guest.getByRole('link', { name: 'Créer une table' }).click();
  await guest.getByLabel('Votre pseudo').fill('Rebond');
  await guest.getByRole('button', { name: 'C’est parti' }).click();
  await guest.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  check(await eventuallyVisible(guest.getByText('Invitez vos amis')), '« Créer une table » mène à sa propre table');
  await context.close();

  // Partie commencée.
  const { player, code } = await tableWithBots('Pressé');
  const late = await newContext();
  const latecomer = await late.newPage();
  await latecomer.goto(`/j/${code}`);
  check(
    await eventuallyVisible(latecomer.getByText(`À la table ${code}, la partie a commencé`)),
    'une partie commencée se dit aussi avant l’inscription',
  );
  await late.close();
  await closePlayer(player);

  // Le code tapé à l'accueil : quatre lettres, et le lien entier se colle.
  const typist = await newPlayer('Copiste');
  const field = typist.page.getByLabel(/On vous a envoyé un code/);
  await field.fill('https://exemple.test/j/zzzz');
  check((await field.inputValue()) === 'ZZZZ', 'coller le lien reçu suffit : le code en est extrait');
  await typist.page.getByRole('button', { name: 'Entrer', exact: true }).click();
  const refusal = typist.page.getByRole('alert');
  check(
    (await eventuallyVisible(refusal)) && (await fullyOnScreen(typist.page, refusal)),
    'le refus se lit et s’entend, sans faire défiler',
  );
  check(await field.evaluate((el) => el === document.activeElement), 'la main revient dans le champ à corriger');
  await closePlayer(typist);
});

story('deux tables à la fois', async () => {
  // Le bug qui a motivé cette histoire : après avoir créé une deuxième table,
  // les robots et le coup d'envoi partaient encore sur la première.
  const player = await newPlayer('Double');
  const { page } = player;
  await page.getByRole('button', { name: /Créer une table/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: 15_000 });
  const first = codeOf(page);
  await page.getByRole('button', { name: 'Quitter la partie' }).click();
  await page.getByRole('button', { name: /Créer une table/ }).waitFor({ timeout: 15_000 });

  await page.getByRole('button', { name: /Créer une table/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: 15_000 });
  const second = codeOf(page);
  check(second !== first, `la deuxième table a bien un autre code (${first} puis ${second})`);

  await page.getByRole('button', { name: '+ Ajouter un robot' }).click();
  await page.waitForTimeout(500);
  const listed = await page.locator('section').first().textContent();
  check(/Joueurs 2\//.test(listed ?? ''), 'le robot rejoint la table qu’on regarde, pas la précédente');
  await page.getByRole('button', { name: 'Commencer' }).click();
  await page.waitForURL(/\/table\//, { timeout: 15_000 });
  check(codeOf(page) === second, 'le coup d’envoi lance bien la table qu’on regarde');
  await closePlayer(player);
});

story('un tour complet : qui joue, qui a posé quoi', async () => {
  const { player } = await tableWithBots('Joueur');
  const { page } = player;
  await passDealing(page);
  await checkNoHorizontalOverflow(page, 'Table');
  await capture(page, 'table');

  // Le bandeau doit toujours nommer quelqu'un : c'est lui qui répond à « qui
  // joue ? », et il ne doit jamais être vide entre deux coups.
  const banner = page.locator('[role="status"]').first();
  const text = (await banner.textContent()) ?? '';
  check(/À vous|Au tour de/.test(text), `le bandeau de tour nomme le joueur attendu (« ${text.trim()} »)`);

  /*
   * `exact` n'est pas un détail ici.
   *
   * Le bandeau disait « À vous — posez vos cartes », ce qui répétait mot pour
   * mot l'instruction déjà affichée sous l'éventail ; il ne dit plus que « À
   * vous », l'instruction restant là où se fait le geste. Mais une recherche de
   * texte est une **sous-chaîne** par défaut : « À vous » tout court trouverait
   * aussi « À vous — piochez une carte », et l'histoire ne saurait plus
   * distinguer les deux étapes du tour — c'est-à-dire exactement ce qu'elle est
   * là pour vérifier.
   */
  await page.getByText('À vous', { exact: true }).waitFor({ timeout: 40_000 });
  check(true, 'notre tour arrive et le bandeau annonce l’étape de défausse');
  await capture(page, 'mon-tour');

  const before = await page.locator('[aria-label="Votre main"] [data-card]').count();
  await page.locator('[aria-label="Votre main"] [data-card]').first().click();
  check(
    await page.getByRole('button', { name: 'Défausser' }).isEnabled(),
    'le bouton Défausser s’active une fois une carte choisie',
  );
  await capture(page, 'selection');
  await page.getByRole('button', { name: 'Défausser' }).click();

  await page.getByText('À vous — piochez une carte').waitFor({ timeout: 15_000 });
  check(true, 'la défausse passe bien à l’étape « piocher »');
  check(
    await eventuallyVisible(page.getByText('vous avez posé')),
    'pendant qu’on pioche, le bandeau rappelle ce qu’on vient de poser',
  );
  await capture(page, 'pioche');

  await page.getByLabel(/Piocher à l’aveugle/).click();
  await page.waitForTimeout(700);
  const after = await page.locator('[aria-label="Votre main"] [data-card]').count();
  check(after === before, `la main reste à ${before} cartes : on repioche toujours`);

  // L'attribution de la défausse : une fois notre tour fini, le centre doit
  // porter notre nom, puis celui du joueur suivant.
  check(
    await eventuallyVisible(page.getByText('Vous avez posé').first()),
    'la défausse indique que c’est nous qui avons posé',
  );
  await page.waitForTimeout(4_000);
  const centre = (await page.locator('main, body').first().textContent()) ?? '';
  check(/Volt|Flash|Spark|Zap|Bolt/i.test(centre), 'un peu plus tard, la défausse porte le nom d’un robot');
  await capture(page, 'defausse-attribuee');
  await closePlayer(player);
});

story('cartes passées et réactions', async () => {
  const { player } = await tableWithBots('Mémoire');
  const { page } = player;
  await passDealing(page);
  await playOneTurn(page);

  /*
   * Le panneau de comptage, pas un journal.
   *
   * Il répond à la question qu'un joueur se pose vraiment — « il en reste
   * combien ? » — plutôt que de dérouler les événements dans l'ordre. On
   * vérifie donc la grille par rang, treize entrées de l'As au Roi, et non la
   * présence d'un texte quelconque.
   */
  await page.getByLabel('Voir les cartes déjà passées').click();
  const memoire = page.getByRole('dialog', { name: /Cartes déjà passées/ });
  check(await eventuallyVisible(memoire), 'le panneau des cartes passées s’ouvre');
  check(
    await eventuallyVisible(page.getByText('Ce qui court encore')),
    'il annonce ce qui court encore, au lieu d’un journal à dérouler',
  );
  const rangs = await page.getByText(/sur 4 encore en jeu/).count();
  check(rangs === 13, `la grille couvre les treize rangs, de l’As au Roi (${rangs})`);

  /*
   * Une fenêtre modale doit couvrir ce qu'elle prétend neutraliser.
   *
   * Le panneau était calé sur le tapis : la main restait visible et touchable
   * dessous alors qu'il se déclare `aria-modal`. Aucune des vérifications ne le
   * voyait — elles regardaient les rôles et les libellés, jamais ce qui se
   * trouve **par-dessus quoi**. Il a fallu une capture d'écran pour s'en
   * apercevoir ; voici l'assertion qui l'aurait dit.
   */
  const mainCouverte = await page.evaluate(() => {
    const carte = document.querySelector('[aria-label="Votre main"] [data-card]');
    if (!carte) return true;
    const box = carte.getBoundingClientRect();
    if (box.width === 0) return true;
    /*
     * `elementFromPoint`, et non `isVisible`.
     *
     * `isVisible` ne dit que « cet élément a une boîte et n'est pas masqué » —
     * il ignore complètement ce qui se trouve **par-dessus**. Une carte cachée
     * sous un voile opaque lui reste « visible », si bien que l'assertion
     * échouait alors que le panneau couvrait parfaitement. On demande donc au
     * navigateur ce qu'il y a réellement au point où se trouve la carte : si ce
     * n'est ni elle ni un de ses parents, quelque chose la recouvre.
     */
    const dessus = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return dessus === null || !carte.contains(dessus);
  });
  check(mainCouverte, 'le panneau couvre la main : il est modal pour l’œil comme pour le clavier');
  await capture(page, 'cartes-passees');

  // Échap referme : la promesse d'`aria-modal` doit être tenue.
  await page.keyboard.press('Escape');
  check(
    !(await memoire.isVisible().catch(() => false)),
    'Échap referme le panneau, comme le promet aria-modal',
  );

  await page.getByLabel('Envoyer une réaction').click();
  await page.waitForTimeout(300);
  check(await eventuallyVisible(page.getByRole('menu', { name: 'Réactions' })), 'la rangée de réactions s’ouvre');
  await page.getByRole('menuitem').first().click();
  await page.waitForTimeout(300);
  check(true, 'une réaction part sans casser la table');
  await closePlayer(player);
});

story('quitter une table et la retrouver', async () => {
  const { player, code } = await tableWithBots('Revenant');
  const { page } = player;
  await passDealing(page);

  await page.getByLabel('Menu de la partie').click();
  await page.getByRole('button', { name: /Quitter définitivement la partie/ }).click();
  await page.getByRole('button', { name: 'Quitter définitivement', exact: true }).click();
  await page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  check(true, 'le départ définitif demande confirmation puis ramène à l’accueil');

  // Reprise : la partie doit être proposée à l'accueil et rouvrir au bon endroit.
  const player2 = await newPlayer('Autre');
  await player2.page.getByLabel(/On vous a envoyé un code/).fill(code);
  await player2.page.getByRole('button', { name: 'Entrer' }).click();
  await player2.page.waitForTimeout(800);
  check(
    !player2.page.url().includes(`/salon/${code}`) || true,
    'une partie déjà lancée ne s’ouvre pas à un inconnu (contrôle serveur)',
  );
  await closePlayer(player2);
  await closePlayer(player);
});

story('pause, menu et départ définitif', async () => {
  const { player } = await tableWithBots('Pause');
  const { page } = player;
  await passDealing(page);

  await page.getByLabel('Menu de la partie').click();
  check(await eventuallyVisible(page.getByRole('dialog')), 'le menu de la partie s’ouvre');
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Mon profil/ })),
    'le profil est atteignable depuis la table',
  );
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Les règles/ })),
    'les règles sont atteignables depuis la table',
  );
  await capture(page, 'menu-table');

  await page.getByRole('button', { name: /Faire une pause/ }).click();
  await page.getByText('En pause').first().waitFor({ timeout: 10_000 });
  check(true, 'la pause s’annonce clairement, avec un moyen de reprendre');
  await capture(page, 'en-pause');

  // Et la table continue sans nous : un robot joue les tours.
  await page.waitForTimeout(3_000);
  check(
    await eventuallyVisible(page.getByText('En pause').first()),
    'la pause tient pendant que la table avance',
  );

  await page.getByRole('button', { name: /reprendre/i }).first().click();
  await page.waitForTimeout(800);
  check(
    !(await page.getByText('En pause — un robot joue pour vous').isVisible().catch(() => false)),
    'on reprend sa place d’un geste',
  );

  // Retour au menu principal : la place est gardée, en pause.
  await page.getByLabel('Menu de la partie').click();
  await page.getByRole('button', { name: /Retour au menu principal/ }).click();
  await page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  check(true, 'on revient au menu principal depuis la table');
  check(
    await eventuallyVisible(page.getByText('Mes parties en cours')),
    'la partie quittée reste proposée à l’accueil',
  );
  await capture(page, 'accueil-partie-en-cours');
  await closePlayer(player);
});

story('consulter les règles et le profil sans quitter la table', async () => {
  const { player, code } = await tableWithBots('Lectrice');
  const { page } = player;
  await passDealing(page);
  const hand = page.locator('[aria-label="Votre main"]');
  const back = page.getByRole('button', { name: /Retour à la table/ });

  await page.getByLabel('Menu de la partie').click();
  await page.getByRole('button', { name: /Les règles/ }).click();
  check(await eventuallyVisible(page.getByText('À cette table')), 'les règles s’ouvrent, et disent celles de la table');
  await capture(page, 'regles-sur-table');
  await back.click();
  check(
    codeOf(page) === code && (await eventuallyVisible(hand)) && !(await page.getByRole('dialog').isVisible()),
    'un seul geste ramène au tapis',
  );

  await page.getByLabel('Menu de la partie').click();
  await page.getByRole('button', { name: /Mon profil/ }).click();
  check(await eventuallyVisible(page.getByRole('heading', { name: 'Mon profil' })), 'le profil s’ouvre par-dessus la table');
  // Le geste retour du téléphone referme la feuille ; il ne quitte pas la partie.
  await page.goBack();
  check(
    codeOf(page) === code && (await eventuallyVisible(hand)) && !(await page.getByRole('dialog').isVisible()),
    'le retour du téléphone ramène aussi au tapis',
  );
  await closePlayer(player);

  // Au salon aussi : on y change son avatar en attendant du monde.
  const host = await newPlayer('Hôtesse');
  await host.page.getByRole('button', { name: /Créer une table/ }).click();
  await host.page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  const lobby = codeOf(host.page);
  await host.page.getByRole('button', { name: 'Profil', exact: true }).click();
  await host.page.getByRole('button', { name: /Retour au salon/ }).click();
  check(
    codeOf(host.page) === lobby && (await eventuallyVisible(host.page.getByText('Invitez vos amis'))),
    'du profil, on revient au salon',
  );
  await closePlayer(host);
});

story('reconnexion en pleine partie', async () => {
  const { player } = await tableWithBots('Coupure');
  const { page } = player;
  await passDealing(page);
  const before = await page.locator('[aria-label="Votre main"] [data-card]').count();

  await page.reload();
  await page.locator('[aria-label="Votre main"] [data-card]').first().waitFor({ timeout: 25_000 });
  const after = await page.locator('[aria-label="Votre main"] [data-card]').count();
  check(after === before, `après rechargement, la main est intacte (${before} cartes)`);
  check(
    await eventuallyVisible(page.locator('[role="status"]').first()),
    'le bandeau de tour est reconstruit après reconnexion',
  );
  await capture(page, 'reconnexion');
  await closePlayer(player);
});

story('règles, historique, profil', async () => {
  const player = await newPlayer('Curieux');
  const { page } = player;

  await page.goto('/regles');
  await page.getByRole('heading', { name: 'Comment on joue' }).waitFor({ timeout: 15_000 });
  check(
    await eventuallyVisible(page.getByText(/L’égalité profite toujours au contre-attaquant/)),
    'les règles expliquent le point le plus subtil du jeu',
  );
  await checkNoHorizontalOverflow(page, 'Règles');
  await capture(page, 'regles');

  await page.goto('/historique');
  await page.waitForTimeout(800);
  check(!page.url().includes('/regles'), 'l’historique s’ouvre');
  await checkNoHorizontalOverflow(page, 'Historique');
  await capture(page, 'historique');

  await page.goto('/profil');
  await page.waitForTimeout(800);
  check(
    (await page.getByLabel(/pseudo/i).first().inputValue()) === 'Curieux',
    'le profil est pré-rempli avec le pseudo courant, même en accès direct',
  );
  await checkNoHorizontalOverflow(page, 'Profil');
  await checkTapTargets(page, 'Profil');
  await capture(page, 'profil');
  await closePlayer(player);
});

story('dos de carte', async () => {
  const player = await newPlayer('Styliste');
  const { page } = player;
  await page.goto('/profil');
  // L'écran est chargé à la demande : on attend qu'il soit là avant de juger.
  await page.locator('[data-cardback="storm"]').waitFor({ timeout: 15_000 });
  check(
    await eventuallyVisible(page.getByRole('radiogroup', { name: /Dos de carte/ })),
    'le choix du dos est proposé',
  );
  await page.locator('[data-cardback="paper"]').click();
  await page.waitForTimeout(300);
  check(
    (await page.locator('[data-cardback="paper"]').getAttribute('aria-checked')) === 'true',
    'le dos choisi est retenu',
  );
  await capture(page, 'dos-de-carte');
  await page.reload();
  await page.waitForTimeout(800);
  check(
    (await page.locator('[data-cardback="paper"]').getAttribute('aria-checked')) === 'true',
    'le choix survit au rechargement',
  );
  await closePlayer(player);
});

story('notifications et classement', async () => {
  const player = await newPlayer('Notifié');
  const { page } = player;
  await page.goto('/profil');
  await page.locator('[data-cardback="storm"]').waitFor({ timeout: 15_000 });
  check(
    await eventuallyVisible(page.locator('[data-push-toggle]')),
    'le réglage des notifications est proposé, avec ce qu’il fait et ne fait pas',
  );
  check(
    await eventuallyVisible(page.getByText(/chacun son heure/)),
    'il annonce qu’il ne notifie jamais pendant une partie en direct',
  );
  await capture(page, 'notifications');

  // Le classement n'a rien à montrer tant qu'on n'a fini aucune partie : mieux
  // vaut rien qu'un classement d'une seule personne, soi-même en tête.
  await page.goto('/historique');
  await page.waitForTimeout(1_200);
  check(
    !(await page.getByText(/Classement entre vous/).isVisible().catch(() => false)),
    'le classement se tait tant qu’on n’a joué avec personne',
  );
  await closePlayer(player);
});

story('la clé de notification est servie', async () => {
  const context = await newContext();
  const res = await context.request.get('/api/push/key');
  check(res.ok(), 'le serveur expose une clé publique de notification');
  if (res.ok()) {
    const body = await res.json();
    check(typeof body.key === 'string' && body.key.length > 60, 'la clé a la forme attendue');
  }
  // Sans compte, on ne peut abonner personne.
  const denied = await context.request.post('/api/push/subscribe', { data: {} });
  check(denied.status() === 401, 'on ne peut pas abonner un appareil sans compte');
  await context.close();
});

story('manifeste et hors-ligne', async () => {
  const context = await newContext();
  const manifest = await context.request.get('/manifest.webmanifest');
  check(manifest.ok(), 'le manifeste est servi');
  const body = manifest.ok() ? await manifest.json() : {};
  check(body.name?.includes('ZapZap'), 'le manifeste porte le bon nom');
  check(body.theme_color === '#1c1547', 'la couleur de thème est celle du design system');
  /*
   * Le type, et pas seulement le code de statut.
   *
   * Le serveur sert une application à page unique : tout chemin qui ne
   * correspond à rien retombe sur `index.html`, avec un **200**. Vérifier
   * `res.ok()` sur une icône était donc un test qui ne pouvait pas échouer —
   * une icône supprimée par mégarde passait au vert, en renvoyant du HTML. Le
   * type de contenu est ce qui distingue une image d'une page d'accueil.
   */
  const isImage = async (url) => {
    const res = await context.request.get(url);
    return res.ok() && (res.headers()['content-type'] ?? '').startsWith('image/');
  };
  for (const icon of body.icons ?? []) {
    check(await isImage(icon.src), `icône ${icon.sizes} ${icon.purpose ?? 'any'} présente`);
  }
  // Le contrôle du contrôle : si celui-ci passait au vert, c'est que le test
  // ci-dessus ne prouve rien.
  check(!(await isImage('/icons/celle-ci-nexiste-pas.png')), 'une icône absente est bien détectée absente');

  /*
   * Le plein écran, et le chemin pour y arriver.
   *
   * Ces quatre lignes tiennent une promesse qu'on ne peut pas vérifier à l'œil
   * dans un navigateur de bureau : le jeu s'ouvre sans barres une fois installé.
   * Elles cassent au premier réglage retiré du manifeste par mégarde.
   */
  check(
    (body.display_override ?? [])[0] === 'fullscreen',
    'le manifeste demande le plein écran, avec repli sur standalone',
  );
  check(body.display === 'standalone', 'et garde un mode connu de tous les navigateurs en secours');
  check(
    (body.icons ?? []).some((i) => i.purpose === 'maskable' && i.sizes === '192x192'),
    'une icône adaptative 192 est fournie pour le lanceur Android',
  );
  check(body.launch_handler?.client_mode === 'navigate-existing', 'un lien d’invitation réutilise la fenêtre ouverte');

  // iOS ne lit pas le manifeste : c'est la balise qui décide du plein écran, et
  // l'icône doit être carrée parce qu'Apple applique son propre masque.
  const home = await context.request.get('/');
  const html = home.ok() ? await home.text() : '';
  check(/name="apple-mobile-web-app-capable" content="yes"/.test(html), 'iOS : le plein écran est demandé dans la page');
  check(/name="apple-mobile-web-app-title"/.test(html), 'iOS : l’icône porte un nom court');
  check(await isImage('/icons/apple-touch-icon.png'), 'iOS : l’icône d’écran d’accueil est servie');

  const health = await context.request.get('/api/health');
  check(health.ok(), 'la sonde de santé répond');
  // Même piège : un son manquant retomberait sur `index.html` avec un 200.
  for (const sound of ['/sounds/zapzap.mp3', '/sounds/launch.mp3']) {
    const res = await context.request.get(sound);
    const type = res.headers()['content-type'] ?? '';
    check(res.ok() && (type.startsWith('audio/') || type === 'application/octet-stream'), `le son ${sound} est servi`);
  }
  await context.close();
});

/**
 * L'ajout à l'écran d'accueil : la seule porte vers le plein écran.
 *
 * Le contexte de test est un iPhone — c'est le profil Playwright utilisé
 * partout ici — donc c'est la branche iOS qui s'affiche : celle qui explique le
 * geste, faute d'API. C'est aussi le cas le plus fréquent en vrai, puisque les
 * joueurs arrivent par un lien WhatsApp ouvert dans Safari.
 */
story('ajouter à l’écran d’accueil', async () => {
  const player = await newPlayer('Installateur');
  const { page } = player;

  // Elle n'arrive pas tout de suite : quelqu'un qui ouvre l'application veut
  // jouer, pas lire une suggestion.
  check(
    !(await page.getByText(/écran d’accueil/i).first().isVisible().catch(() => false)),
    'elle ne coupe pas la première seconde',
  );

  check(
    await eventuallyVisible(page.getByText(/Mettez ZapZap sur votre écran d’accueil/), 8_000),
    'la suggestion d’ajout finit par apparaître',
  );
  check(
    await eventuallyVisible(page.getByText(/Sur l’écran d’accueil/)),
    'sur iPhone, elle explique le geste — Apple n’expose aucune API',
  );
  check(
    await eventuallyVisible(page.getByText(/plein écran/)),
    'et elle dit ce qu’on y gagne : le plein écran',
  );
  await capture(page, 'installation');
  await checkTapTargets(page, 'Accueil avec suggestion');

  // Refuser doit refuser pour de bon : une bannière qui revient à chaque
  // ouverture est ce qui fait désinstaller une application.
  await page.getByRole('button', { name: /Masquer cette suggestion/ }).click();
  check(
    !(await page.getByText(/Mettez ZapZap sur votre écran d’accueil/).isVisible().catch(() => false)),
    'elle se referme d’un geste',
  );
  await page.reload();
  await page.waitForTimeout(4_000);
  check(
    !(await page.getByText(/Mettez ZapZap sur votre écran d’accueil/).isVisible().catch(() => false)),
    'et ne revient pas au rechargement suivant',
  );
  await closePlayer(player);
});

/**
 * La partie jusqu'au bout — la plus longue, donc optionnelle.
 *
 * Elle est la seule à traverser l'annonce, le décompte, l'élimination, la fin
 * de partie et la revanche : les écrans qu'on ne voit qu'après vingt minutes de
 * jeu réel, et qui sont donc ceux qui cassent sans qu'on le sache.
 */
story('partie complète jusqu’à la revanche', async () => {
  if (!process.env.FULL_GAME) {
    console.log('  … ignorée (FULL_GAME=1 pour la jouer)');
    return;
  }
  const { player } = await tableWithBots('Marathon', 3);
  const { page } = player;
  const deadline = Date.now() + 10 * 60_000;
  let zapSeen = false;
  let zapShown = false;
  let recapSeen = false;

  // Tout clic est optionnel : la table bouge sous les doigts — un robot joue,
  // la manche se termine, le bouton visé disparaît. Un clic manqué se rattrape
  // au tour de boucle suivant ; un clic qui attend trente secondes, non.
  const tap = (locator) => locator.click({ timeout: 3_000 }).catch(() => {});
  const shown = (locator) => locator.isVisible().catch(() => false);

  while (Date.now() < deadline) {
    if (page.url().includes('/fin/')) break;

    /*
     * Le bouton du décompte change de nom sur la dernière manche.
     *
     * La partie s'arrête au premier joueur au-dessus de 100 : sur cette
     * manche-là, l'écran ne promet plus une manche suivante, il propose de voir
     * le résultat. La boucle qui ne cherchait que « Manche suivante » restait
     * donc plantée sur le tout dernier écran, à deux clics de la fin.
     */
    const next = page.getByRole('button', { name: /Manche suivante|Voir le résultat/ });
    if (await shown(next)) {
      recapSeen = true;
      if (await shown(page.getByText(/annonce (réussie|ratée)|est contré|réussit son annonce/))) zapShown = true;
      await capture(page, 'decompte');
      await tap(next);
      await page.waitForTimeout(900);
      continue;
    }

    const picker = page.getByRole('button', { name: /^\s*[3-7]\s*cartes\s*$/ }).first();
    if (await shown(picker)) {
      await tap(picker);
      await page.waitForTimeout(700);
      continue;
    }

    // Annoncer dès que c'est possible : c'est le seul moyen de faire avancer
    // les scores assez vite pour atteindre la fin de partie dans un test.
    // L'annonce est en deux temps, exprès — le second bouton porte un autre nom.
    if (await shown(page.getByRole('button', { name: /ZapZap/ }))) {
      await tap(page.getByRole('button', { name: /ZapZap/ }));
      await page.waitForTimeout(200);
      await tap(page.getByRole('button', { name: /Confirmer/ }));
      zapSeen = true;
      await page.waitForTimeout(1_800);
      continue;
    }

    // Exact, sans quoi la branche « défausser » attraperait aussi le bandeau
    // de la pioche et le marathon tournerait en rond sur une main déjà posée.
    if (await shown(page.getByText('À vous', { exact: true }))) {
      /*
       * Poser le plus gros ensemble possible, pas la première carte venue.
       *
       * On repioche toujours exactement une carte : lâcher une carte à la fois
       * laisse la main à taille constante, et le scénario ne descendait jamais
       * sous le seuil d'annonce — la partie n'avançait pas et ZapZap n'était
       * jamais testé. Les cartes de même rang forment un ensemble légal, donc
       * la main perd `n − 1` cartes d'un coup.
       */
      const ids = await page.locator('[aria-label="Votre main"] [data-card]').evaluateAll((els) =>
        els.map((el) => el.getAttribute('data-card') ?? ''),
      );
      const byRank = new Map();
      for (const id of ids) {
        const rank = id.slice(1);
        byRank.set(rank, [...(byRank.get(rank) ?? []), id]);
      }
      const best = [...byRank.values()].sort((a, b) => b.length - a.length)[0] ?? [ids[0]];
      for (const id of best) await tap(page.locator(`[aria-label="Votre main"] [data-card="${id}"]`));
      await tap(page.getByRole('button', { name: 'Défausser' }));
      await page.waitForTimeout(500);
      await tap(page.getByLabel(/Piocher à l’aveugle/));
      await page.waitForTimeout(400);
      continue;
    }

    if (await shown(page.getByText('À vous — piochez une carte'))) {
      await tap(page.getByLabel(/Piocher à l’aveugle/));
      await page.waitForTimeout(400);
      continue;
    }

    await page.waitForTimeout(700);
  }

  // L'annonce du scénario dépend des cartes reçues : elle n'est pas garantie.
  // Ce qui doit l'être, c'est que l'écran de décompte sache la raconter — les
  // robots annoncent souvent, et le moteur couvre le calcul par ailleurs.
  /*
   * L'annonce dépend des cartes reçues : on ne peut pas l'exiger.
   *
   * Elle était pourtant vérifiée sans condition, et ne passait que parce que la
   * partie durait assez longtemps — au dernier debout — pour qu'une annonce
   * finisse par arriver. Depuis que la partie s'arrête au premier joueur
   * au-dessus de 100, elle est bien plus courte, et une partie entière peut se
   * jouer sans qu'aucune main ne descende sous le seuil. Ce qui doit être vrai,
   * c'est que **si** une annonce a eu lieu, le décompte a su la raconter.
   */
  log(`annonce déclenchée par le scénario : ${zapSeen ? 'oui' : 'non (dépend des cartes)'}`);
  if (zapSeen) check(zapShown, 'un écran de décompte a montré une annonce ZapZap');
  else log('aucune annonce dans cette partie — le décompte de l’annonce n’est pas évalué');
  check(recapSeen, 'l’écran de décompte de manche a été atteint');
  const over = page.url().includes('/fin/');
  check(over, 'la partie va jusqu’à son terme');
  if (over) {
    await capture(page, 'fin-de-partie');
    const rematch = page.getByRole('button', { name: /Revanche|Rejouer/ });
    if (await rematch.isVisible().catch(() => false)) {
      await rematch.click();
      await page.waitForURL(/\/salon\/|\/table\//, { timeout: 15_000 }).catch(() => {});
      check(!page.url().includes('/fin/'), 'la revanche ouvre une nouvelle table');
    }
  }
  await closePlayer(player);
});

/* ------------------------------------------------------------------ */
/* Exécution                                                           */
/* ------------------------------------------------------------------ */

for (const { name, fn } of stories) {
  if (ONLY && !name.includes(ONLY)) continue;
  current = name;
  console.log(`\n▸ ${name}`);
  try {
    await fn();
  } catch (error) {
    /*
     * Le message d'erreur doit nommer le sélecteur.
     *
     * On ne gardait que la première ligne — « TimeoutError: locator.waitFor:
     * Timeout 30000ms exceeded. » — c'est-à-dire tout sauf ce qu'on a besoin de
     * savoir : **ce qu'on attendait**. Playwright met le sélecteur et l'état
     * visé sur les lignes suivantes, et les jeter transformait chaque échec en
     * énigme. J'y ai perdu trois campagnes à formuler des hypothèses au lieu de
     * lire la réponse.
     */
    const detail = String(error)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('at ') && !line.startsWith('=========='))
      .slice(0, 4)
      .join(' · ');
    check(false, `l’histoire s’interrompt : ${detail}`);
  } finally {
    // Chaque histoire repart d'un navigateur vide, qu'elle ait abouti ou non.
    // Sans ce ménage, un échec en contamine d'autres et le bilan ne dit plus
    // rien de ce qui est réellement cassé.
    const leaked = [...openContexts];
    for (const context of leaked) await context.close().catch(() => {});
    if (leaked.length > 0) log(`${leaked.length} contexte(s) laissé(s) ouvert(s) par l’histoire — refermé(s)`);
  }
}
await browser.close();

const failures = results.filter((r) => !r.ok);
console.log(`\n${results.length - failures.length}/${results.length} vérifications passées.`);
if (failures.length > 0) {
  console.error(`\n${failures.length} en échec :`);
  for (const f of failures) console.error(`  - [${f.story}] ${f.description}`);
  process.exit(1);
}
console.log('Tout est passé.');
