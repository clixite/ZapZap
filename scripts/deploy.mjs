/**
 * Pousser la dernière version en production.
 *
 * Le VPS n'est pas joignable en SSH depuis partout, mais l'API Hostinger pilote
 * son gestionnaire Docker. Un projet compose à usage unique — « zapzap-deployer »
 * — y est installé : relancé, il tire la branche, reconstruit l'image, relance
 * le service, puis s'éteint. Ce script presse ce bouton et attend le résultat.
 *
 * Le déploiement prend l'état de la branche **telle qu'elle est sur GitHub** :
 * pousser d'abord, déployer ensuite. Et seulement si les contrôles GitHub de ce
 * commit sont tous verts : la production a déjà été construite pendant que sa
 * campagne de tests tournait encore, et cette campagne a fini rouge.
 *
 * Usage :
 *   HOSTINGER_API_TOKEN=… node scripts/deploy.mjs
 *   HOSTINGER_API_TOKEN=… node scripts/deploy.mjs --no-wait
 *   HOSTINGER_API_TOKEN=… node scripts/deploy.mjs --ignore-ci   (réparer dans l'urgence)
 *   node scripts/deploy.mjs --check                             (dit si on pourrait déployer)
 *
 * Sans autre précision, la cible est la production. Avec une préproduction
 * (deploy/DEPLOY.md), on essaie d'abord, puis on met en ligne la même image :
 *   HOSTINGER_API_TOKEN=… node scripts/deploy.mjs --preprod     (construit et sert en préproduction)
 *   HOSTINGER_API_TOKEN=… node scripts/deploy.mjs --promote     (la passe en production, sans reconstruire)
 *
 * Derrière un proxy, ajouter NODE_USE_ENV_PROXY=1 : sans lui, Node ignore
 * HTTPS_PROXY. Le jeton est transmis tel quel, sans être examiné : une valeur
 * que le proxy remplace convient.
 */

const TOKEN = process.env.HOSTINGER_API_TOKEN;
const VPS_ID = process.env.HOSTINGER_VPS_ID ?? '1352234';

const FLAGS = ['--no-wait', '--ignore-ci', '--check', '--preprod', '--promote'];
const unknown = process.argv.slice(2).filter((arg) => !FLAGS.includes(arg));
const PREPROD = process.argv.includes('--preprod');
const PROMOTE = process.argv.includes('--promote');
// Une faute de frappe dans « --preprod » déploierait chez les joueurs.
if (unknown.length > 0 || (PREPROD && PROMOTE)) {
  console.error(`✗ ${unknown.length > 0 ? `Option inconnue : ${unknown.join(' ')}` : '--preprod ou --promote, pas les deux'}. Rien n’a été fait.`);
  console.error(`  Options : ${FLAGS.join(' ')}`);
  process.exit(1);
}

const PREPROD_SITE = process.env.PREPROD_URL ?? 'https://zapzap-preprod.clixite-prod.cloud';
const PRODUCTION_SITE = process.env.PUBLIC_URL ?? 'https://zapzap.clixite-prod.cloud';
const SITE = PREPROD ? PREPROD_SITE : PRODUCTION_SITE;
/** Un projet du VPS par action : l'API sait relancer un projet, pas lui passer un réglage. */
const PROJECT = PREPROD
  ? 'zapzap-preprod-deployer'
  : PROMOTE
    ? 'zapzap-promotion'
    : (process.env.DEPLOYER_PROJECT ?? 'zapzap-deployer');
const HOSTINGER = process.env.HOSTINGER_API ?? 'https://developers.hostinger.com';
const API = `${HOSTINGER}/api/vps/v1/virtual-machines/${VPS_ID}`;
const GITHUB = process.env.GITHUB_API ?? 'https://api.github.com';
const REPO = process.env.DEPLOY_REPO ?? 'clixite/ZapZap';
/** Doit être la branche que tire le déployeur du VPS : c'est elle qu'on contrôle. */
const BRANCH = process.env.DEPLOY_BRANCH ?? 'claude/zapzap-card-game-rikiki-qs9gn5';
const WAIT = !process.argv.includes('--no-wait');
const IGNORE_CI = process.argv.includes('--ignore-ci');
const CHECK_ONLY = process.argv.includes('--check');
/** Construction complète depuis un cache froid : compter large. */
const TIMEOUT_MS = 12 * 60_000;
const POLL_MS = Number(process.env.DEPLOY_POLL_MS ?? 15_000);

