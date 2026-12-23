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
 *   PARTS=3 PART=0 node scripts/e2e.mjs            # une histoire sur trois : chaque part a son serveur
 *
 * Aucune histoire ne doit dépendre de la vitesse des robots : `BOT_DELAY_MS`
 * vaut 30 ici, 800 là. On attend un état, jamais une durée — et une durée
 * seulement pour prouver que quelque chose n'arrive *pas*.
 */

import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { devices } from 'playwright';
import { launchBrowser } from './browser.mjs';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3111';
const SHOTS_DIR = process.env.SHOTS_DIR ?? '';
const ONLY = process.env.ONLY ?? '';
const PARTS = Number(process.env.PARTS ?? 1);
const PART = Number(process.env.PART ?? 0);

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

/** Le pendant : « finit par disparaître ». N'a de sens que sur ce qu'on a vu présent. */
async function eventuallyHidden(locator, timeout = 10_000) {
  return locator
    .first()
    .waitFor({ state: 'hidden', timeout })
    .then(() => true)
    .catch(() => false);
}

/** « La page finit par arriver à cette adresse », sans interrompre l'histoire sinon. */
const reaches = (page, url, timeout = 15_000) =>
  page.waitForURL(url, { timeout }).then(
    () => true,
    () => false,
  );