async function github(path) {
  const token = process.env.GITHUB_TOKEN;
  const res = await fetch(`${GITHUB}/repos/${REPO}${path}`, {
    headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) {
    const hint = [401, 403, 429].includes(res.status) ? ' (jeton refusé, ou limite des appels anonymes : voir GITHUB_TOKEN)' : '';
    throw new Error(`GitHub répond ${res.status}${hint}`);
  }
  return res.json();
}

const isRed = ({ conclusion }) => !['success', 'neutral', 'skipped'].includes(conclusion);
const describe = ({ name, status, conclusion }) => `${name} : ${status === 'completed' ? conclusion : 'en cours'}`;

/**
 * Ce qui empêche de déployer ce commit ; vide si tous ses contrôles sont verts.
 *
 * Seuls comptent ceux que sa publication a lancés. GitHub accroche au même commit
 * les passages de la surveillance (.github/workflows/surveillance.yml) : une panne
 * en production interdirait de déployer son correctif, et leur nombre finirait par
 * pousser les vrais tests hors de la page lue.
 */
async function ciProblems(sha) {
  const { workflow_runs: runs } = await github(`/actions/runs?head_sha=${sha}&event=push&per_page=100`);
  // Aucun contrôle n'est pas « rien à signaler » : c'est un commit que personne n'a vérifié.
  if (runs.length === 0) return ['aucun contrôle n’a encore démarré'];
  const problems = [];
  for (const run of runs.filter(isRed)) {
    const { jobs } = await github(`/actions/runs/${run.id}/jobs?per_page=100`);
    const red = jobs.filter(isRed);
    problems.push(...(red.length > 0 ? red : [run]).map(describe));
  }
  return problems;
}

async function readHealth(site = SITE) {
  return fetch(`${site}/api/health`, { cache: 'no-store' })
    .then((r) => r.json())
    .catch(() => null);
}

/** Ce qui tourne en préproduction, et sera promu tel quel : la branche a pu avancer depuis. */
const tried = PROMOTE ? await readHealth(PREPROD_SITE) : null;
if (PROMOTE && !tried?.ok) {
  console.error(`✗ Promotion refusée : la préproduction ne répond pas (${PREPROD_SITE}).`);
  process.exit(1);
}

let target = null;
try {
  if (PROMOTE && !tried.commit) throw new Error('l’image de préproduction ne connaît pas son commit');
  const wanted = PROMOTE ? tried.commit : BRANCH;
  target = (await github(`/commits/${encodeURIComponent(wanted)}`)).sha;
  console.log(`▸ Commit à ${PROMOTE ? 'promouvoir' : 'déployer'} : ${target.slice(0, 7)} (${PROMOTE ? tried.version : BRANCH})`);
  const problems = await ciProblems(target);
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  if (problems.length > 0) throw new Error('les contrôles GitHub de ce commit ne sont pas verts');
  console.log('  Contrôles GitHub : tous verts.');
} catch (error) {
  if (!IGNORE_CI) {
    console.error(`✗ Déploiement refusé : ${error.message}.`);
    console.error('  Pour passer outre en connaissance de cause : --ignore-ci');
    process.exit(1);
  }
  console.error(`  ! ${error.message} — on continue quand même (--ignore-ci).`);
}
if (CHECK_ONLY) process.exit(0);

if (!TOKEN) {
  console.error('HOSTINGER_API_TOKEN manquant.\n  HOSTINGER_API_TOKEN=… node scripts/deploy.mjs');
  process.exit(1);
}

const headers = { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/*
 * Une seule requête à la fois, toujours : quand deux se croisent, l'API de
 * l'hébergeur les fait attendre puis répond 500. Un autre outil peut l'interroger
 * au même moment ; un 500 ne dit donc rien du déploiement.
 */
async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { ...headers, ...init.headers } });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    throw Object.assign(new Error(`HTTP ${res.status} sur ${path} — ${detail}`), { status: res.status });
  }
  return res.json();
}