/** Attend qu'une condition devienne vraie, et rend la dernière valeur observée. */
async function eventually(read, accept, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!accept(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  return value;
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
  const { total, small } = await page.evaluate(() => {
    const targets = [...document.querySelectorAll('button:not([disabled]), a[role="button"]')]
      .map((el) => ({ text: el.textContent?.trim().slice(0, 24) ?? '', box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0);
    return {
      total: targets.length,
      small: targets
        .filter(({ box }) => box.width < 44 || box.height < 44)
        .map(({ text, box }) => `${text} (${Math.round(box.width)}×${Math.round(box.height)})`),
    };
  });
  // Un écran vide n'a aucune cible trop petite : ce n'est pas une réussite.
  check(
    total > 0 && small.length === 0,
    `${where} : ${total} cibles tactiles, toutes ≥ 44 px${small.length ? ` — ${small.join(', ')}` : ''}`,
  );
}

/** Le contrôleur, donné au navigateur par son protocole : notre politique de sécurité refuserait la balise. */
const AXE = readFileSync(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8');

/** Ce que le contrôleur signale à tort. Une ligne par exception, avec sa raison. */
const NOT_A_FAULT = [
  // La lettre d'une figure est un dessin, pas une étiquette : on dit « valet de pique », jamais « V ».
  ['label-content-name-mismatch', '[data-card]'],
  // Une carte posée en recouvre une autre, il ne sait pas lire dessous. `colours.test.ts` tient leur encre.
  ['color-contrast', '[data-card] *'],
  // Le numéro de version est toujours en bas de l'écran, où le fond réel est sombre : 4,98 mesuré.
  ['color-contrast', 'p.text-paper-300\\/60'],
];

/**
 * De quoi mesurer les couleurs : le contrôleur renonce devant un dégradé ou un
 * texte recouvert, sans rien dire. L'accueil passait ainsi sans être regardé. Le
 * fond prend donc partout sa teinte la plus claire, la pire pour nos textes, et les
 * zones de toucher transparentes posées sur les sièges s'effacent. Sans transition :
 * lue aussitôt, la couleur serait encore celle d'avant. Et sans l'anneau du tour qui
 * tourne : il en compte le cadre penché, et croyait un pseudo recouvert.
 */
const FLAT = `
  *, *::before, *::after { transition: none !important }
  body { background: var(--color-storm-700) !important }
  [class*="gradient"] { background-image: none !important }
  button.absolute.inset-0 { display: none !important }
  [class*="zz-ring"] { animation: none !important }`;

/** Les défauts sérieux de l'écran tel qu'il est, et les textes dont la couleur n'a pas pu être lue. */
const lookForFaults = (page) =>
  page.evaluate(
    async ({ flat, notAFault }) => {
      // À mi-fondu, un texte est trop pâle : on attend la fin de ce qui finit bientôt.
      // Jamais plus : la jauge d'un tour dure une minute, et une animation annulée
      // au mauvais instant ne finit pas du tout.
      const soon = 2_000;
      const ending = document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime <= soon);
      const late = new Promise((resolve) => setTimeout(resolve, soon));
      await Promise.race([Promise.allSettled(ending.map((a) => a.finished)), late]);

      const { axe } = window;
      const serious = ({ impact }) => impact === 'serious' || impact === 'critical';
      const told = (rules) =>
        rules.filter(serious).flatMap(({ id, nodes }) =>
          nodes
            .filter(({ element }) => !notAFault.some(([rule, selector]) => rule === id && element.matches(selector)))
            // Une lettre seule, un symbole : pas de quoi juger, il le dit et il a raison.
            .filter(({ any }) => !['shortTextContent', 'nonBmp'].includes(any[0]?.data?.messageKey))
            .map(({ element, any }) => `${id} « ${element.textContent.trim().slice(0, 30)} » ${any[0]?.message ?? ''}`),
        );

      const seen = await axe.run(document, { elementRef: true, rules: { 'color-contrast': { enabled: false } } });
      const sheet = new CSSStyleSheet();
      // Sur un écran qui défile, les boîtes du fond s'arrêtent à la première page : un
      // paragraphe à cheval sur sa limite n'aurait pas un seul fond, mais deux.
      const whole = `${document.documentElement.scrollHeight}px !important`;
      sheet.replaceSync(`${flat} body, #root, #root > * { min-height: ${whole} }`);
      document.adoptedStyleSheets = [sheet];
      const colours = await axe.run(document, { elementRef: true, runOnly: ['color-contrast'] });
      document.adoptedStyleSheets = [];
      return { faults: told([...seen.violations, ...colours.violations]), unread: told(colours.incomplete) };
    },
    { flat: FLAT, notAFault: NOT_A_FAULT },
  );

/**
 * Ce qu'un lecteur d'écran, ou un œil fatigué, ne pourrait pas utiliser.
 *
 * Le lint relit le code ; il ne voit ni les couleurs ni l'écran assemblé. axe-core
 * les lit tels qu'ils s'affichent, sur un téléphone puis sur un ordinateur. Seuls
 * les défauts sérieux et critiques comptent, et les textes dont il n'a pas su lire
 * la couleur : ne pas savoir n'est pas réussir. Pour ceux-là on regarde à nouveau,
 * le temps qu'une carte en vol ou une annonce ait fini de passer devant.
 */
async function checkAccessible(page, where) {
  const size = page.viewportSize();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(AXE);
  for (const [format, viewport] of [
    ['téléphone', { width: 390, height: 844 }],
    ['ordinateur', { width: 1280, height: 800 }],
  ]) {
    await page.setViewportSize(viewport);
    let { faults, unread } = await lookForFaults(page);
    for (let again = 0; again < 10 && unread.length > 0 && faults.length === 0; again++) {
      await page.waitForTimeout(500);
      ({ faults, unread } = await lookForFaults(page));
    }
    const told = [...faults, ...unread];
    check(told.length === 0, `${where}, sur ${format} : aucun obstacle sérieux${told.length ? ` — ${told.join(' | ')}` : ''}`);
  }
  await page.setViewportSize(size);
  await page.emulateMedia({ reducedMotion: null });
}

/** Entièrement dans la fenêtre, tel que l'écran s'ouvre — sans faire défiler quoi que ce soit. */
async function fullyOnScreen(page, locator) {
  const box = await locator.first().boundingBox();
  const { width, height } = page.viewportSize();
  return box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
}

const browser = await launchBrowser();

/** Les contextes ouverts : une histoire interrompue ne referme pas les siens. */
const openContexts = new Set();

/**
 * Une adresse IP par joueur, comme dans la vraie vie.
 *
 * Le serveur accorde trente inscriptions d'affilée à une adresse, puis une
 * toutes les vingt secondes. Une campagne en consomme une vingtaine : la
 * deuxième sur le même serveur se faisait refuser des comptes au milieu, et
 * l'échec tombait sur l'histoire en cours à ce moment-là. L'adresse est tirée
 * au sort pour que deux campagnes ne partagent pas les leurs.
 *
 * Ce n'est possible qu'en parlant au serveur sans intermédiaire : derrière un
 * vrai proxy, c'est lui qui écrit l'adresse, et cet en-tête ne change rien.
 */
const someAddress = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

/**
 * Un navigateur neuf : son stockage, sa langue, son adresse.
 *
 * Contexte séparé et non simple onglet : le compte invité vit dans le stockage
 * local, deux joueurs dans un même contexte seraient la même personne.
 */
async function newContext(options) {
  const context = await browser.newContext({
    ...phone,
    baseURL: BASE_URL,
    locale: 'fr-BE',
    extraHTTPHeaders: { 'x-forwarded-for': someAddress() },
    ...options,
  });
  openContexts.add(context);
  context.once('close', () => openContexts.delete(context));
  // Les vérifications sont écrites en français. Seulement si rien n'est encore
  // choisi : sinon ce script réécrirait « fr » à chaque navigation, et le
  // changement de langue ne survivrait à rien.
  await context.addInitScript(() => {
    if (localStorage.getItem('zapzap.locale') === null) localStorage.setItem('zapzap.locale', 'fr');
  });
  return context;
}

/**
 * Le délai de mise en place : inscription, connexion temps réel, table montée.
 *
 * Large, parce qu'une lenteur ici ne dit rien du jeu. Les attentes qui portent
 * sur le jeu lui-même gardent les leurs.
 */
const SETUP_TIMEOUT = 30_000;

/** Remplit l'inscription et la valide. Un refus du serveur porte son nom. */
async function signUp(page, pseudo) {
  await page.getByLabel('Votre pseudo').fill(pseudo);
  const [response] = await Promise.all([
    page.waitForResponse((res) => new URL(res.url()).pathname === '/api/guest', { timeout: SETUP_TIMEOUT }),
    page.getByRole('button', { name: 'C’est parti' }).click(),
  ]);
  if (response.status() === 429) {
    throw new Error(`429 à l’inscription de « ${pseudo} » : trop de comptes créés depuis cette adresse`);
  }
  if (!response.ok()) throw new Error(`${response.status()} à l’inscription de « ${pseudo} »`);
}

/** Un joueur : son contexte, son compte, son onglet, et ce que sa page a levé. */
async function newPlayer(pseudo, options) {
  const context = await newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await signUp(page, pseudo);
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

/** Crée une table, sans la lancer. Rend son code. */
async function createTable(page) {
  await page.getByRole('button', { name: /Créer une table/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  return codeOf(page);
}

/** Ajoute des robots, en attendant de voir chacun s'asseoir. */
async function addBots(page, count) {
  for (let i = 0; i < count; i++) {
    const seated = Number(/^Joueurs (\d)/.exec(await page.getByText(/^Joueurs \d/).textContent())[1]);
    await page.getByRole('button', { name: '+ Ajouter un robot' }).click();
    await page.getByText(new RegExp(`^Joueurs ${seated + 1}`)).waitFor({ timeout: SETUP_TIMEOUT });
  }
}

/** Monte une table avec des robots et la lance. Rend son code. */
async function openTable(page, bots = 2) {
  const code = await createTable(page);
  await addBots(page, bots);
  await page.getByRole('button', { name: 'Commencer' }).click();
  await page.waitForURL(/\/table\//, { timeout: SETUP_TIMEOUT });
  await dismissTutorial(page);
  return code;
}

/** Un joueur déjà à table, contre des robots. Rend la page et le code. */
async function tableWithBots(pseudo, bots = 2) {
  const player = await newPlayer(pseudo);
  return { player, code: await openTable(player.page, bots) };
}

/** Passe la table en « chacun son heure » : le réglage attend derrière la ligne qui résume les règles. */
async function chooseOwnPace(page) {
  await page.getByRole('button', { name: /Annonce à 5 points/ }).click();
  await page.getByRole('radio', { name: 'Chacun son heure', exact: true }).click();
}

/**
 * Deux joueurs, aucun robot, aucun minuteur : la table attend, et ne fait rien
 * tant qu'une des deux pages n'a pas joué.
 *
 * C'est ce qu'il faut pour vérifier ce qui ne reste affiché que le temps d'un
 * coup. Face à des robots à trente millisecondes, « Vous avez posé » vit soixante
 * millisecondes : le chercher après coup revient à mesurer leur vitesse.
 */
async function tableForTwo(first, second) {
  const host = await newPlayer(first);
  const code = await createTable(host.page);
  const guest = await newPlayer(second);
  await guest.page.goto(`/j/${code}`);
  // Au mot près : « Bruno rejoint la table » est dit par la voix, pas écrit dans la liste.
  await host.page.getByText(second, { exact: true }).waitFor({ timeout: SETUP_TIMEOUT });
  await chooseOwnPace(host.page);
  await host.page.getByRole('button', { name: 'Commencer' }).click();
  const players = [host, guest];
  for (const { page } of players) await page.waitForURL(/\/table\//, { timeout: SETUP_TIMEOUT });
  for (const { page } of players) await dismissTutorial(page);

  // Le donneur est tiré au sort : c'est l'une ou l'autre page qui sert.
  const picker = (page) => page.getByRole('button', { name: /^\s*5\s*cartes\s*$/ });
  const dealer = await whoSees(players, picker);
  await picker(dealer.page).click();
  for (const { page } of players) await handCards(page).first().waitFor({ timeout: 25_000 });
  return { host, guest, code };
}

/** Celui des joueurs dont la page montre cet élément, quand on ne sait pas lequel. */
async function whoSees(players, locate, timeout = 20_000) {
  return Promise.any(
    players.map(async (player) => {
      await locate(player.page).first().waitFor({ timeout });
      return player;
    }),
  ).catch(() => {
    throw new Error(`aucun joueur ne voit ${locate(players[0].page)}`);
  });
}

/** Ce qui est écrit, et non dit : la voix (`Narrator.tsx`) dépose ses phrases hors de l'écran. */
const WRITTEN = ':not([data-voice] *)';

const handCards = (page) => page.locator('[aria-label="Votre main"] [data-card]');

/** Les cartes de la main, et pas seulement leur nombre : cinq autres cartes font aussi cinq. */
const handOf = async (page) =>
  (await handCards(page).evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card')))).sort();

/**
 * Le bandeau « À vous », au mot près.
 *
 * Une recherche de texte est une sous-chaîne par défaut : « À vous » trouverait
 * aussi « À vous — piochez une carte », et on ne distinguerait plus les deux
 * étapes du tour.
 */
const myTurnBanner = (page) => page.getByText('À vous', { exact: true });

/**
 * Attend notre tour de défausser, quoi que fassent les robots d'ici là.
 *
 * L'un d'eux peut annoncer avant que notre tour n'arrive : la manche s'arrête,
 * et il faut passer le décompte, voire donner, pour qu'un tour vienne.
 */
async function waitForMyTurn(page, timeout = 60_000) {
  const banner = myTurnBanner(page);
  const next = page.getByRole('button', { name: 'Manche suivante' });
  const picker = page.getByRole('button', { name: /^\s*5\s*cartes\s*$/ });
  const deadline = Date.now() + timeout;
  for (;;) {
    await banner.or(next).or(picker).first().waitFor({ timeout: Math.max(1, deadline - Date.now()) });
    if (await banner.isVisible()) return;
    // Le bouton peut disparaître entre le regard et le geste : on regarde à nouveau.
    await next.or(picker).first().click({ timeout: 2_000 }).catch(() => {});
  }
}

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
  await page.getByRole('button', { name: 'Passer' }).first().click();
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 });
}

/** Passe la phase de donne, que ce soit à nous de donner ou non. */
async function passDealing(page) {
  await dismissTutorial(page);
  const picker = page.getByRole('button', { name: /^\s*5\s*cartes\s*$/ }).first();
  await picker.or(handCards(page).first()).first().waitFor({ timeout: 25_000 });
  if (await picker.isVisible()) await picker.click();
  await handCards(page).first().waitFor({ timeout: 25_000 });
}

/** Attend notre tour, pose la première carte et pioche à l'aveugle. */
async function playOneTurn(page) {
  await waitForMyTurn(page);
  await handCards(page).first().click();
  await page.getByRole('button', { name: 'Défausser' }).click();
  await page.getByText('À vous — piochez une carte').waitFor({ timeout: 15_000 });
  await page.getByLabel(/Piocher à l’aveugle/).click();
  await eventuallyHidden(page.getByText('À vous — piochez une carte'));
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
  await page.getByRole('radio', { name: /Avatar/ }).nth(3).click();
  await capture(page, 'inscription');
  await signUp(page, 'Nico');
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

/**
 * Ouvrir le jeu quand le serveur ne répond pas.
 *
 * Le jeton rangé sur l'appareil est la seule clé d'un compte invité : personne
 * ne peut le lui rendre. L'application l'effaçait pourtant dès que `/api/me` ne
 * répondait pas — dans le métro, en avion, pendant un redéploiement — et
 * proposait de créer un nouveau compte par-dessus l'ancien. Aucune de ces
 * pannes ne dure ; la perte, si.
 *
 * Trois pannes, une seule promesse : le compte est toujours là, l'inscription
 * ne se montre jamais, et tout revient sans que le joueur recharge quoi que ce
 * soit. La dernière vérification est le contrepoids — un vrai refus de notre
 * API doit, lui, ramener à l'inscription, sinon l'appareil resterait bloqué.
 */
story('panne du serveur à l’ouverture', async () => {
  const player = await newPlayer('Fidèle');
  const { context, page } = player;
  const signUp = page.getByLabel('Votre pseudo');
  const home = page.getByRole('link', { name: /Mon profil — Fidèle/ });
  const waiting = page.getByText('On retrouve votre compte');

  /** À qui appartient le jeton de l'appareil — ou `null` s'il a disparu. */
  const owner = () =>
    page.evaluate(() => {
      const token = localStorage.getItem('zapzap.token');
      return token ? JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub : null;
    });
  const mine = await owner();

  // Le service worker sert l'application hors ligne : c'est lui qui rend le cas
  // possible en vrai, donc c'est avec lui qu'on le joue.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await home.waitFor({ timeout: SETUP_TIMEOUT });

  /* 1. Réseau coupé pour de bon, comme dans un tunnel. */
  await context.setOffline(true);
  await page.reload();
  check(await eventuallyVisible(home), 'réseau coupé : l’accueil s’ouvre avec le dernier profil connu');
  check(!(await signUp.isVisible()), 'réseau coupé : l’inscription ne se montre pas');
  check((await owner()) === mine, 'réseau coupé : le compte est toujours sur l’appareil');
  await capture(page, 'panne-reseau');

  await page.evaluate(() => (window.__sansRecharger = true));
  await context.setOffline(false);
  await page
    .getByRole('status')
    .filter({ hasText: 'Reconnexion' })
    .waitFor({ state: 'hidden', timeout: 15_000 })
    .catch(() => {});
  await page.getByRole('button', { name: /Créer une table/ }).click({ timeout: 5_000 }).catch(() => {});
  check(
    await page.waitForURL(/\/salon\//, { timeout: 15_000 }).then(() => true, () => false),
    'réseau revenu : on joue, avec le même compte',
  );
  check(await page.evaluate(() => window.__sansRecharger === true), 'réseau revenu : sans recharger la page');

  /*
   * 2. Le proxy répond, le jeu non : c'est à quoi ressemble un redéploiement.
   *
   * On retire aussi le profil gardé en mémoire. C'est la situation de tous ceux
   * qui avaient déjà un compte avant que l'application ne sache le retenir : un
   * jeton, et rien d'autre à montrer en attendant.
   */
  let reply = { status: 502, contentType: 'text/html', body: '<html><h1>502 Bad Gateway</h1></html>' };
  await context.route('**/api/me', (route) => (reply ? route.fulfill(reply) : route.continue()));
  await page.evaluate(() => localStorage.removeItem('zapzap.profile'));
  await page.goto('/');
  check(await eventuallyVisible(waiting), '502 : l’écran dit qu’on retrouve le compte');
  check(!(await signUp.isVisible()), '502 : l’inscription ne se montre pas');
  check((await owner()) === mine, '502 : le compte est toujours sur l’appareil');
  await capture(page, 'panne-reconnexion');
  await checkNoHorizontalOverflow(page, 'Reconnexion');
  await checkTapTargets(page, 'Reconnexion');

  /* 3. Un 401 qui ne vient pas de nous : une page d'erreur, pas un verdict. */
  reply = { status: 401, contentType: 'text/html', body: '<html><h1>401 Authorization Required</h1></html>' };
  await page.reload();
  check(await eventuallyVisible(waiting), '401 du proxy : on attend, on ne conclut pas');
  check((await owner()) === mine, '401 du proxy : le compte est toujours sur l’appareil');

  /* Et le service revient, sans que personne ne touche à rien. */
  await page.evaluate(() => (window.__sansRecharger = true));
  reply = null;
  check(await eventuallyVisible(home, 20_000), 'service revenu : l’accueil s’ouvre de lui-même');
  check(await page.evaluate(() => window.__sansRecharger === true), 'service revenu : sans recharger la page');
  check((await owner()) === mine, 'service revenu : c’est le même compte');

  /*
   * 4. Le contrepoids : quand notre API refuse le jeton, on le croit.
   *
   * Tant que le cookie sait encore de qui il s'agit, le compte revient avec un
   * jeton neuf. Sans lui, il n'y a plus rien à retrouver.
   */
  const dead = await page.evaluate(() => localStorage.getItem('zapzap.token'));
  reply = { status: 401, contentType: 'application/json', body: '{"error":"INVALID_TOKEN"}' };
  // Un jeton porte l'heure de sa signature : dans la même seconde, le neuf serait identique.
  await page.waitForTimeout(1_100);
  await page.reload();
  await page
    .waitForFunction((old) => ![null, old].includes(localStorage.getItem('zapzap.token')), dead, { timeout: 15_000 })
    .catch(() => {});
  check((await page.evaluate(() => localStorage.getItem('zapzap.token'))) !== dead, 'refus de notre API : le jeton mort est remplacé');
  check((await owner()) === mine && (await eventuallyVisible(home)), 'et le compte revient, le même');
  await context.clearCookies();
  await page.reload();
  check(await eventuallyVisible(signUp), 'refus de notre API : on repart de l’inscription');
  check((await owner()) === null, 'refus de notre API : le jeton mort est retiré');

  await closePlayer(player);
});

/**
 * Le lien magique ramène à un compte — entièrement.
 *
 * La connexion de jeu gardait l'identité qu'elle avait présentée en s'ouvrant :
 * l'écran affichait le compte retrouvé, et l'on s'asseyait à table sous
 * l'ancien nom. Le lien n'arrive que par e-mail : on répond à sa place.
 */
story('le lien magique ouvre l’autre compte', async () => {
  const player = await newPlayer('Neuve');
  const { context, page } = player;
  const old = await page.evaluate(async () => {
    const body = JSON.stringify({ pseudo: 'Ancienne', avatar: '🦊' });
    return (await fetch('/api/guest', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).json();
  });
  const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const { id } = await page.evaluate(() => JSON.parse(localStorage.getItem('zapzap.profile')).user);
  let peek = { status: 502, contentType: 'text/html', body: '<html><h1>502 Bad Gateway</h1></html>' };
  let opened = 0;
  await context.route('**/api/auth/link/peek', (route) => route.fulfill(peek));
  await context.route('**/api/auth/verify*', async (route) => {
    opened++;
    // Le temps que la connexion s'ouvre au nom de la première.
    await new Promise((done) => setTimeout(done, 700));
    await route.fulfill(json(200, { token: old.token, user: old.user }));
  });

  await page.goto('/verify?t=un-lien');
  check(
    await eventuallyVisible(page.getByText('Le lien ne peut pas encore être vérifié')),
    'serveur en panne : on attend, on ne déclare pas le lien expiré',
  );
  peek = json(200, { opens: { id: old.user.id, pseudo: 'Ancienne', games: 3 }, here: { id, games: 0, playing: false } });
  const keep = page.getByRole('button', { name: 'Garder Neuve' });
  check(await eventuallyVisible(keep, 15_000), 'serveur revenu : un autre compte est ici, on demande avant de le quitter');
  check(await eventuallyVisible(page.getByText(/Ce lien ouvre un autre compte.*Ancienne, 3 parties/)), 'en disant lequel arrive');
  check(await keep.evaluate((node) => node === document.activeElement), 'le choix sans danger a le focus');
  const eraseBox = page.getByLabel('Supprimer aussi le compte Neuve');
  check(!(await eraseBox.isChecked()), 'le supprimer aussi se propose, sans être choisi d’avance');
  const top = async () => Math.round((await eraseBox.boundingBox()).y);
  const before = await top();
  await eraseBox.check();
  check((await top()) === before, 'et la case ne bouge pas quand on la coche');
  await checkNoHorizontalOverflow(page, 'Un lien qui remplace un compte');
  await checkTapTargets(page, 'Un lien qui remplace un compte');
  await capture(page, 'lien-remplacer');
  await eraseBox.uncheck();
  await keep.click();
  await page.getByRole('link', { name: /Mon profil — Neuve/ }).waitFor({ timeout: SETUP_TIMEOUT });
  check(opened === 0, 'le garder n’a pas ouvert le lien');

  await page.goto('/verify?t=un-lien');
  await page.getByRole('button', { name: 'Remplacer par Ancienne' }).click();
  check(
    await eventuallyVisible(page.getByRole('link', { name: /Mon profil — Ancienne/ }), 15_000),
    'le remplacer mène à l’accueil, sur le compte retrouvé',
  );
  await page.getByRole('button', { name: /Créer une table/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  check(await eventuallyVisible(page.getByRole('listitem').filter({ hasText: 'Ancienne' })), 'à table aussi, on est le compte retrouvé');
  check(!(await page.getByText('Neuve').first().isVisible()), 'à table, plus trace de l’autre');

  peek = json(400, { error: 'LINK_EXPIRED' });
  await page.goto('/verify?t=un-vieux-lien');
  check(await eventuallyVisible(page.getByText('Lien invalide ou expiré')), 'lien refusé par le serveur : on le dit');
  await closePlayer(player);
});

/**
 * Une erreur se lit dans la langue de celui qui la reçoit.
 *
 * Le serveur envoie un code et, pour les anciens clients, une phrase en
 * français. L'écran affichait la phrase : un joueur néerlandophone lisait tout
 * le jeu dans sa langue, sauf au moment où quelque chose échouait.
 */
story('les erreurs parlent la langue du joueur', async () => {
  const guest = await newPlayer('Lotte');
  await guest.page.evaluate(() => localStorage.setItem('zapzap.locale', 'nl'));
  await guest.page.reload();
  await guest.page.getByRole('button', { name: /Nu spelen/ }).waitFor({ timeout: SETUP_TIMEOUT });

  await guest.page.locator('#join-code').fill('ZZZZ');
  await guest.page.getByRole('button', { name: 'Binnen', exact: true }).click();
  check(
    await eventuallyVisible(guest.page.getByText('Dit spel bestaat niet, of is afgelopen.')),
    'code inconnu : le refus est en néerlandais',
  );
  check(
    !(await guest.page.getByText('Cette partie n’existe pas').isVisible()),
    'code inconnu : plus un mot de français',
  );

  // L'exclusion passe par un autre chemin que les refus : c'est le serveur qui
  // parle le premier, et l'écran change sous les yeux du joueur.
  const host = await newPlayer('Hôte');
  await host.page.getByRole('button', { name: /Créer une table/ }).click();
  await host.page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  await guest.page.goto(`/salon/${codeOf(host.page)}`);
  await host.page.getByRole('button', { name: 'Retirer Lotte' }).click({ timeout: SETUP_TIMEOUT });
  check(
    await eventuallyVisible(guest.page.getByText('Je bent van de tafel verwijderd.')),
    'exclusion : l’accueil dit ce qui s’est passé, en néerlandais',
  );
  await capture(guest.page, 'exclusion-nl');

  await closePlayer(host);
  await closePlayer(guest);
});

story('changer de langue', async () => {
  const player = await newPlayer('Polyglotte');
  const { page } = player;
  await page.goto('/profil');
  await page.getByRole('button', { name: /Langue/ }).click();
  await page.locator('[data-locale="nl"]').click();
  check(
    (await eventually(() => page.locator('html').getAttribute('lang'), (lang) => lang === 'nl')) === 'nl',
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
  await page.getByRole('button', { name: 'Beginnen' }).click();
  await page.waitForURL(/\/table\//, { timeout: 15_000 });
  // Le bouton du menu est là quelle que soit la phase, et n'appartient qu'à la
  // table : le tutoriel, traduit lui aussi, ne peut pas répondre à sa place.
  check(await eventuallyVisible(page.getByRole('button', { name: 'Spelmenu' })), 'le tapis est traduit');
  await capture(page, 'table-nl');

  await page.goto('/profil');
  await page.getByRole('button', { name: /Taal/ }).click();
  await page.locator('[data-locale="fr"]').click();
  await eventually(() => page.locator('html').getAttribute('lang'), (lang) => lang === 'fr');
  await page.goto('/');
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Jouer maintenant/ }), 10_000),
    'on revient au français d’un geste',
  );
  await closePlayer(player);
});

/**
 * Le tout premier écran est dans la langue du téléphone.
 *
 * Il s'affichait en français, puis se traduisait : un quart de seconde, mais
 * c'est la première impression de douze langues sur treize.
 */
story('première visite d’un téléphone en néerlandais', async () => {
  const visit = async (delay) => {
    const context = await browser.newContext({ ...phone, baseURL: BASE_URL, locale: 'nl-BE', serviceWorkers: 'block' });
    openContexts.add(context);
    context.once('close', () => openContexts.delete(context));
    await context.route('**/assets/nl-*.js', async (route) => {
      await new Promise((done) => setTimeout(done, delay));
      await route.continue().catch(() => {});
    });
    await context.addInitScript(() => {
      window.__vus = [];
      const look = () => {
        const text = document.getElementById('root')?.innerText.trim();
        if (text) window.__vus.push(text);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const page = await context.newPage();
    await page.goto('/');
    const translated = await eventuallyVisible(page.getByText('Kies een naam'));
    const french = await page.evaluate(() => window.__vus.some((text) => text.includes('Choisissez un nom')));
    await context.close();
    return { translated, french };
  };

  const usual = await visit(200);
  check(usual.translated && !usual.french, 'aucun texte français avant le néerlandais');
  const slow = await visit(2_500);
  check(slow.french, 'traduction qui tarde : on montre le français plutôt que rien');
  check(slow.translated, 'traduction qui tarde : elle s’applique en arrivant');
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
    // L'écran est chargé à la demande : mesurer trop tôt, c'est mesurer du vide.
    await page.locator(`:is(h1, h2, p)${WRITTEN}`).first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(600);
    const gauche = await page.evaluate((shown) => {
      /*
       * On mesure le texte, pas le conteneur : c'est lui qui touchait le bord.
       * Le plus à gauche de tous les blocs de texte visibles donne la marge
       * réellement obtenue, quelle que soit la façon dont elle est produite.
       */
      const blocs = [...document.querySelectorAll(shown)].filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && el.textContent.trim().length > 0;
      });
      return blocs.length === 0 ? null : Math.min(...blocs.map((el) => el.getBoundingClientRect().left));
    }, `:is(h1, h2, p, li)${WRITTEN}`);
    check(
      gauche !== null && gauche >= 12,
      `${nom} : le texte ne colle pas au bord gauche (${gauche === null ? 'aucun texte' : `${Math.round(gauche)} px`})`,
    );

    // Et en haut : sur un téléphone à encoche, le titre doit respirer sous
    // l'horloge, pas s'y accrocher.
    const haut = await page.evaluate((shown) => {
      const premier = document.querySelector(shown);
      return premier ? premier.getBoundingClientRect().top : null;
    }, `:is(h1, h2, p)${WRITTEN}`);
    check(
      haut !== null && haut >= 12,
      `${nom} : le premier titre respire en haut (${haut === null ? 'aucun titre' : `${Math.round(haut)} px`})`,
    );
  }

  /*
   * La table n'a ni titre ni paragraphe au bord : ce sont ses deux repères de
   * coin qui s'y collaient, à quatre pixels. On la monte à six, sur le plus
   * étroit des téléphones puis couchée avec une encoche — là où l'air qu'on
   * rend aux coins se prend sur les sièges.
   */
  await closePlayer(player);
  // Au serveur pressé : à six et à 800 ms par coup, plus d'une manche sur trois
  // dépasse la minute et demie, et l'on attend ici son décompte.
  const server = await startFastServer();
  try {
    await checkTableCorners(server.url);
  } finally {
    server.stop();
  }
});

async function checkTableCorners(baseURL) {
  const player = await newPlayer('Marges', { baseURL });
  const { page } = player;
  await openTable(page, 5);
  await passDealing(page);
  const cdp = await player.context.newCDPSession(page);
  const none = { top: 0, left: 0, right: 0, bottom: 0 };
  for (const [nom, width, height, insets] of [
    ['table à 320 px', 320, 693, none],
    ['table sous une encoche', 390, 844, { ...none, top: 47, bottom: 34 }],
    ['table couchée avec encoche', 844, 390, { ...none, left: 47, right: 47, bottom: 21 }],
  ]) {
    await page.setViewportSize({ width, height });
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets });
    await page.waitForTimeout(300);
    await checkCorners(page, nom, insets);
    await checkHand(page, nom, insets);
    await capture(page, nom.replaceAll(' ', '-'));
  }

  // Au décompte, les deux repères passent au-dessus de la feuille : son titre
  // commence sous eux.
  await pause(page);
  const next = page.getByRole('button', { name: /^(Manche suivante|Voir le résultat de la partie)$/ });
  await next.waitFor({ timeout: 60_000 });
  await checkCorners(page, 'décompte couché', { ...none, left: 47, right: 47, bottom: 21 });
  await capture(page, 'décompte-couché');

  await closePlayer(player);
}

/** La main : aucune carte à moins de douze pixels du bord, ni sur sa voisine de tapis. */
async function checkHand(page, where, inset) {
  const found = await page.evaluate((inset) => {
    const cards = [...document.querySelectorAll('[data-hand] [data-card]')].map((el) => el.getBoundingClientRect());
    if (cards.length === 0) return null;
    const panel = document.querySelector('.zz-hand[data-side="true"]')?.getBoundingClientRect();
    const left = Math.min(...cards.map((c) => c.left)) - (panel ? panel.left : inset.left);
    const right = innerWidth - inset.right - Math.max(...cards.map((c) => c.right));
    return { count: cards.length, margin: Math.min(left, right) };
  }, inset);
  check(
    found !== null && found.margin >= 11.5,
    `${where} : la main ne touche pas les bords (${found === null ? 'introuvable' : `${found.count} cartes, ${Math.round(found.margin)} px`})`,
  );
}

/** La sortie et mon score : à douze pixels des bords utiles, et rien dessous. */
async function checkCorners(page, where, insets) {
  const found = await page.evaluate((inset) => {
    const box = (el) => el?.getBoundingClientRect();
    const menu = box(document.querySelector('button[aria-label="Menu de la partie"]'));
    const score = box(document.querySelector('[aria-label^="Votre score"]'));
    if (!menu || !score) return null;
    // Couché, c'est le panneau de la main qui borde le tapis à droite.
    const panel = box(document.querySelector('.zz-hand[data-side="true"]'));
    const right = panel ? panel.left : innerWidth - inset.right;
    const under = [...document.querySelectorAll('[data-fly^="seat:"], h2')].map(box);
    return {
      margin: Math.min(menu.left - inset.left, menu.top - inset.top, right - score.right, score.top - inset.top),
      menu: Math.min(menu.width, menu.height),
      covered: under.filter((b) =>
        [menu, score].some((c) => b.left < c.right - 1 && c.left < b.right - 1 && b.top < c.bottom - 1 && c.top < b.bottom - 1),
      ).length,
    };
  }, insets);
  check(
    found !== null && found.margin >= 11.5,
    `${where} : la sortie et le score respirent (${found === null ? 'introuvables' : `${Math.round(found.margin)} px`})`,
  );
  check(
    found !== null && found.menu >= 44 && found.covered === 0,
    `${where} : la sortie garde ses 44 px, aucun visage ni titre dessous${found?.covered ? ` — ${found.covered} couverts` : ''}`,
  );
}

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
    await eventuallyVisible(page.getByRole('button', { name: /contre deux robots/ })),
    'le raccourci solo contre robots est proposé',
  );
  await checkNoHorizontalOverflow(page, 'Accueil');
  await checkTapTargets(page, 'Accueil');
  await capture(page, 'accueil');

  // Un code inexistant doit se dire, pas se taire.
  await page.getByLabel(/On vous a envoyé un code/).fill('ZZZZ');
  await page.getByRole('button', { name: 'Entrer' }).click();
  check(await eventuallyVisible(page.getByText(/introuvable|existe pas/i)), 'un code inconnu affiche une erreur claire');

  // La liste des tables ouvertes est en bas, le refus s'écrit en haut : on doit le lire quand même.
  await page.setViewportSize({ width: 320, height: 568 });
  const host = await newPlayer('Fugace');
  await host.page.getByRole('button', { name: /Jouer maintenant/ }).click();
  await host.page.waitForURL(/\/salon\//, { timeout: SETUP_TIMEOUT });
  await page.goto('/');
  const open = page.getByRole('button').filter({ hasText: 'Table de Fugace' });
  // La liste vient d'arriver, et la suivante est dans cinq secondes : le temps de fermer la table sous ses yeux.
  await open.waitFor({ timeout: SETUP_TIMEOUT });
  await host.page.getByRole('button', { name: 'Quitter la partie' }).click();
  await host.page.waitForURL((url) => url.pathname === '/', { timeout: SETUP_TIMEOUT });
  await open.click();
  const refusal = page.getByRole('alert').filter({ hasText: 'existe pas' });
  check(
    (await eventuallyVisible(refusal)) && (await eventually(() => fullyOnScreen(page, refusal), Boolean, 2_000)),
    'table fermée entre-temps : le refus revient à l’écran',
  );
  await capture(page, 'accueil-refus');
  await closePlayer(host);
  await closePlayer(player);
});

story('premier joueur : le tutoriel', async () => {
  // Personne n'a jamais joué à ZapZap : ni plis, ni atout, et la manche se
  // termine sur une annonce. Le premier écran doit le dire.
  const player = await newPlayer('Novice');
  await player.page.getByRole('button', { name: /contre deux robots/ }).click();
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
    await eventuallyVisible(player.page.getByText(/ZapZap\s: le pari/)),
    'les quatre étapes se parcourent jusqu’à l’annonce',
  );
  await capture(player.page, 'tutoriel-4');
  await player.page.getByRole('button', { name: 'Jouer' }).click();
  check(
    await eventuallyHidden(player.page.getByRole('dialog', { name: /Comment on joue/ })),
    'il se referme et laisse jouer',
  );

  // Et il ne revient pas : on ne subit pas deux fois le même tutoriel. Il
  // s'ouvrirait avec la table, donc on attend qu'elle soit là pour en juger.
  await player.page.reload();
  await player.page.getByLabel('Menu de la partie').waitFor({ timeout: 15_000 });
  check(
    !(await eventuallyVisible(player.page.getByRole('dialog', { name: /Comment on joue/ }), 1_500)),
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
  const middle = page.getByRole('radiogroup', { name: 'Prendre au milieu' });
  check(
    await eventuallyVisible(page.getByText('Dans une suite, on ne prend que la première ou la dernière carte.')),
    'le salon dit ce qu’on prend dans une suite, avant même d’y toucher',
  );
  await middle.getByRole('radio', { name: 'Oui' }).click();
  check(await eventuallyVisible(page.getByText('Dans une suite, on prend la carte qu’on veut.')), 'et ce que le réglage y change');
  await page.getByRole('button', { name: /Première partie/ }).click();
  const dialog = page.getByRole('dialog', { name: /Comment on joue/ });
  check(await eventuallyVisible(dialog), 'le salon propose le tutoriel, sans attendre son tour à table');
  await page.getByRole('button', { name: 'Suivant' }).click();
  check(await eventuallyVisible(dialog.getByText(/au moins 2 cartes de toutes couleurs/)), 'il dit les suites de cette table');
  check(await eventuallyVisible(dialog.getByText(/Deux jokers/)), 'il explique les jokers quand la table en a');
  await page.getByRole('button', { name: 'Suivant' }).click();
  check(await eventuallyVisible(dialog.getByText(/n’importe quelle carte d’une suite/)), 'il dit qu’à cette table le milieu se prend');
  await page.getByRole('button', { name: 'Suivant' }).click();
  check(await eventuallyVisible(dialog.getByText(/Main à 7 points ou moins/)), 'il dit le seuil de cette table');
  await page.getByRole('button', { name: 'Compris' }).click();
  check(!(await page.getByRole('button', { name: /Première partie/ }).isVisible()), 'et ne se propose plus une fois lu');
  await closePlayer(player);
});

story('solo contre robots', async () => {
  const player = await newPlayer('Solo');
  await player.page.getByRole('button', { name: /contre deux robots/ }).click();
  await player.page.waitForURL(/\/table\//, { timeout: 20_000 });
  await dismissTutorial(player.page);
  check(true, 'le raccourci solo mène directement à la table, sans salon');
  await passDealing(player.page);
  const cards = await handCards(player.page).count();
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
  check(await eventuallyVisible(page.getByRole('link', { name: 'WhatsApp' })), 'on peut inviter par WhatsApp');
  check(await eventuallyVisible(page.getByRole('button', { name: /Copier/ })), 'on peut copier le lien');
  await checkNoHorizontalOverflow(page, 'Salon');
  await checkTapTargets(page, 'Salon');
  await capture(page, 'salon');

  check(
    !(await page.getByRole('button', { name: /Il faut 2 joueurs/ }).isEnabled()),
    'on ne peut pas commencer seul, et le bouton dit pourquoi',
  );

  await addBots(page, 1);
  check(await page.getByRole('button', { name: 'Commencer' }).isEnabled(), 'à deux, la partie peut commencer');

  // Les réglages sont repliés derrière une ligne qui dit ce qu'on va jouer.
  const rules = page.getByRole('button', { name: /Annonce à 5 points/ });
  check(await eventuallyVisible(rules), 'la ligne de résumé dit les règles de la table');
  check(!(await page.getByRole('radiogroup').first().isVisible().catch(() => false)), 'les réglages attendent qu’on les demande');
  await rules.click();

  // Sur le plus petit téléphone, « Suites » se lisait « S… » : une question se lit en entier.
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: 320, height });
  const cut = await page.getByRole('radiogroup').evaluateAll((groups) =>
    groups
      .map((group) => group.previousElementSibling)
      .filter((label) => label && label.scrollWidth > label.clientWidth)
      .map((label) => label.textContent),
  );
  check(cut.length === 0, `à 320 px, chaque réglage dit son nom en entier${cut.length ? ` (coupés : ${cut.join(', ')})` : ''}`);
  await checkNoHorizontalOverflow(page, 'Réglages à 320 px');
  await page.setViewportSize({ width, height });

  // Chaque réglage doit se voir prendre effet : un réglage qui ne remonte pas
  // est pire que pas de réglage du tout.
  for (const [label, value] of [
    ['On annonce avec au plus', '7 points'],
    ['Suites', 'Toutes couleurs'],
    ['Suite minimale', '2 cartes'],
    ['Prendre au milieu', 'Oui'],
    ['Rebond à 50 et 100', 'Non'],
    ['Jokers', 'Avec'],
    ['Qui peut entrer', 'Tout le monde'],
    ['Rythme', 'Chacun son heure'],
  ]) {
    // Deux réglages répondent par oui ou non : on cherche la réponse sous sa question.
    const option = page.getByRole('radiogroup', { name: label, exact: true }).getByRole('radio', { name: value, exact: true });
    const before = await option.getAttribute('aria-checked');
    await option.click();
    const after = await eventually(() => option.getAttribute('aria-checked'), (checked) => checked === 'true');
    check(before === 'false' && after === 'true', `le réglage « ${label} » passe à « ${value} »`);
  }
  await capture(page, 'salon-reglages');
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Annonce à 7 points.*Suites dès 2 cartes, toutes couleurs.*Toute carte d’une suite se prend/ })),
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

story('chacun son heure : la règle et l’échéance', async () => {
  const player = await newPlayer('Marie');
  const { page } = player;
  await page.getByRole('button', { name: /Créer une table/ }).click();
  await page.waitForURL(/\/salon\//, { timeout: 15_000 });
  await page.getByRole('button', { name: '+ Ajouter un robot' }).click();

  const rule = page.getByText(/24 heures pour jouer/);
  check((await rule.count()) === 0, 'en direct, le salon ne parle pas des 24 heures');
  await chooseOwnPace(page);
  check(await eventuallyVisible(rule), 'choisir « chacun son heure » affiche la règle des 24 heures');

  const guest = await newPlayer('Paul');
  await guest.page.goto(`/j/${codeOf(page)}`);
  check(await eventuallyVisible(guest.page.getByText(/24 heures pour jouer/)), 'l’invité la lit aussi');

  await page.getByRole('button', { name: 'Commencer' }).click();
  await page.waitForURL(/\/table\//, { timeout: 15_000 });
  // Le robot fait son affaire de son tour ; il reste un humain qu'on attend, et
  // la table n'en bouge plus. Lequel des deux, c'est le donneur tiré au sort.
  const mine = /Jouez avant .*\d\d:\d\d, sinon c’est l’exclusion/;
  const theirs = /(Marie|Paul) a jusqu’à .*\d\d:\d\d pour jouer/;
  const said = (page) => page.getByText(mine).or(page.getByText(theirs));
  check(
    (await eventuallyVisible(said(page), 20_000)) && (await eventuallyVisible(said(guest.page), 20_000)),
    'la table dit jusqu’à quand elle attend',
  );
  const lines = [await said(page).allInnerTexts(), await said(guest.page).allInnerTexts()].flat();
  check(
    lines.length === 2 && lines.filter((line) => mine.test(line)).length === 1,
    `chacun lit si c’est lui qu’on attend, ou un autre (« ${lines.join(' », « ')} »)`,
  );
  await checkNoHorizontalOverflow(page, 'Table, chacun son heure');
  await capture(page, 'chacun-son-heure');
  await closePlayer(guest);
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
  check(
    await eventuallyVisible(host.page.getByRole('listitem').filter({ hasText: 'Paul' })),
    'l’hôte voit le nouveau joueur arriver',
  );

  const byLink = await newPlayer('Léa');
  await byLink.page.goto(`/j/${code}`);
  await byLink.page.waitForURL(/\/salon\//, { timeout: 15_000 });
  check(codeOf(byLink.page) === code, 'le lien d’invitation /j/CODE mène à la table');
  check(await eventuallyVisible(host.page.getByRole('listitem').filter({ hasText: 'Léa' })), 'l’hôte la voit arriver aussi');
  check(await eventuallyVisible(host.page.getByText(/^Joueurs 3/)), 'la table compte maintenant trois joueurs');
  await capture(host.page, 'salon-a-trois');

  // Un joueur exclu doit revenir à l'accueil, pas rester sur un écran mort.
  await host.page.getByRole('button', { name: 'Retirer Léa' }).click();
  check(await reaches(byLink.page, /\/$/), 'le joueur exclu quitte le salon pour l’accueil');

  // Et un joueur qui s'en va de lui-même disparaît de la liste de l'hôte.
  await byCode.page.getByRole('button', { name: 'Quitter la partie' }).click();
  check(
    await eventuallyHidden(host.page.getByRole('listitem').filter({ hasText: 'Paul' })),
    'un joueur parti disparaît de la liste',
  );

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
    await eventuallyVisible(guest.getByText(`On vous invite à la table`), 10_000),
    'le lien d’invitation propose de créer un compte, en nommant la table',
  );
  await capture(guest, 'invitation-sans-compte');
  await signUp(guest, 'Invité');
  await guest.getByText('Invitez vos amis').waitFor({ timeout: 15_000 });
  check(codeOf(guest) === code, 'après inscription, il entre directement dans la table');
  check(await eventuallyVisible(host.page.getByText('Invité', { exact: true })), 'l’hôte le voit arriver');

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
  check(await eventuallyVisible(page.getByText(/^Joueurs 2/)), 'le robot rejoint la table qu’on regarde, pas la précédente');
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
  const banner = page.locator('[data-turn]');
  const text = (await banner.textContent()) ?? '';
  check(/À vous|Au tour de/.test(text), `le bandeau de tour nomme le joueur attendu (« ${text.trim()} »)`);

  await waitForMyTurn(page);
  check(true, 'notre tour arrive et le bandeau annonce l’étape de défausse');
  await capture(page, 'mon-tour');

  const before = await handCards(page).count();
  await handCards(page).first().click();
  check(
    await page.getByRole('button', { name: 'Défausser' }).isEnabled(),
    'le bouton Défausser s’active une fois une carte choisie',
  );
  await capture(page, 'selection');
  await page.getByRole('button', { name: 'Défausser' }).click();

  await page.getByText('À vous — piochez une carte').waitFor({ timeout: 15_000 });
  check(true, 'la défausse passe bien à l’étape « piocher »');
  check(
    await eventuallyVisible(page.getByText('vous avez posé', { exact: true })),
    'pendant qu’on pioche, le bandeau rappelle ce qu’on vient de poser',
  );
  check((await handCards(page).count()) === before - 1, 'la carte posée a quitté la main');
  await capture(page, 'pioche');

  await page.getByLabel(/Piocher à l’aveugle/).click();
  const after = await eventually(() => handCards(page).count(), (count) => count === before);
  check(after === before, `la main revient à ${before} cartes : on repioche toujours (${after})`);
  await closePlayer(player);
});

story('la défausse dit qui a posé', async () => {
  const { host, guest } = await tableForTwo('Alice', 'Bruno');
  const players = [host, guest];
  const mine = (page) => page.getByText('Vous avez posé', { exact: true });
  // Le pseudo est déjà écrit une fois, à la place du joueur : sa pose l'écrit
  // une seconde fois, au-dessus de la défausse.
  const mentions = (page, pseudo) => page.getByText(pseudo, { exact: true }).count();

  const first = await whoSees(players, myTurnBanner);
  const second = players.find((player) => player !== first);
  for (const [author, witness] of [
    [first, second],
    [second, first],
  ]) {
    const seated = await mentions(witness.page, author.pseudo);
    await playOneTurn(author.page);
    check(await eventuallyVisible(mine(author.page)), `${author.pseudo} a posé : son écran dit « Vous avez posé »`);
    const named = await eventually(
      () => mentions(witness.page, author.pseudo),
      (count) => count === seated + 1,
    );
    check(named === seated + 1, `et l’écran de ${witness.pseudo} nomme ${author.pseudo} sur la défausse`);
  }
  check(await eventuallyHidden(mine(first.page)), 'une pose chasse l’autre : le premier auteur s’efface');
  await capture(first.page, 'defausse-attribuee');

  await host.page.getByLabel('Envoyer une réaction').click();
  await host.page.getByRole('group', { name: 'Réactions' }).getByRole('button').first().click();
  const bubble = guest.page.getByRole('img', { name: 'Alice réagit' });
  check(await eventuallyVisible(bubble), 'une réaction s’affiche chez l’autre, à la place de son auteur');
  check(await eventuallyHidden(bubble), 'puis s’envole d’elle-même');

  await closePlayer(guest);
  await closePlayer(host);
});

story('cartes passées et réactions', async () => {
  const { player } = await tableWithBots('Mémoire');
  const { page } = player;
  await passDealing(page);
  await playOneTurn(page);
  // Quand c'est à nous, la table attend : aucun robot ne changera l'écran
  // pendant qu'on l'examine.
  await waitForMyTurn(page);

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
   * `elementFromPoint`, et non `isVisible` : ce dernier dit seulement qu'un
   * élément a une boîte, pas ce qui se trouve **par-dessus**. On demande donc au
   * navigateur ce qu'il y a réellement à l'endroit de chaque carte.
   */
  const main = await handCards(page).evaluateAll((cartes) =>
    cartes.map((carte) => {
      const box = carte.getBoundingClientRect();
      const dessus = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.width > 0 && dessus !== null && !carte.contains(dessus);
    }),
  );
  check(
    main.length > 0 && main.every(Boolean),
    `le panneau couvre les ${main.length} cartes de la main : il est modal pour l’œil comme pour le clavier`,
  );
  await capture(page, 'cartes-passees');

  // Échap referme : la promesse d'`aria-modal` doit être tenue.
  await page.keyboard.press('Escape');
  check(await eventuallyHidden(memoire), 'Échap referme le panneau, comme le promet aria-modal');

  await page.getByLabel('Envoyer une réaction').click();
  check(await eventuallyVisible(page.getByRole('group', { name: 'Réactions' })), 'la rangée de réactions s’ouvre');
  await closePlayer(player);
});

story('rien n’arrête un lecteur d’écran', async () => {
  const context = await newContext();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByLabel('Votre pseudo').waitFor({ timeout: SETUP_TIMEOUT });
  await checkAccessible(page, 'l’inscription');
  await signUp(page, 'Louise');
  await page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: SETUP_TIMEOUT });
  await checkAccessible(page, 'l’accueil');
  await page.goto('/profil');
  await page.getByRole('heading', { level: 1 }).waitFor();
  await checkAccessible(page, 'le profil');
  await page.goto('/regles');
  await page.getByRole('heading', { level: 1 }).waitFor();
  await checkAccessible(page, 'les règles');
  await page.goto('/');
  await createTable(page);
  await addBots(page, 1);
  await checkAccessible(page, 'le salon');
  await context.close();

  // Le décompte et la fin se vérifient là où une partie y arrive : « fin de partie ».
  const { host, guest } = await tableForTwo('Alice', 'Bruno');
  const active = await whoSees([host, guest], myTurnBanner);
  await checkAccessible(active.page, 'la table à mon tour');
  await checkAccessible((active === host ? guest : host).page, 'la table au tour d’un autre');
  await active.page.getByRole('button', { name: /^Masquer ou signaler/ }).click();
  await active.page.getByRole('dialog').waitFor();
  await checkAccessible(active.page, 'la feuille « masquer, signaler »');
  await closePlayer(guest);
  await closePlayer(host);
});

story('masquer un joueur, ou le signaler', async () => {
  const { host, guest } = await tableForTwo('Alice', 'Malpoli');
  const { page } = host;
  const sheet = page.getByRole('dialog');
  const nameSeen = page.locator(`:text-is("Malpoli")${WRITTEN}`);
  const react = async () => {
    await guest.page.getByLabel('Envoyer une réaction').click();
    await guest.page.getByRole('group', { name: 'Réactions' }).getByRole('button').first().click();
  };

  // Deux gestes : le siège, puis le motif.
  await page.getByRole('button', { name: 'Masquer ou signaler Malpoli' }).click();
  check(await eventuallyVisible(sheet), 'toucher un adversaire ouvre sa feuille');
  await capture(page, 'masquer-signaler');
  const heights = await sheet.getByRole('button').evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height));
  // Lue pendant que la feuille monte, une hauteur de 44 peut valoir 43,99997.
  check(Math.min(...heights) > 43.99, `chaque ligne de la feuille se touche du doigt (${heights.map(Math.round).join(', ')} px)`);
  await sheet.getByRole('button', { name: 'Nom choquant' }).click();
  check(await eventuallyVisible(sheet.getByText('C’est signalé, merci.')), 'un motif touché, le signalement est parti');
  check(
    await eventually(() => page.evaluate(() => document.activeElement?.textContent), (text) => text === 'C’est signalé, merci.'),
    'le focus passe à la réponse, qui se lit alors toute seule',
  );

  await react();
  check(await eventuallyVisible(page.getByRole('img', { name: 'Malpoli réagit' })), 'ses réactions se voient encore');
  await sheet.getByRole('button', { name: /^Masquer/ }).click();
  check(await eventuallyVisible(sheet.getByRole('heading', { name: 'Masqué' })), 'masqué, il perd son nom sur-le-champ');
  await page.keyboard.press('Escape');
  check(await eventuallyHidden(nameSeen), 'son nom n’est plus écrit nulle part à la table');
  await capture(page, 'joueur-masque');

  await page.waitForTimeout(3_000); // la bulle d'avant s'est effacée
  await react();
  await page.waitForTimeout(700);
  check((await page.getByRole('img', { name: /réagit$/ }).count()) === 0, 'ses réactions n’arrivent plus');
  check(await guest.page.getByText('Alice', { exact: true }).first().isVisible(), 'lui ne voit aucune différence');

  await page.reload();
  check(
    await eventuallyVisible(page.getByRole('button', { name: 'Masquer ou signaler Masqué' })),
    'il le reste après un rechargement : la liste est gardée par le compte',
  );

  // Et l'on revient en arrière depuis le profil, sans l'avoir en face.
  await page.goto('/profil');
  await page.getByRole('button', { name: /^Joueurs masqués/ }).click();
  await page.getByRole('button', { name: 'Ne plus masquer Malpoli' }).click();
  check(await eventuallyVisible(page.getByText('Vous ne masquez personne.')), 'le profil permet de le démasquer');
  await closePlayer(guest);
  await closePlayer(host);
});

story('le panneau des cartes passées suit la partie', async () => {
  // Deux humains, et non des robots : c'est nous qui décidons quand l'autre
  // joue, donc le coup tombe forcément pendant que le panneau est ouvert.
  const { host, guest } = await tableForTwo('Marc', 'Nour');
  const player = await whoSees([host, guest], myTurnBanner);
  const { page } = player === host ? guest : host;

  await page.getByLabel('Voir les cartes déjà passées').click();
  await page.getByText('Ce qui court encore').waitFor({ timeout: 15_000 });
  const buried = async () => (await page.getByText(/^Enterré — /).allInnerTexts()).join() || 'rien';
  const before = await buried();
  await playOneTurn(player.page);
  const after = await eventually(buried, (text) => text !== before);
  check(after !== before, `un coup joué pendant qu’il est ouvert s’y ajoute (${before}, puis ${after})`);

  await closePlayer(guest);
  await closePlayer(host);
});

story('quitter une table et la retrouver', async () => {
  // Face à un autre humain, et pendant son tour : la table l'attend. Laissée à
  // des robots pressés, elle avait parfois fini sa manche à notre retour, et
  // l'écran montrait le décompte à la place de la main.
  const { host, guest, code } = await tableForTwo('Revenant', 'Témoin');
  const awaited = await whoSees([host, guest], myTurnBanner);
  const [player, witness] = awaited === host ? [guest, host] : [host, guest];
  const { page } = player;
  const hand = (await handOf(page)).join(' ');

  // Pendant que la partie tourne, et que son propriétaire y est assis : une
  // table que son dernier joueur a quittée n'existe plus, et ne prouverait rien.
  const stranger = await newPlayer('Autre');
  await stranger.page.getByLabel(/On vous a envoyé un code/).fill(code);
  await stranger.page.getByRole('button', { name: 'Entrer' }).click();
  check(
    await eventuallyVisible(stranger.page.getByText('La partie a déjà commencé.')),
    'une partie déjà lancée ne s’ouvre pas à un inconnu, et le lui dit',
  );
  check(new URL(stranger.page.url()).pathname === '/', 'il reste à l’accueil');
  await closePlayer(stranger);

  await page.getByLabel('Menu de la partie').click();
  await page.getByRole('button', { name: /Retour au menu principal/ }).click();
  const ongoing = page.getByRole('button', { name: new RegExp(code) });
  check(await eventuallyVisible(ongoing), 'la partie quittée est proposée à l’accueil, sous son code');
  await ongoing.click();
  await page.waitForURL(new RegExp(`/table/${code}`), { timeout: 15_000 });
  const found = await eventually(async () => (await handOf(page)).join(' '), (now) => now === hand, 25_000);
  check(found === hand, `un geste suffit pour y retrouver sa main (${hand}, puis ${found})`);

  await page.getByLabel('Menu de la partie').click();
  await page.getByRole('button', { name: /Quitter définitivement la partie/ }).click();
  await page.getByRole('button', { name: 'Quitter définitivement', exact: true }).click();
  await page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  check(true, 'le départ définitif demande confirmation puis ramène à l’accueil');
  check(!(await eventuallyVisible(ongoing, 1_500)), 'et la partie n’y est plus proposée');
  await closePlayer(witness);
  await closePlayer(player);
});

const pausedBanner = (page) => page.getByText('En pause — un robot joue pour vous');

/** Met sa place en pause depuis le menu de la table. */
async function pause(page) {
  await page.getByLabel('Menu de la partie').click();
  await page.getByRole('button', { name: /Faire une pause/ }).click();
  await pausedBanner(page).waitFor({ timeout: 10_000 });
}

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
  await page.getByRole('button', { name: 'Reprendre la partie' }).click();

  await waitForMyTurn(page);
  const hand = (await handOf(page)).join(' ');
  await pause(page);
  check(true, 'la pause s’annonce clairement, avec un moyen de reprendre');
  await capture(page, 'en-pause');

  // La table nous attendait : si la main change, c'est qu'un robot a joué pour nous.
  const played = await eventually(async () => (await handOf(page)).join(' '), (now) => now !== hand, 20_000);
  check(played !== hand, 'un robot joue nos tours pendant ce temps');
  check(await pausedBanner(page).isVisible(), 'la pause tient pendant que la table avance');

  await page.getByRole('button', { name: /reprendre/i }).first().click();
  check(await eventuallyHidden(pausedBanner(page)), 'on reprend sa place d’un geste');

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
  // Notre tour : la table nous attend, la main ne peut pas changer entre les deux.
  await waitForMyTurn(page);
  const before = (await handOf(page)).join(' ');

  await page.reload();
  await handCards(page).first().waitFor({ timeout: 25_000 });
  const after = (await handOf(page)).join(' ');
  check(after === before, `après rechargement, on retrouve les mêmes cartes (${before})`);
  check(await eventuallyVisible(myTurnBanner(page)), 'et c’est toujours à nous');
  await capture(page, 'reconnexion');
  await closePlayer(player);
});

/**
 * Le réseau d'un joueur, entre les mains du test.
 *
 * `setOffline` laisse vivre les WebSocket déjà ouverts : on passe par eux.
 */
async function controlledNetwork(page) {
  const network = { down: false, deaf: false, rewrite: (message) => message, sockets: new Set() };
  await page.routeWebSocket(/socket\.io/, (ws) => {
    // Un paquet illisible, et non une fermeture : fermer un WebSocket simulé
    // avant son ouverture ne prévient pas la page, qui attendrait vingt
    // secondes. Ceci fait échouer la tentative comme un réseau absent.
    if (network.down) return ws.send('x');
    const server = ws.connectToServer();
    network.sockets.add(ws);
    ws.onMessage((message) => {
      if (network.down) return;
      server.send(network.rewrite(message));
    });
    server.onMessage((message) => {
      // `42` et `43` : les vues et les accusés. Les battements passent toujours.
      if (network.down || (network.deaf && /^4[23]/.test(String(message)))) return;
      ws.send(message);
    });
    ws.onClose(() => {
      network.sockets.delete(ws);
      server.close();
    });
  });
  network.cut = async () => {
    network.down = true;
    for (const ws of network.sockets) await ws.close();
    network.sockets.clear();
  };
  return network;
}

/**
 * Un geste fait dans un tunnel ne part pas à la sortie.
 *
 * Il restait en file et se jouait à la reconnexion, après avoir été annoncé
 * comme perdu : une carte posée qu'on croyait reprise, et, à deux tables, un
 * abandon qui touchait celle qu'on ne regardait pas.
 */