async function deployerLog() {
  const services = await api(`/docker/${PROJECT}/logs`);
  return services.flatMap((s) => (s.entries ?? []).map((e) => e.line));
}

/**
 * Le verdict que le déployeur vient d'écrire, ou `undefined`.
 *
 * Daté, il ne se confond pas avec celui du passage précédent, qui traîne encore
 * au journal. Un déployeur antérieur à deploy/deployer.yml ne date rien : on s'en
 * remet alors à la version servie. De même si le journal n'a pas pu être lu
 * avant : on ne saurait pas ce qui est nouveau.
 */
function verdict(lines, before) {
  if (!before) return undefined;
  return lines.findLast((line) => /ZAPZAP_DEPLOY_(OK|ECHEC) \d/.test(line) && !before.includes(line));
}

/**
 * La version réellement servie.
 *
 * C'est le seul repère fiable de fin de déploiement. Le journal du déployeur ne
 * convient pas : l'API n'en renvoie qu'une fenêtre, si bien que le marqueur de
 * fin du déploiement précédent y traîne au départ puis en sort — impossible d'y
 * distinguer « fini » de « pas encore commencé ». L'estampille, elle, est
 * calculée à la compilation du client : elle ne change que si une nouvelle
 * image est construite ET servie.
 */
async function servedVersion() {
  // La page de la préproduction demande un mot de passe, sa sonde non.
  if (PREPROD) return (await readHealth())?.version ?? null;
  try {
    const html = await fetch(SITE, { cache: 'no-store' }).then((r) => r.text());
    const asset = html.match(/assets\/index-[A-Za-z0-9_-]+\.js/)?.[0];
    if (!asset) return null;
    const js = await fetch(`${SITE}/${asset}`).then((r) => r.text());
    return js.match(/\d+\.\d+\.\d+ · \d{2}\/\d{2} \d{2}:\d{2}(?: · [0-9a-f]{7})?/)?.[0] ?? asset;
  } catch {
    return null; // conteneur en cours de remplacement
  }
}

const before = await servedVersion();
// Le point de comparaison des verdicts : il vaut quelques essais.
let logBefore = null;
for (let i = 0; i < 4 && !logBefore; i++) {
  if (i > 0) await sleep(POLL_MS / 3);
  logBefore = await deployerLog().catch(() => null);
}
console.log(`▸ Déploiement sur ${SITE}`);
console.log(`  Version en place : ${before ?? 'inconnue'}`);

await api(`/docker/${PROJECT}/restart`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: '{}',
}).then(
  () => console.log('  Déployeur relancé.'),
  (error) => {
    if (error.status < 500) throw error;
    // Peut-être parti quand même. Le relancer l'interromprait en plein travail.
    console.log(`  ! Relance sans réponse claire (${error.message}). On regarde, sans insister.`);
  },
);

if (!WAIT) {
  console.log('  (--no-wait : on ne suit pas la suite.)');
  process.exit(0);
}

console.log(PROMOTE ? '▸ Bascule du conteneur, sans reconstruire…' : '▸ Construction, puis bascule du conteneur…');
const started = Date.now();
let now = before;
let replaced = false;

for (let tour = 1; Date.now() - started < TIMEOUT_MS; tour++) {
  await sleep(POLL_MS);
  now = await servedVersion();
  const elapsed = Math.round((Date.now() - started) / 1000);
  // Même commit, autre réglage : l'image ne change pas, l'estampille non plus,
  // mais le serveur est plus jeune que notre demande.
  const uptime = (await readHealth())?.uptimeS;
  const log = await deployerLog().catch(() => null);
  const said = log && verdict(log, logBefore);
  // Le déployeur dit lui-même qu'il a renoncé, et dans quel état il a laissé le
  // service. Avant de conclure sur la version servie : après un retour
  // automatique, c'est l'ancienne, avec l'air d'avoir redémarré.
  if (said?.includes('ECHEC')) {
    console.error('✗ Le déployeur a échoué. Son journal :');
    for (const line of log.slice(-25)) console.error(`    ${line}`);
    process.exit(1);
  }
  // Sauf si le journal manque : ce peut être l'ancienne, qu'on vient de remettre.
  const restarted = log !== null && uptime !== undefined && uptime < elapsed;
  // Et si rien n'avait changé du tout, seul le déployeur peut dire qu'il a fini.
  replaced = Boolean(now) && (now !== before || Boolean(said) || restarted);
  if (replaced) break;
  process.stdout.write(`  ${elapsed}s — ${now === null ? 'bascule en cours' : 'toujours l’ancienne version'}\n`);
  // Un déployeur ancien ne dit pas qu'il échoue : sa dernière ligne le montre.
  if (tour % 4 === 0) {
    const last = log?.at(-1);
    if (last) process.stdout.write(`      déployeur : ${last}\n`);
  }
}