story('les gestes faits pendant une coupure', async () => {
  const player = await newPlayer('Tunnel');
  const { page } = player;
  const network = await controlledNetwork(page);
  const hand = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[aria-label="Votre main"] [data-card]')].map((card) => card.dataset.card).join(' '),
    );
  const myTables = () =>
    page.evaluate(async () => {
      const authorization = `Bearer ${localStorage.getItem('zapzap.token')}`;
      const body = await (await fetch('/api/me/games', { headers: { authorization } })).json();
      return body.games.map((game) => game.code);
    });
  const seated = async () => {
    await page.goto('/');
    const code = await openTable(page);
    await passDealing(page);
    return code;
  };
  const lost = page.getByText('Pas de connexion au serveur.');
  const back = () =>
    page.getByRole('status').filter({ hasText: 'Reconnexion' }).waitFor({ state: 'hidden', timeout: 15_000 });

  const first = await seated();
  const second = await seated();
  await page.getByText('À vous', { exact: true }).waitFor({ timeout: 40_000 });

  /* 1. Une défausse hors ligne. */
  const before = await hand();
  await network.cut();
  await page.waitForTimeout(300);
  await page.locator('[aria-label="Votre main"] [data-card]').first().click();
  await page.getByRole('button', { name: 'Défausser' }).click();
  check(await eventuallyVisible(lost, 2_000), 'défausse hors ligne : on le dit tout de suite');
  check((await hand()) === before, 'défausse hors ligne : la carte revient en main');
  await capture(page, 'geste-hors-ligne');

  /* 2. Un départ définitif hors ligne. */
  await page.getByLabel('Menu de la partie').click();
  await page.getByRole('button', { name: /Quitter définitivement la partie/ }).click();
  await page.getByRole('button', { name: 'Quitter définitivement', exact: true }).click();
  await page.waitForTimeout(500);
  check(codeOf(page) === second, 'départ définitif hors ligne : on reste à table');

  network.down = false;
  await back();
  await page.waitForTimeout(1_500);
  check((await hand()) === before, 'réseau revenu : aucune carte n’est partie toute seule');
  const kept = await myTables();
  check(kept.includes(second), 'réseau revenu : la table affichée n’est pas abandonnée');
  check(kept.includes(first), 'réseau revenu : l’autre table non plus');

  /* 3. Le coup passe, mais la réponse se perd. */
  await page.getByText('À vous', { exact: true }).waitFor({ timeout: 40_000 });
  const held = (await hand()).split(' ').length;
  network.deaf = true;
  await page.locator('[aria-label="Votre main"] [data-card]').first().click();
  await page.getByRole('button', { name: 'Défausser' }).click();
  await page.waitForTimeout(7_500);
  network.deaf = false;
  check(
    await eventuallyVisible(page.getByText('À vous — piochez une carte'), 5_000),
    'réponse perdue : l’écran retrouve la partie là où elle en est',
  );
  check((await hand()).split(' ').length === held - 1, 'réponse perdue : la carte est posée une fois, pas deux');
  check(!(await page.getByText('Le serveur ne répond pas.').isVisible()), 'réponse perdue : aucun échec annoncé à tort');

  await closePlayer(player);
});

/**
 * On revient, et la table n'est plus là.
 *
 * Téléphone verrouillé pendant que la partie se terminait : le serveur efface
 * vite une table finie et vide. L'écran gardait la dernière vue, « À vous »
 * compris, et plus rien n'y répondait.
 */
story('la table a disparu pendant l’absence', async () => {
  const player = await newPlayer('Absent');
  const { page } = player;
  const network = await controlledNetwork(page);
  await page.goto('/');
  const code = await openTable(page);
  await passDealing(page);

  await network.cut();
  // La table existe encore sur ce serveur : on lui en demande une qui n'existe pas.
  network.rewrite = (message) => String(message).replace(`"code":"${code}"`, '"code":"ZZZZ"');
  network.down = false;
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Jouer maintenant/ }), 15_000),
    'on se retrouve à l’accueil, pas devant une table morte',
  );
  check(
    await eventuallyVisible(page.getByText('Cette partie n’existe pas ou est terminée.')),
    'l’accueil dit ce qui s’est passé',
  );
  await closePlayer(player);
});

/**
 * Un écran qui casse n'emporte pas l'application.
 *
 * Une exception de rendu vidait la page entière, et une application installée
 * n'a pas de bouton pour recharger. Deux causes réelles : un fichier disparu
 * depuis une publication, et une vue que ce client ne sait pas lire.
 */