if (!replaced) {
  console.error(`✗ La version servie n’a pas changé après ${Math.round(TIMEOUT_MS / 60_000)} min. Journal :`);
  for (const line of (await deployerLog().catch(() => [])).slice(-12)) console.error(`    ${line}`);
  process.exit(1);
}

/*
 * La sonde de santé, avec le droit de se faire attendre.
 *
 * Elle était interrogée une fois, à la seconde même où l'estampille de version
 * changeait — et ces deux choses ne basculent pas ensemble. Les fichiers du
 * client sont servis dès que le conteneur monte ; le serveur Node, lui, ouvre
 * son port un instant plus tard, le temps d'ouvrir la base et de restaurer les
 * tables. Entre les deux, la sonde ne répond pas encore.
 *
 * Le script déclarait donc l'échec d'un déploiement parfaitement réussi. Une
 * fausse alerte au déploiement coûte plus cher qu'un contrôle un peu lent :
 * elle envoie chercher une panne qui n'existe pas, et surtout elle apprend à
 * ne plus croire l'alerte suivante. On réessaie une trentaine de secondes ;
 * au-delà, c'est un vrai problème.
 */
const HEALTH_TRIES = 15;
let health = null;
for (let i = 0; i < HEALTH_TRIES; i++) {
  health = await readHealth();
  if (health?.ok) break;
  if (i === 0) process.stdout.write('  la sonde de santé ne répond pas encore, on patiente…\n');
  await sleep(2_000);
}
if (!health?.ok) {
  console.error(`✗ La nouvelle version est servie mais /api/health ne répond toujours pas après ${HEALTH_TRIES * 2}s.`);
  console.error('  Journal du déployeur :');
  for (const line of (await deployerLog().catch(() => [])).slice(-12)) console.error(`    ${line}`);
  console.error('  Revenir en arrière : deploy/INCIDENT.md');
  process.exit(1);
}

/*
 * Répondre « ok » ne suffit pas : encore faut-il que ce soit le bon code, sur la
 * bonne base. Une base neuve à l'issue d'une mise à jour veut dire que le volume
 * des joueurs n'est pas celui qui a été monté.
 */
const alarms = {
  'new-database': 'le serveur a démarré sur une base VIDE. Arrêtez-le : chaque joueur qui se connecte oublie son compte',
  'secret-changed': 'le JWT_SECRET a changé : aucun joueur ne retrouve son compte',
};
const raised = (health.concerns ?? []).filter((name) => alarms[name]);
for (const name of raised) console.error(`✗ ${alarms[name]}.`);
if (raised.length > 0) {
  console.error('  Marche à suivre : deploy/INCIDENT.md');
  process.exit(1);
}
if (target && health.commit && !target.startsWith(health.commit)) {
  console.error(`✗ La version servie vient de ${health.commit}, pas de ${target.slice(0, 7)} : la branche a bougé, ou le déployeur en tire une autre.`);
  process.exit(1);
}
if (PROMOTE && health.version !== tried.version) {
  console.error(`✗ La production sert « ${health.version} », pas l’image essayée en préproduction, « ${tried.version} ».`);
  process.exit(1);
}
if (!health.commit) console.log('  ! L’image ne connaît pas son commit : impossible de confirmer que c’est le bon.');

const mail = await fetch(`${SITE}/api/auth/mail-status`)
  .then((r) => r.json())
  .catch(() => null);
if (mail) console.log(`  E-mails : ${mail.enabled ? `actifs (${mail.provider})` : 'désactivés — aucun compte ne peut être récupéré'}`);

console.log(`✓ En ligne — ${SITE} (${now})`);