story('un écran qui casse', async () => {
  // Sans service worker : c'est l'invité à sa première visite, le seul à qui un
  // fichier peut manquer.
  const player = await newPlayer('Naufrage', { serviceWorkers: 'block' });
  const { context, page } = player;
  const crashed = page.getByRole('alert').filter({ hasText: 'Cet écran s’est arrêté' });
  const reload = page.getByRole('button', { name: 'Recharger' });
  const history = page.getByRole('link', { name: /historique/i });

  /* 1. Le fichier d'un écran n'existe plus, la page se recharge et trouve le nouveau. */
  let missing = 1;
  await context.route('**/assets/History-*.js', (route) =>
    missing-- > 0 ? route.fulfill({ status: 404, body: 'Not found' }) : route.continue(),
  );
  await page.evaluate(() => (window.__avant = true));
  await history.click();
  check(
    await eventuallyVisible(page.getByRole('heading', { name: 'Vos parties' })),
    'fichier disparu : l’écran demandé finit par s’ouvrir',
  );
  check(await page.evaluate(() => window.__avant === undefined), 'fichier disparu : la page s’est rechargée seule');

  /* 2. Recharger n'y a rien changé : on le dit, sans tourner en boucle. */
  missing = Infinity;
  await page.goto('/');
  await page.evaluate(() => (window.__avant = true));
  await history.click();
  check(await eventuallyVisible(crashed), 'fichier toujours absent : un message, pas un écran vide');
  check(await reload.isVisible(), 'fichier toujours absent : un bouton pour recharger');
  check(await page.evaluate(() => window.__avant === true), 'fichier toujours absent : aucun rechargement en boucle');
  await checkTapTargets(page, 'Écran cassé');
  await capture(page, 'ecran-casse');
  await page.goBack();
  check(
    await eventuallyVisible(page.getByRole('button', { name: /Jouer maintenant/ })),
    'le retour arrière ramène à l’accueil',
  );

  /* 3. À table, une vue illisible : une fois, puis toujours. */
  let unreadable = 0;
  let repeatView = () => {};
  await page.routeWebSocket(/socket\.io/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage(function relay(message) {
      const isView = typeof message === 'string' && message.includes('"game:view"');
      if (isView) repeatView = () => relay(message);
      ws.send(isView && unreadable-- > 0 ? message.replace('"handCounts"', '"autreFormat"') : message);
    });
  });
  await page.goto('/');
  await openTable(page);
  await passDealing(page);
  // À notre tour, la table attend : aucune autre vue ne vient se mêler aux
  // nôtres, et la main à retrouver est exactement celle-ci.
  await waitForMyTurn(page);
  const hand = (await handOf(page)).join(' ');
  const recovered = async (timeout) =>
    (await eventually(async () => (await handOf(page)).join(' '), (now) => now === hand, timeout)) === hand;
  let exceptions = 0;
  page.on('console', (message) => {
    if (message.type() === 'error' && /undefined/.test(message.text())) exceptions++;
  });

  unreadable = 1;
  repeatView();
  await page.waitForTimeout(1_500);
  check(exceptions > 0 && !(await crashed.isVisible()), 'une vue illisible : le joueur n’en voit rien');
  check(await recovered(), 'une vue illisible : la table se redemande et revient seule');

  unreadable = Infinity;
  repeatView();
  check(await eventuallyVisible(crashed, 15_000), 'des vues toujours illisibles : un message, pas un écran vide');
  unreadable = 0;
  await reload.click();
  check(await recovered(20_000), '« Recharger » ramène à la partie');

  // Les exceptions sont provoquées : elles ne comptent pas contre l'application.
  player.errors.length = 0;
  await closePlayer(player);
});

story('les règles sans exécuter de script', async () => {
  // Ce que lit un moteur de recherche, ou un navigateur qui bloque les scripts.
  const context = await newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/nl/spelregels');
  check(await eventuallyVisible(page.getByRole('heading', { level: 1 })), 'la page de règles se lit sans script');
  check((await page.locator('html').getAttribute('lang')) === 'nl', 'elle dit sa langue');
  check((await page.getByRole('heading', { level: 2 }).count()) > 5, 'et contient tout le texte, section par section');
  await checkNoHorizontalOverflow(page, 'Règles sans script');
  await capture(page, 'regles-sans-script');
  const robots = async (path) => (await context.request.get(path)).headers()['x-robots-tag'];
  check((await robots('/nl/spelregels')) === undefined, 'elle peut être trouvée');
  check((await robots('/table/KRTL')) === 'noindex', 'une table, non');
  check((await context.request.get('/nulle-part')).status() === 404, 'une adresse inconnue répond 404');
  await context.close();

  // Avec les scripts, la même adresse ouvre l'écran des règles du jeu.
  const visitor = await newContext();
  const live = await visitor.newPage();
  await live.goto('/fr/regles');
  await live.waitForFunction(() => document.title === 'Comment on joue — ZapZap' && performance.now() > 500);
  await live.getByRole('link', { name: '← Retour' }).click();
  check(await eventuallyVisible(live.getByLabel('Votre pseudo'), 15_000), 'on en revient à l’accueil');
  await visitor.close();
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
  check(await eventuallyVisible(page.getByRole('heading', { name: 'Vos parties' })), 'l’historique s’ouvre');
  check(
    await eventuallyVisible(page.getByText(/Aucune partie terminée pour l’instant/)),
    'et dit qu’il est vide, au lieu de le montrer',
  );
  await checkNoHorizontalOverflow(page, 'Historique');
  await capture(page, 'historique');

  await page.goto('/profil');
  const pseudo = page.getByLabel(/pseudo/i).first();
  await pseudo.waitFor({ timeout: 15_000 });
  check(
    (await eventually(() => pseudo.inputValue(), (value) => value === 'Curieux')) === 'Curieux',
    'le profil est pré-rempli avec le pseudo courant, même en accès direct',
  );
  await checkNoHorizontalOverflow(page, 'Profil');
  await checkTapTargets(page, 'Profil');
  await capture(page, 'profil');

  // Sans réseau, le bouton ne faisait rien et n'en disait rien.
  const failure = page.getByRole('alert').filter({ hasText: 'Quelque chose n’a pas marché' });
  await player.context.setOffline(true);
  await page.getByRole('button', { name: /^Enregistrer/ }).click();
  check(await eventuallyVisible(failure), 'hors ligne : l’enregistrement manqué se dit');
  await player.context.setOffline(false);
  await page.getByRole('button', { name: /^Enregistrer/ }).click();
  await failure.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
  check(!(await failure.isVisible()), 'réseau revenu : l’enregistrement passe');

  // Ses données : un vrai fichier, daté, sans son nom dessus.
  const ask = page.getByRole('button', { name: 'Télécharger mes données' });
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 10_000 }), ask.click()]);
  check(/^zapzap-\d{4}-\d{2}-\d{2}\.json$/.test(file.suggestedFilename()), `ses données arrivent en ${file.suggestedFilename()}`);
  const { account } = JSON.parse(readFileSync(await file.path(), 'utf8'));
  check(account.pseudo === 'Curieux' && account.id === (await idOf(page)), 'et ce sont les siennes');
  check(await eventuallyVisible(page.getByText(/^Cherchez zapzap-.*dans vos téléchargements/)), 'l’écran dit où les chercher');
  await ask.scrollIntoViewIfNeeded();
  await checkNoHorizontalOverflow(page, 'Ses données');
  await capture(page, 'profil-donnees');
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
  const paper = page.locator('[data-cardback="paper"]');
  const chosen = () =>
    eventually(() => paper.getAttribute('aria-checked', { timeout: 15_000 }), (checked) => checked === 'true');
  check((await paper.getAttribute('aria-checked')) === 'false', 'le dos papier n’est pas celui d’origine');
  await paper.click();
  check((await chosen()) === 'true', 'le dos choisi est retenu');
  await capture(page, 'dos-de-carte');
  await page.reload();
  check((await chosen()) === 'true', 'le choix survit au rechargement');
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
  // vaut rien qu'un classement d'une seule personne, soi-même en tête. On attend
  // la réponse du serveur : avant elle, il se tait de toute façon. L'histoire
  // « fin de partie et revanche » vérifie qu'il sait aussi parler.
  await Promise.all([page.waitForResponse(/\/api\/me\/leaderboard/), page.goto('/historique')]);
  await page.getByText(/Aucune partie terminée/).waitFor({ timeout: 15_000 });
  check(
    !(await eventuallyVisible(page.getByText('Classement entre vous'), 1_000)),
    'le classement se tait tant qu’on n’a joué avec personne',
  );
  await closePlayer(player);
});

story('notifications dans Safari sur iPhone', async () => {
  // Un onglet Safari n'a ni `PushManager` ni `Notification` : on les retire au
  // navigateur de test, qui se présente déjà comme un iPhone.
  const player = await newPlayer('Pommier');
  const { page } = player;
  await page.addInitScript(() => {
    delete window.PushManager;
    delete window.Notification;
  });
  await page.goto('/profil');
  const enable = page.locator('[data-push-toggle]');
  check(await eventuallyVisible(enable, 15_000), 'le réglage ne disparaît pas : on peut demander à être prévenu');
  const gesture = page.getByRole('listitem').filter({ hasText: /Sur l’écran d’accueil/ });
  check(!(await gesture.isVisible()), 'rien ne s’explique avant qu’on le demande');
  await enable.click();
  check(await eventuallyVisible(gesture), 'le toucher montre comment ajouter ZapZap à l’écran d’accueil');
  await checkNoHorizontalOverflow(page, 'Notifications sur iPhone');
  await capture(page, 'notifications-iphone');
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
  const suggestion = page.getByText('Mettez ZapZap sur votre écran d’accueil');

  /*
   * Elle n'arrive pas tout de suite : quelqu'un qui ouvre l'application veut
   * jouer, pas lire une suggestion. C'est la page qui relève les heures, sans
   * quoi on mesurerait la lenteur de la machine avec celle de la suggestion.
   */
  await page.addInitScript(() => {
    window.firstSeen = {};
    const note = () => {
      const text = document.body?.textContent ?? '';
      if (text.includes('Jouer maintenant')) window.firstSeen.home ??= performance.now();
      if (text.includes('Mettez ZapZap')) window.firstSeen.suggestion ??= performance.now();
    };
    new MutationObserver(note).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  check(await eventuallyVisible(suggestion, 15_000), 'la suggestion d’ajout finit par apparaître');
  const seen = await page.evaluate(() => window.firstSeen);
  const delay = Math.round(seen.suggestion - seen.home);
  check(delay >= 1_000, `elle ne coupe pas la première seconde (${delay} ms après l’accueil)`);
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
  check(await eventuallyHidden(suggestion), 'elle se referme d’un geste');
  await page.reload();
  await page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  check(!(await eventuallyVisible(suggestion, 4_000)), 'et ne revient pas au rechargement suivant');
  await closePlayer(player);
});

/**
 * L'installation vue d'iOS : un stockage vide, et la copie des cookies.
 *
 * C'est Apple qui fait la copie, à partir d'iOS 17.2 ; ici on l'imite. Ce que
 * l'on vérifie est tout le reste : ce que Safari tient prêt, et ce que
 * l'application en fait.
 */
async function installFrom(player, cookies) {
  cookies ??= await player.context.cookies();
  const context = await newContext({ storageState: { cookies, origins: [] } });
  await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page, errors, pseudo: `${player.pseudo} installé` };
}

const idOf = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('zapzap.profile')).user.id);

/** Le formulaire, même un instant, inviterait à repartir de zéro : c'est la page qui surveille. */
const watchSignUp = (page) =>
  page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('form input[maxlength="20"]')) window.askedForName = true;
    }).observe(document, { childList: true, subtree: true });
  });

story('Safari a vidé le stockage', async () => {
  const player = await newPlayer('Reinette');
  const { page, context } = player;
  const account = await idOf(page);
  const home = page.getByRole('button', { name: /Jouer maintenant/ });
  const form = page.getByLabel('Votre pseudo');
  const emptyStorage = () => page.evaluate(() => localStorage.clear());
  await watchSignUp(page);

  // Deux fois : ce qui rend le compte doit rester bon pour la suivante.
  for (const time of ['une première fois', 'et une seconde']) {
    await emptyStorage();
    await page.reload();
    check(await eventuallyVisible(home, 15_000), `le compte revient, ${time}`);
    check((await idOf(page)) === account && !(await page.evaluate(() => window.askedForName)), 'le même, sans formulaire');
  }

  // Le joueur efface lui-même les données du site : cookies compris, il repart de zéro.
  const kept = await context.cookies();
  await emptyStorage();
  await context.clearCookies();
  await page.reload();
  check(await eventuallyVisible(form, 15_000), 'qui efface les données du site repart de zéro');

  // Un compte supprimé ne revient ni ici, ni par une copie de ce cookie.
  await context.addCookies(kept);
  await page.reload();
  check(await eventuallyVisible(home, 15_000), 'le cookie seul suffit à le rendre');
  await page.goto('/profil');
  await page.getByRole('button', { name: 'Supprimer mon compte' }).click();
  await page.getByRole('button', { name: 'Confirmer la suppression définitive' }).click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: SETUP_TIMEOUT });
  check(await eventuallyVisible(form, 15_000), 'le compte supprimé ne revient pas');
  check((await context.cookies()).length === 0, 'et son cookie est parti avec lui');
  await context.addCookies(kept);
  // Il reste là, n'ouvre rien, et ne coûte qu'une question à chaque ouverture.
  let asked = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/auth/handoff/claim') asked++;
  });
  for (const time of [1, 2]) {
    await page.reload();
    check((await eventuallyVisible(form, 3_000)) && asked === time, `même en remettant l’ancien cookie, ouverture ${time}`);
  }

  // Serveur muet : on attend, sans promettre un compte à qui n'en a peut-être pas.
  await context.route('**/api/auth/handoff/claim', (route) => route.abort('connectionrefused'));
  await page.reload();
  check(await eventuallyVisible(page.getByText(/Gardez cette page ouverte/), 15_000), 'serveur muet : on le dit');
  check(!(await page.getByText(/Votre compte n’est pas perdu/).isVisible()), 'sans prétendre qu’il y a un compte');
  await checkNoHorizontalOverflow(page, 'Serveur muet, sans compte');
  await context.unroute('**/api/auth/handoff/claim');
  await page.getByRole('button', { name: 'Réessayer maintenant' }).click();
  check(await eventuallyVisible(form, 15_000), 'puis le formulaire vient');
  await closePlayer(player);
});

story('l’application installée reprend le compte de Safari', async () => {
  const player = await newPlayer('Pomme');
  const account = await idOf(player.page);
  check((await player.page.evaluate(() => document.cookie)) === '', 'la page de Safari ne voit aucun cookie');
  const [cookie, ...others] = await player.context.cookies();
  check(cookie?.httpOnly && others.length === 0, 'un seul est prêt, réservé au serveur');

  // La première réponse se perd : l'application redemande, sans rien proposer d'autre.
  const app = await installFrom(player);
  let claims = 0;
  await app.context.route('**/api/auth/handoff/claim', async (route) => {
    if (++claims > 1) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });
  await watchSignUp(app.page);
  await app.page.goto('/');
  check(await eventuallyVisible(app.page.getByRole('button', { name: /Jouer maintenant/ }), 15_000), 'l’accueil s’ouvre');
  check(!(await app.page.evaluate(() => window.askedForName)), 'sans avoir demandé de nom, même un instant');
  check((await idOf(app.page)) === account, 'sur le même compte');
  check(claims === 2, 'même si la première réponse s’est perdue');
  await app.page.reload();
  await app.page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  check((await idOf(app.page)) === account, 'il y est encore à l’ouverture suivante');

  // Chacun le sien : l'application change de compte, Safari garde l'ancien.
  const [hers] = await app.context.cookies();
  check(hers.value !== cookie.value, 'l’application tient son propre cookie');

  // Avant iOS 17.2, aucun cookie ne suit : le formulaire dit où est resté le compte.
  const bare = await installFrom(player, []);
  await bare.page.goto('/');
  check(
    await eventuallyVisible(bare.page.getByText(/Votre compte y est resté/), 15_000),
    'rien n’a suivi : on dit où est resté le compte avant d’en créer un autre',
  );
  await checkNoHorizontalOverflow(bare.page, 'Compte resté dans Safari');
  await capture(bare.page, 'compte-reste-dans-safari');

  // Suivre ce conseil marche : reposer l'icône depuis Safari.
  const retry = await installFrom(player);
  await retry.page.goto('/');
  check(await eventuallyVisible(retry.page.getByRole('button', { name: /Jouer maintenant/ }), 15_000), 'reposer l’icône depuis Safari ramène le compte');
  check((await idOf(retry.page)) === account, 'toujours le même');

  for (const one of [app, bare, retry, player]) await closePlayer(one);
});

/**
 * Un code affiché d'un côté, recopié de l'autre.
 *
 * Le propriétaire du compte doit voir que son code a servi ; et qui remplace le
 * sien doit savoir, avant, qu'il n'y reviendra pas.
 */
story('un code à recopier ouvre le compte ailleurs', async () => {
  const alice = await newPlayer('Alice');
  const account = await idOf(alice.page);
  const showButton = alice.page.getByRole('button', { name: 'Afficher un code' });
  const codeText = alice.page.getByText(/^[2-9A-Z]{4} [2-9A-Z]{4}$/);
  const showCode = async () => {
    await showButton.click();
    await codeText.waitFor({ timeout: SETUP_TIMEOUT });
    return codeText.innerText();
  };
  const notice = alice.page.getByRole('alert').filter({ hasText: 'Un code a servi' });

  await alice.page.goto('/profil');
  await showButton.waitFor({ timeout: SETUP_TIMEOUT });
  check((await codeText.count()) === 0, 'aucun code tant qu’on ne le demande pas');
  const first = await showCode();
  await checkNoHorizontalOverflow(alice.page, 'Code affiché');
  await checkTapTargets(alice.page, 'Code affiché');
  await capture(alice.page, 'code-affiche');

  // Un autre téléphone, sans compte.
  const other = await newContext();
  const page = await other.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: 'J’ai déjà un compte' }).click();
  const field = page.getByLabel('Code de l’autre appareil');
  check(await field.evaluate((node) => node === document.activeElement), 'le champ du code attend la saisie');
  await field.fill('AAAA AAAA');
  await page.getByRole('button', { name: 'Retrouver mon compte' }).click();
  check(await eventuallyVisible(page.getByText(/Ce code est faux ou périmé/)), 'un code faux se dit');
  await checkNoHorizontalOverflow(page, 'Saisie du code');
  await checkTapTargets(page, 'Saisie du code');
  await capture(page, 'code-saisie');
  await field.fill(first.toLowerCase());
  await field.press('Enter');
  check(await eventuallyVisible(page.getByRole('link', { name: /Mon profil — Alice/ }), 15_000), 'le bon, en minuscules, ouvre l’accueil');
  check((await idOf(page)) === account, 'sur le même compte');

  check(await eventuallyVisible(notice, 15_000), 'l’appareil d’origine voit que son code a servi');
  check((await codeText.count()) === 0, 'et le code n’est plus affiché');
  await alice.page.goto('/');
  check(await eventuallyVisible(notice), 'l’accueil le dit aussi, jusqu’à ce qu’on l’ait lu');
  await capture(alice.page, 'code-servi');
  await notice.locator('..').getByRole('button', { name: 'Fermer' }).click();
  await alice.page.reload();
  await alice.page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: SETUP_TIMEOUT });
  await alice.page.waitForTimeout(1_000);
  check((await notice.count()) === 0, 'puis plus jamais');
  check((await page.getByRole('alert').count()) === 0, 'l’autre appareil, lui, n’annonce rien');

  // Un troisième a déjà un compte, et une partie en cours.
  const zoe = await newPlayer('Zoé');
  const hers = await idOf(zoe.page);
  await zoe.page.getByRole('button', { name: /S’entraîner contre/ }).click();
  await zoe.page.waitForURL(/\/table\//, { timeout: SETUP_TIMEOUT });
  await alice.page.goto('/profil');
  const second = await showCode();
  const enter = async () => {
    await zoe.page.getByRole('button', { name: 'J’ai un code d’un autre appareil' }).click();
    await zoe.page.getByLabel('Code de l’autre appareil').fill(second);
    await zoe.page.getByRole('button', { name: 'Retrouver mon compte' }).click();
    await zoe.page.getByRole('button', { name: 'Garder Zoé' }).waitFor({ timeout: SETUP_TIMEOUT });
  };
  await zoe.page.goto('/profil');
  await enter();
  check(await zoe.page.getByText(/Une partie est en cours avec le compte de cet appareil/).isVisible(), 'avant de remplacer : la partie en cours');
  check(await zoe.page.getByText(/plus aucun moyen de le rouvrir/).isVisible(), 'et qu’on ne pourra pas y revenir');
  check(
    await zoe.page.getByRole('button', { name: 'Garder Zoé' }).evaluate((node) => node === document.activeElement),
    'le choix sans danger a le focus',
  );
  const eraseBox = zoe.page.getByLabel('Supprimer aussi le compte Zoé');
  check(!(await eraseBox.isChecked()), 'le supprimer aussi se propose, sans être choisi d’avance');
  await checkNoHorizontalOverflow(zoe.page, 'Remplacer un compte');
  await checkTapTargets(zoe.page, 'Remplacer un compte');
  await capture(zoe.page, 'code-remplacer');
  await zoe.page.getByRole('button', { name: 'Garder Zoé' }).click();
  check((await idOf(zoe.page)) === hers, 'garder ne change rien');
  await alice.page.waitForTimeout(6_000);
  check((await codeText.count()) === 1 && (await notice.count()) === 0, 'et n’a pas fait croire à Alice que son code avait servi');
  await enter();
  const herKey = await zoe.page.evaluate(() => localStorage.getItem('zapzap.token'));
  await eraseBox.check();
  await checkNoHorizontalOverflow(zoe.page, 'Remplacer et supprimer un compte');
  await checkTapTargets(zoe.page, 'Remplacer et supprimer un compte');
  await capture(zoe.page, 'code-remplacer-supprimer');
  await zoe.page.getByRole('button', { name: 'Supprimer Zoé et ouvrir Alice' }).click();
  check(await eventuallyVisible(zoe.page.getByRole('link', { name: /Mon profil — Alice/ }), 15_000), 'remplacer ouvre l’accueil de l’autre compte');
  const herAccount = await fetch(`${BASE_URL}/api/me`, { headers: { authorization: `Bearer ${herKey}` } });
  check(herAccount.status === 401, 'et celui qu’elle a choisi de supprimer n’existe plus');
  check((await idOf(zoe.page)) === account, 'c’est bien le sien');
  await zoe.page.reload();
  await zoe.page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: SETUP_TIMEOUT });
  check((await idOf(zoe.page)) === account, 'et il y reste');

  await other.close();
  for (const one of [alice, zoe]) await closePlayer(one);
});

/**
 * « Déconnecter les autres appareils », depuis l'avis « un code a servi ».
 *
 * L'autre est en pleine partie, sur un iPhone dont le cookie rend d'ordinaire le
 * compte : il doit le perdre aussitôt, ne pas le récupérer seul, et savoir pourquoi.
 */
story('déconnecter les autres appareils', async () => {
  const alice = await newPlayer('Alice');
  const account = await idOf(alice.page);
  const code = await openTable(alice.page);
  // Une fois sur trois, c'est à elle de donner : partie avant, personne n'aurait de cartes.
  await passDealing(alice.page);
  await alice.page.goto('/profil');
  const openElsewhere = async () => {
    await alice.page.getByRole('button', { name: 'Afficher un code' }).click();
    const key = await alice.page.getByText(/^[2-9A-Z]{4} [2-9A-Z]{4}$/).innerText({ timeout: SETUP_TIMEOUT });
    const context = await newContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    await page.getByRole('button', { name: 'J’ai déjà un compte' }).click();
    await page.getByLabel('Code de l’autre appareil').fill(key);
    await page.getByRole('button', { name: 'Retrouver mon compte' }).click();
    await page.getByRole('link', { name: /Mon profil — Alice/ }).waitFor({ timeout: 15_000 });
    return { context, page, errors, pseudo: 'L’autre appareil' };
  };
  const other = await openElsewhere();
  await other.page.goto(`/table/${code}`);
  await handCards(other.page).first().waitFor({ timeout: SETUP_TIMEOUT });
  check((await other.context.cookies()).length === 1, 'l’autre appareil a de quoi retrouver le compte seul');

  // Un second onglet d'Alice, à la table : le même appareil, il reste.
  const tab = await alice.context.newPage();
  await tab.goto('/');
  await tab.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: SETUP_TIMEOUT });

  await alice.page.goto('/');
  const notice = alice.page.getByRole('alert').filter({ hasText: 'Un code a servi' });
  check(await eventuallyVisible(notice, 15_000), 'l’avis est là');
  await checkNoHorizontalOverflow(alice.page, 'Avis avec son remède');
  await checkTapTargets(alice.page, 'Avis avec son remède');
  await capture(alice.page, 'appareils-avis');
  const away = other.page.getByText(/Votre compte a été déconnecté de cet appareil/);
  await alice.page.getByRole('button', { name: 'Déconnecter les autres appareils' }).click();
  check(await eventuallyVisible(away, 5_000), 'l’autre le perd en pleine partie, et l’écran dit pourquoi');
  check((await idOf(other.page).catch(() => null)) !== account, 'il n’a plus la clé');
  await checkNoHorizontalOverflow(other.page, 'Appareil déconnecté');
  await checkTapTargets(other.page, 'Appareil déconnecté');
  await capture(other.page, 'appareil-deconnecte');
  const done = alice.page.getByRole('alert').filter({ hasText: 'n’est plus ouvert qu’ici' });
  check(await eventuallyVisible(done), 'ici, on lit que c’est fait');
  check(await done.evaluate((node) => node === document.activeElement), 'et le focus y est');
  await capture(alice.page, 'appareils-fait');

  // Son cookie seul, stockage vidé : il ne rend rien, et l'explication demeure.
  await other.page.evaluate(() => localStorage.clear());
  await other.page.reload();
  check(await eventuallyVisible(away, 15_000), 'son cookie ne le ramène pas, et on le lui dit encore');

  // Ici, rien n'a bougé : ni cet onglet, ni l'autre, ni après un stockage vidé.
  check((await idOf(alice.page)) === account && (await idOf(tab)) === account, 'ici, le compte est resté, dans les deux onglets');
  await tab.waitForTimeout(2_000);
  await tab.getByRole('button', { name: /Créer une table/ }).click();
  check(await reaches(tab, /\/salon\//), 'l’autre onglet joue encore, sans recharger');
  await alice.page.evaluate(() => localStorage.clear());
  await alice.page.reload();
  await alice.page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  check((await idOf(alice.page)) === account, 'et son propre cookie le lui rend toujours');

  // Le chemin que l'écran indique marche, puis on referme depuis le profil.
  await alice.page.goto('/profil');
  const back = await openElsewhere();
  check((await idOf(back.page)) === account, 'un nouveau code rouvre le compte ailleurs');

  // Là-bas, trois jours durant, ni couper les autres ni supprimer le compte ; et l'écran dit pourquoi.
  const why = /ouvert ici avec un code.*possibles ici qu’à partir du \d+ \S+ .*\d/;
  const wait = /^Possible ici à partir du \d+ \S+ .*\d/;
  const held = async (what) => {
    const shut = back.page.getByRole('button', { name: 'Déconnecter les autres appareils' });
    await shut.waitFor({ timeout: SETUP_TIMEOUT });
    check(await shut.isDisabled(), `${what} : « Déconnecter les autres » est éteint`);
    check(await back.page.getByRole('button', { name: 'Supprimer mon compte' }).isDisabled(), `${what} : supprimer aussi`);
    check(await back.page.getByRole('button', { name: 'Télécharger mes données' }).isDisabled(), `${what} : emporter ses données aussi`);
    check((await back.page.getByText(why).count()) === 1, `${what} : l’écran dit pourquoi, une seule fois`);
    check((await back.page.getByText(wait).count()) >= 3, `${what} : et jusqu’à quand, sous chaque bouton`);
  };
  await back.page.goto('/profil');
  await held('Entré par un code');
  await checkNoHorizontalOverflow(back.page, 'Profil d’un appareil qui attend');
  await checkTapTargets(back.page, 'Profil d’un appareil qui attend');
  await capture(back.page, 'appareils-attente');
  await back.page.evaluate(() => localStorage.clear());
  await back.page.goto('/');
  await back.page.getByRole('button', { name: /Jouer maintenant/ }).waitFor({ timeout: 15_000 });
  await back.page.goto('/profil');
  await held('Rendu par son cookie');
  await alice.page.reload();
  await alice.page.getByRole('button', { name: 'Fermer', exact: true }).click({ timeout: SETUP_TIMEOUT });
  const button = alice.page.getByRole('button', { name: 'Déconnecter les autres appareils' });
  await button.scrollIntoViewIfNeeded();
  await checkNoHorizontalOverflow(alice.page, 'Profil, autres appareils');
  await capture(alice.page, 'appareils-profil');
  await button.click();
  check(await eventuallyVisible(back.page.getByText(/déconnecté de cet appareil/), 5_000), 'le bouton du profil le referme');
  await alice.page.reload();
  check((await idOf(alice.page)) === account, 'et Alice joue toujours');
  for (const one of [other, back, alice]) await closePlayer(one);
});

/* -- La fin de partie, sur un serveur pressé --------------------------- */

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Un serveur à soi, aux robots pressés, sur les fichiers de ce dépôt.
 *
 * Une partie entière dure des minutes à la vitesse des joueurs, et ses derniers
 * écrans n'étaient donc jamais vus par la suite normale. Rien ne change ici que
 * le rythme : les règles sont celles de la production.
 */
async function startFastServer() {
  if (!existsSync(`${ROOT}client/dist/index.html`)) {
    throw new Error('le client n’est pas construit : npm run build -w client');
  }
  const port = Number(process.env.FAST_PORT) || (await freePort());
  const server = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DB_PATH: ':memory:',
      JWT_SECRET: 'e2e',
      BOT_DELAY_MS: '20',
      // Le décompte attend qu'on tourne la page : il doit pouvoir être lu.
      SCORING_AUTO_ADVANCE_MS: '60000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stop = () => server.kill();
  process.once('exit', stop);

  let output = '';
  await new Promise((resolve, reject) => {
    const listen = (chunk) => {
      output += chunk;
      if (output.includes('"server.started"')) resolve();
    };
    const fail = (why) => reject(new Error(`${why} : ${output.slice(-600)}`));
    server.stdout.on('data', listen);
    server.stderr.on('data', listen);
    server.once('exit', (code) => fail(`le serveur de test s’est arrêté (${code})`));
    setTimeout(() => fail('le serveur de test ne démarre pas'), SETUP_TIMEOUT).unref();
  });
  return { url: `http://localhost:${port}`, stop };
}

/**
 * La seule histoire qui traverse le décompte, la fin de partie et la revanche :
 * les écrans qu'on ne voit qu'après vingt minutes de jeu réel, et qui cassent
 * donc sans qu'on le sache.
 *
 * Alice joue un tour à la main, puis les deux humains se mettent en pause : des
 * robots amènent la partie à son terme, et Alice tourne les pages du décompte.
 */
story('fin de partie et revanche', async () => {
  const server = await startFastServer();
  try {
    const host = await newPlayer('Alice', { baseURL: server.url });
    const code = await createTable(host.page);
    await addBots(host.page, 2);
    const guest = await newPlayer('Bruno', { baseURL: server.url });
    await guest.page.goto(`/j/${code}`);
    await host.page.getByText('Bruno', { exact: true }).waitFor({ timeout: SETUP_TIMEOUT });
    await host.page.getByRole('button', { name: 'Commencer' }).click();
    for (const { page } of [host, guest]) {
      await page.waitForURL(/\/table\//, { timeout: SETUP_TIMEOUT });
      await dismissTutorial(page);
    }
    await pause(guest.page);
    await playOneTurn(host.page);
    await pause(host.page);

    const next = host.page.getByRole('button', { name: /^(Manche suivante|Voir le résultat de la partie)$/ });
    const isOver = () => host.page.url().includes('/fin/');
    let lastRecap = null;
    const deadline = Date.now() + 120_000;
    while (!isOver() && Date.now() < deadline) {
      if (!(await next.isVisible())) {
        await host.page.waitForTimeout(50);
        continue;
      }
      const rows = host.page.getByRole('row');
      // Une main abattue, ce sont ses cartes, ou l'aveu qu'elle n'en a plus.
      const hands =
        (await rows.filter({ has: host.page.locator('[data-card]') }).count()) +
        (await rows.filter({ hasText: 'Main vide' }).count());
      // Une fois suffit : les décomptes se ressemblent, et la partie en compte dix.
      if (lastRecap === null) await checkAccessible(host.page, 'le décompte');
      lastRecap = { hands, button: await next.innerText() };
      await capture(host.page, 'decompte');
      await next.click();
      // Seule l'hôte tourne la page : elle a tourné quand le bouton s'en va, ou
      // quand la manche suivante — vingt millisecondes par coup — a déjà fini.
      await next.waitFor({ state: 'hidden', timeout: 2_000 }).catch(() => {});
    }

    check(lastRecap?.hands === 4, `le décompte abat les quatre mains (${lastRecap?.hands ?? 'jamais vu'})`);
    check(
      lastRecap?.button === 'Voir le résultat de la partie',
      `la dernière manche mène au résultat, pas à une suivante (« ${lastRecap?.button} »)`,
    );
    check(isOver(), 'la partie va jusqu’à son terme');
    check(await reaches(guest.page, /\/fin\//), 'et s’arrête pour tout le monde en même temps');

    const rows = host.page.locator('ol > li');
    await rows.first().waitFor({ timeout: 10_000 });
    const scores = (await rows.allInnerTexts()).map((row) => Number(/(\d+) pt/.exec(row)?.[1]));
    check(
      scores.length === 4 && scores.every(Number.isFinite),
      `le classement compte les quatre joueurs (${scores.join(', ')})`,
    );
    check(Math.max(...scores) >= 100, 'un joueur a bien atteint la limite');
    check(
      scores.every((score, i) => i === 0 || score >= scores[i - 1]),
      'le plus bas score l’emporte, et les autres suivent dans l’ordre',
    );
    await checkNoHorizontalOverflow(host.page, 'Fin de partie');
    await checkTapTargets(host.page, 'Fin de partie');
    await checkAccessible(host.page, 'la fin de partie');
    await capture(host.page, 'fin-de-partie');
    await host.page.getByRole('button', { name: 'Un problème avec un joueur ?' }).click();
    await host.page.getByRole('dialog', { name: 'Bruno' }).getByRole('button', { name: 'Comportement gênant' }).click();
    check(
      await eventuallyVisible(host.page.getByText('C’est signalé, merci.')),
      'on peut encore signaler quelqu’un, une fois la partie finie',
    );
    await host.page.keyboard.press('Escape');

    await host.page.getByRole('button', { name: /Revanche/ }).click();
    check(await reaches(host.page, /\/salon\//), 'la revanche ouvre un salon');
    const rematch = codeOf(host.page);
    check(rematch !== code, `c’est une table neuve (${code} puis ${rematch})`);
    check(
      await reaches(guest.page, new RegExp(`/salon/${rematch}`)),
      'l’autre joueur y est emmené sans rien toucher',
    );
    check(await eventuallyVisible(host.page.getByText('Bruno', { exact: true })), 'et l’hôte l’y retrouve');
    await host.page.getByRole('button', { name: 'Commencer' }).click();
    for (const { page, pseudo } of [host, guest]) {
      check(await reaches(page, new RegExp(`/table/${rematch}`)), `la revanche se joue vraiment (${pseudo})`);
    }

    await guest.page.goto('/historique');
    check(
      await eventuallyVisible(guest.page.getByText(/^(Victoire|\dᵉ sur 4)$/)),
      'la partie finie entre dans l’historique, avec le rang',
    );
    check(
      await eventuallyVisible(guest.page.getByText('Classement entre vous')),
      'le classement apparaît dès qu’on a fini une partie ensemble',
    );
    await closePlayer(guest);
    await closePlayer(host);
  } finally {
    server.stop();
  }
});

/**
 * La même, jouée entièrement à la main et à la vitesse de `BASE_URL`.
 *
 * Plusieurs minutes, donc optionnelle : l'histoire précédente couvre les mêmes
 * écrans. Celle-ci ajoute la durée, et l'annonce faite par un joueur.
 */
story('partie complète jusqu’à la revanche', async () => {
  if (!process.env.FULL_GAME) {
    console.log('  … ignorée (FULL_GAME=1 pour la jouer)');
    return;
  }
  const { player } = await tableWithBots('Marathon', 3);
  const { page } = player;
  // La durée d'une partie dépend des cartes : quatre minutes en général à 800 ms
  // par coup, mais dix pour une sur mille.
  const deadline = Date.now() + 12 * 60_000;
  let zaps = 0;
  let zapsShown = 0;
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
      await tap(page.getByRole('button', { name: /Confirmer/ }));
      zaps++;
      // La nôtre, et pas celle d'un robot : il y en a presque toujours une dans
      // une partie, et elle répondait à notre place.
      if (await eventuallyVisible(page.getByText(/^Annonce (réussie|ratée)/))) zapsShown++;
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

  // L'annonce dépend des cartes reçues : trois parties sur quatre s'en passent.
  // Mais **si** elle a eu lieu, le décompte a dû la raconter.
  if (zaps > 0) check(zapsShown === zaps, `le décompte raconte chaque annonce du joueur (${zapsShown} sur ${zaps})`);
  else log('aucune annonce du joueur dans cette partie — son décompte n’est pas évalué');
  check(recapSeen, 'l’écran de décompte de manche a été atteint');
  const over = page.url().includes('/fin/');
  check(over, 'la partie va jusqu’à son terme');
  if (over) {
    await capture(page, 'fin-de-partie');
    await page.getByRole('button', { name: /Revanche/ }).click();
    check(await reaches(page, /\/salon\//), 'la revanche ouvre une nouvelle table');
  }
  await closePlayer(player);
});

/* ------------------------------------------------------------------ */
/* Exécution                                                           */
/* ------------------------------------------------------------------ */

const chosen = stories.filter(({ name }) => !ONLY || name.includes(ONLY)).filter((_, i) => i % PARTS === PART);
// Zéro histoire jouée n'est pas une réussite : c'est une faute de frappe.
if (chosen.length === 0) throw new Error(`Aucune histoire à jouer (ONLY="${ONLY}", PART=${PART}, PARTS=${PARTS}).`);

for (const { name, fn } of chosen) {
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
    // Une histoire interrompue n'a pas fermé ses pages : ce n'est pas aux
    // suivantes de jouer à côté.
    for (const context of [...openContexts]) await context.close().catch(() => {});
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
