/**
 * Banc de charge.
 *
 * Lance un serveur local sur une base neuve, y assoit de vraies tables de joueurs
 * par le protocole public, les fait jouer au rythme d'humains, et mesure ce que
 * le serveur dépense. Deux scénarios :
 *
 *  - `jeu` : le régime de croisière. Le chiffre qui compte est
 *    `serveur.fil_principal_pct`, tiré du temps processeur réellement consommé par
 *    le fil JavaScript : il reste juste même si la machine est partagée, ce qui
 *    n'est pas le cas des latences.
 *  - `redemarrage` : la ruée. Les tables jouent, le serveur s'arrête, repart sur
 *    la même base, et tout le monde revient avec la bibliothèque et les délais du
 *    vrai client. On mesure en combien de temps chacun retrouve sa table, et si
 *    quelqu'un y a perdu un coup, un tour ou sa partie.
 *
 * `generateur.retard_p99_ms` élevé : c'est le banc qui sature, pas le serveur. Les
 * latences ne valent alors rien. Linux seulement (/proc). Ne vise que cette
 * machine, volontairement : jamais la production.
 *
 * Usage :
 *   npm run build -w server
 *   npm run bench:charge                              la cible, 1 250 tables de 4
 *   SCENARIO=redemarrage npm run bench:charge
 *   TABLES=250 DUREE_S=10 npm run bench:charge        un essai rapide
 *
 * Réglages communs (variables d'environnement, valeur par défaut entre parenthèses) :
 *   SERVEUR       script à mesurer (server/dist/index.js)
 *   PORT          port local (3202)
 *   TABLES        tables en direct (1250)
 *   PAR_TABLE     joueurs humains par table, 2 à 6 (4)
 *   ACCUEIL       joueurs de plus, à l'accueil, qui relisent les tables ouvertes (0)
 *   PENSEE_MS     temps moyen avant chaque action, à 50 % près (3000)
 *   PHOTO_OCTETS  taille de la photo de chaque joueur, une vraie en fait 4300 (0)
 *   DEFLATE       le client propose la compression, comme un navigateur (1)
 *   RAMPE         connexions ouvertes par seconde (500)
 *   ECHAUFFE_S    jeu avant la mesure (8)
 *   PROCESSUS     processus générateurs (3)
 *   SORTIE        fichier où écrire aussi le résultat
 *   PROFIL        dossier où déposer un profil processeur du serveur
 *
 * Scénario `jeu` :
 *   DORMANTS      parties « chacun son heure » en mémoire, sans personne (0)
 *   DUREE_S       fenêtre mesurée (20)
 *   CIBLE_P95_MS  accusé d'un coup au 95e centile (100)
 *
 * Scénario `redemarrage` :
 *   SIGNAL        SIGTERM, ou SIGKILL pour une panne (SIGTERM)
 *   COUPURE_S     temps entre l'arrêt et la relance (0)
 *   ATTENTE_S     patience avant de compter les absents (40)
 *   REPRISE_S     jeu observé une fois tout le monde revenu (5)
 *   TOUR_S        temps laissé à un joueur pour son tour (45)
 */
import { fork, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const nombre = (nom, defaut) => (process.env[nom] ? Number(process.env[nom]) : defaut);
const P = {
  scenario: process.env.SCENARIO ?? 'jeu',
  port: nombre('PORT', 3202),
  tables: nombre('TABLES', 1250),
  parTable: nombre('PAR_TABLE', 4),
  accueil: nombre('ACCUEIL', 0),
  dormants: nombre('DORMANTS', 0),
  penseeMs: nombre('PENSEE_MS', 3000),
  photoOctets: nombre('PHOTO_OCTETS', 0),
  deflate: nombre('DEFLATE', 1) === 1,
  rampe: nombre('RAMPE', 500),
  echauffeS: nombre('ECHAUFFE_S', 8),
  dureeS: nombre('DUREE_S', 20),
  processus: nombre('PROCESSUS', 3),
  cibleP95: nombre('CIBLE_P95_MS', 100),
  signal: process.env.SIGNAL ?? 'SIGTERM',
  coupureS: nombre('COUPURE_S', 0),
  attenteS: nombre('ATTENTE_S', 40),
  repriseS: nombre('REPRISE_S', 5),
  tourS: nombre('TOUR_S', 45),
};
const RACINE = fileURLToPath(new URL('..', import.meta.url));
const SONDE = new URL('charge/sonde.mjs', import.meta.url).href;
const JOUEURS = fileURLToPath(new URL('charge/joueurs.mjs', import.meta.url));
const SERVEUR = resolve(RACINE, process.env.SERVEUR ?? 'server/dist/index.js');
const PROFIL = process.env.PROFIL ? resolve(process.env.PROFIL) : null;
const HTTP = `http://127.0.0.1:${P.port}`;
/** Le temps de monter 5 000 joueurs sur une machine occupée. Au-delà, c'est un échec à dire. */
const MONTEE_MAX_MS = 150_000;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const rond = (x, n = 1) => (Number.isFinite(x) ? Number(x.toFixed(n)) : null);
const trier = (valeurs) => valeurs.sort((a, b) => a - b);
const centile = (tri, q) => tri[Math.min(tri.length - 1, Math.max(0, Math.ceil(q * tri.length) - 1))];
const debutDuBanc = Date.now();
const dire = (texte) => process.stderr.write(`  ${((Date.now() - debutDuBanc) / 1000).toFixed(1)} s · ${texte}\n`);

/* ------------------------------------------------------------------ */
/* Les processus                                                       */
/* ------------------------------------------------------------------ */

const dossier = mkdtempSync(join(tmpdir(), 'zapzap-charge-'));
const enfants = new Set();

/** Arrête tout et attend que ce soit fait : un serveur tué avec 5 000 connexions tient encore son port un moment. */
async function nettoyer() {
  for (const enfant of enfants) enfant.kill('SIGKILL');
  for (let i = 0; i < 100 && enfants.size > 0; i++) await pause(50);
  rmSync(dossier, { recursive: true, force: true });
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, () => void nettoyer().then(() => process.exit(code)));
}

function suivre(enfant) {
  enfants.add(enfant);
  enfant.on('exit', () => enfants.delete(enfant));
  return enfant;
}

/** Envoie une demande à un processus et attend le message qui porte cette clé. */
function demander(enfant, message, cle, ms = 20_000) {
  return new Promise((ok, ko) => {
    const garde = setTimeout(() => ko(new Error(`pas de « ${cle} » en ${ms} ms`)), ms);
    const ecouter = (recu) => {
      if (recu.echec) ko(new Error(recu.echec));
      if (recu[cle] === undefined) return;
      clearTimeout(garde);
      enfant.off('message', ecouter);
      ok(recu[cle]);
    };
    enfant.on('message', ecouter);
    enfant.send(message);
  });
}

/** Le port accepte-t-il une connexion ? Sans passer par HTTP : la réponse attendrait son tour dans la ruée. */
function ecoute() {
  return new Promise((ok) => {
    const prise = connect(P.port, '127.0.0.1');
    prise.on('connect', () => ok(true)).on('error', () => ok(false));
    prise.on('connect', () => prise.destroy());
  });
}

/** Démarre le serveur mesuré, et attend qu'il écoute. Toujours la même base : la deuxième fois, il la relit. */
async function demarrerServeur() {
  const debut = performance.now();
  const options = ['--expose-gc', ...(PROFIL ? ['--cpu-prof', `--cpu-prof-dir=${PROFIL}`] : []), '--import', SONDE];
  const processus = suivre(
    spawn(process.execPath, [...options, SERVEUR], {
      cwd: RACINE,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: {
        ...process.env,
        PORT: String(P.port),
        DB_PATH: join(dossier, 'charge.db'),
        JWT_SECRET: 'banc-de-charge',
        NODE_ENV: 'development',
        // Une milliseconde de plus : Socket.IO a aussi un minuteur de 45 s, la sonde doit les distinguer.
        TURN_TIMEOUT_MS: String(P.tourS * 1000 + 1),
      },
    }),
  );
  const serveur = { processus, journal: '' };
  processus.stderr.on('data', (texte) => (serveur.journal = (serveur.journal + texte).slice(-4000)));
  while (!(await ecoute())) {
    if (processus.exitCode !== null) throw new Error(`le serveur s'est arrêté : ${serveur.journal}`);
    await pause(10);
  }
  serveur.demarrageMs = performance.now() - debut;
  return serveur;
}

/** Temps processeur (s) du fil JavaScript et du processus entier, mémoire résidente (Mo). */
function consommation({ processus: { pid } }) {
  const secondes = (fichier) => {
    const champs = readFileSync(fichier, 'utf8').split(') ')[1].split(' ');
    return (Number(champs[11]) + Number(champs[12])) / 100;
  };
  try {
    const rss = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1] / 1024;
    return { fil: secondes(`/proc/${pid}/task/${pid}/stat`), tout: secondes(`/proc/${pid}/stat`), rss };
  } catch {
    return { fil: NaN, tout: NaN, rss: NaN };
  }
}

/** Connexions que le noyau a laissées tomber parce que la file d'accueil d'un serveur débordait. */
function filesDebordees() {
  const lignes = readFileSync('/proc/net/netstat', 'utf8').split('\n').filter((ligne) => ligne.startsWith('TcpExt:'));
  const [noms, valeurs] = lignes.map((ligne) => ligne.split(' '));
  return Number(valeurs[noms.indexOf('ListenOverflows')]);
}

/* ------------------------------------------------------------------ */
/* Les joueurs                                                         */
/* ------------------------------------------------------------------ */

/** Des octets au hasard derrière un en-tête JPEG de 96 px, que le serveur contrôle ; le poids d'une vraie photo. */
function photo() {
  const octets = randomBytes(Math.floor((P.photoOctets - 23) / 4) * 3);
  octets.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 96, 0, 96, 3]);
  return `data:image/jpeg;base64,${octets.toString('base64')}`;
}

async function creerCompte(i) {
  const json = { 'content-type': 'application/json' };
  // L'adresse tourne : la création de comptes est plafonnée par adresse.
  const adresse = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
  const { token } = await fetch(`${HTTP}/api/guest`, {
    method: 'POST',
    headers: { ...json, 'x-forwarded-for': adresse },
    body: JSON.stringify({ pseudo: `Joueur ${i}`, avatar: '⚡' }),
  }).then((r) => r.json());
  if (!token) throw new Error(`compte ${i} refusé`);
  if (P.photoOctets > 0) {
    const reponse = await fetch(`${HTTP}/api/me/photo`, {
      method: 'PUT',
      headers: { ...json, 'x-forwarded-for': adresse, authorization: `Bearer ${token}` },
      body: JSON.stringify({ photo: photo() }),
    });
    if (!reponse.ok) throw new Error(`photo refusée : ${reponse.status}`);
  }
  return token;
}

async function creerComptes(combien, premier) {
  const jetons = [];
  while (jetons.length < combien) {
    const lot = Math.min(50, combien - jetons.length);
    const depart = premier + jetons.length;
    jetons.push(...(await Promise.all(Array.from({ length: lot }, (_, k) => creerCompte(depart + k)))));
  }
  return jetons;
}

/** Des parties « chacun son heure », arrêtées au tour d'un humain absent : cinq par hôte, le maximum. */
async function semerDormants() {
  const { io } = await import('socket.io-client');
  const hotes = await creerComptes(Math.ceil(P.dormants / 5), 5_000_000);
  let reste = P.dormants;
  const ouvrir = async (token) => {
    const socket = io(HTTP, { auth: { token }, transports: ['websocket'], forceNew: true });
    for (let k = 0; k < 5 && reste-- > 0; k++) {
      await socket.emitWithAck('room:create');
      await socket.emitWithAck('room:addBot');
      await socket.emitWithAck('room:setPace', { pace: 'async' });
      await socket.emitWithAck('game:start');
    }
    socket.disconnect();
  };
  for (let i = 0; i < hotes.length; i += 40) await Promise.all(hotes.slice(i, i + 40).map(ouvrir));
}

/** Comptes, connexions, tables lancées. Rend les générateurs et ce que la montée a coûté. */
async function installer(serveur) {
  if (P.dormants > 0) await semerDormants();
  const attables = P.tables * P.parTable;
  const jetons = await creerComptes(attables + P.accueil, 0);
  dire(`${jetons.length} comptes créés`);

  const groupes = Array.from({ length: P.tables }, (_, i) => jetons.slice(i * P.parTable, (i + 1) * P.parTable));
  const debut = performance.now();
  const avant = consommation(serveur);
  const env = { ...process.env, CHARGE_PARAMETRES: JSON.stringify(P) };
  const generateurs = Array.from({ length: P.processus }, () => suivre(fork(JOUEURS, [], { env })));
  const part = (liste, rang) => liste.filter((_, i) => i % P.processus === rang);
  await Promise.all(
    generateurs.map((generateur, rang) => {
      const jetonsAccueil = part(jetons.slice(attables), rang);
      const lot = { jetonsTables: part(groupes, rang), jetonsAccueil, parSeconde: P.rampe / P.processus };
      return demander(generateur, { lot }, 'pret', MONTEE_MAX_MS);
    }),
  );
  const duree = (performance.now() - debut) / 1000;
  dire(`${jetons.length} joueurs connectés, ${P.tables} tables lancées en ${duree.toFixed(1)} s`);
  const cout = ((consommation(serveur).fil - avant.fil) * 1000) / jetons.length;
  await pause(P.echauffeS * 1000);
  return { generateurs, montee: { duree_s: rond(duree), cpu_ms_par_joueur: rond(cout, 2) } };
}

/** Les relevés de tous les générateurs, mis ensemble. */
async function relever(generateurs) {
  const releves = await Promise.all(generateurs.map((g) => demander(g, 'lire', 'stats')));
  const joindre = (table) => {
    const total = {};
    for (const releve of releves) for (const [cle, n] of Object.entries(releve[table])) total[cle] = (total[cle] ?? 0) + n;
    return total;
  };
  return {
    somme: (cle) => releves.reduce((total, releve) => total + releve[cle], 0),
    liste: (cle) => releves.flatMap((releve) => releve[cle]),
    refus: joindre('refus'),
    connexionsRefusees: joindre('connexions_refusees'),
    retardP99: Math.max(...releves.map((releve) => releve.retard_p99_ms)),
  };
}

const repartition = (valeurs, n = 1) => {
  const tri = trier(valeurs);
  if (tri.length === 0) return null;
  const [p50, p95, p99] = [0.5, 0.95, 0.99].map((q) => rond(centile(tri, q), n));
  return { n: tri.length, p50, p95, p99, max: rond(tri.at(-1), n) };
};

/* ------------------------------------------------------------------ */
/* Scénario « jeu »                                                    */
/* ------------------------------------------------------------------ */

async function jeu(serveur, rssVide) {
  const { generateurs, montee } = await installer(serveur);

  const depart = await demander(serveur.processus, 'zero', 'depart');
  for (const generateur of generateurs) generateur.send('zero');
  const [avant, debut] = [consommation(serveur), performance.now()];
  let rssMax = avant.rss;
  for (let s = 0; s < P.dureeS; s++) {
    await pause(1000);
    rssMax = Math.max(rssMax, consommation(serveur).rss);
  }
  const apres = consommation(serveur);
  const duree = (performance.now() - debut) / 1000;
  const [sonde, releve] = await Promise.all([demander(serveur.processus, 'lire', 'sonde'), relever(generateurs)]);

  const accuse = repartition(releve.liste('latences'));
  const accueil = repartition(releve.liste('accueil'));
  const actions = accuse?.n ?? 0;
  const joueurs = P.tables * P.parTable + P.accueil;
  const fil = ((apres.fil - avant.fil) / duree) * 100;
  const coupures = releve.somme('coupures');
  return {
    trafic: {
      sockets: joueurs,
      actions_par_s: rond(actions / duree),
      manches_par_min: rond((releve.somme('manches') / duree) * 60),
      vues_par_s: rond(releve.somme('vues') / duree, 0),
    },
    accuse_ms: accuse,
    accueil_ms: accueil && { ...accueil, octets_moyens: rond(releve.somme('accueilOctets') / accueil.n, 0) },
    serveur: {
      fil_principal_pct: rond(fil),
      processeur_total_pct: rond(((apres.tout - avant.tout) / duree) * 100),
      cpu_ms_par_action: rond(((apres.fil - avant.fil) * 1000) / actions, 2),
      ...retards(sonde),
      rss_vide_mo: rond(rssVide, 0),
      rss_max_mo: rond(rssMax, 0),
      tas_vivant_mo: rond(sonde.tas_mo, 0),
      // Ce que le serveur garde de chaque coup : multiplié par la cadence, c'est la pente de la mémoire.
      tas_retenu_ko_par_action: rond(((sonde.tas_mo - depart.tas_mo) * 1024) / actions),
      externe_mo: rond(sonde.externe_mo, 0),
      rss_ko_par_socket: rond(((rssMax - rssVide) * 1024) / joueurs, 0),
    },
    reseau: {
      sortant_mbit_s: rond((releve.somme('octetsFil') * 8) / duree / 1e6),
      ko_par_joueur_par_min: rond(((releve.somme('octetsFil') / duree) * 60) / 1024 / joueurs),
    },
    erreurs: { sans_reponse: releve.somme('muets'), coupures, refus: releve.refus, journal: serveur.journal || null },
    generateur: { retard_p99_ms: rond(releve.retardP99) },
    montee,
    verdict: {
      cible: `p95 < ${P.cibleP95} ms, fil principal < 70 %, aucune coupure`,
      tenu: accuse !== null && accuse.p95 < P.cibleP95 && fil < 70 && coupures === 0,
    },
  };
}

const retards = (sonde) => ({
  retard_p50_ms: rond(sonde.retard_p50_ms),
  retard_p99_ms: rond(sonde.retard_p99_ms),
  retard_max_ms: rond(sonde.retard_max_ms),
});

/* ------------------------------------------------------------------ */
/* Scénario « redémarrage »                                            */
/* ------------------------------------------------------------------ */

async function redemarrage(ancien) {
  const { generateurs, montee } = await installer(ancien);
  for (const generateur of generateurs) generateur.send('zero');
  const rssAvant = consommation(ancien).rss;
  const debordees = filesDebordees();

  const signalA = Date.now();
  const sortie = new Promise((ok) => ancien.processus.on('exit', (code) => ok(code)));
  ancien.processus.kill(P.signal);
  const codeDeSortie = await sortie;
  const arretMs = Date.now() - signalA;
  dire(`serveur arrêté en ${arretMs} ms`);
  await pause(P.coupureS * 1000);

  const serveur = await demarrerServeur();
  const pretA = Date.now();
  await demander(serveur.processus, 'zero', 'depart');
  dire(`relancé en ${serveur.demarrageMs.toFixed(0)} ms, ${P.tables} tables relues`);

  const joueurs = P.tables * P.parTable;
  const avant = consommation(serveur);
  let rssMax = avant.rss;
  let revenus = 0;
  while (revenus < joueurs && Date.now() - pretA < P.attenteS * 1000) {
    await pause(200);
    rssMax = Math.max(rssMax, consommation(serveur).rss);
    const comptes = await Promise.all(generateurs.map((g) => demander(g, 'revenus?', 'revenus')));
    revenus = comptes.reduce((total, n) => total + n, 0);
  }
  const apres = consommation(serveur);
  const ruee = await demander(serveur.processus, 'lire', 'sonde');
  dire(`${revenus} joueurs sur ${joueurs} ont retrouvé leur table`);

  await pause(P.repriseS * 1000);
  const [suite, releve] = await Promise.all([demander(serveur.processus, 'lire', 'sonde'), relever(generateurs)]);

  const retours = releve.liste('retours');
  const presents = retours.filter((r) => r.retour);
  const depuis = (instant) => repartition(presents.map((r) => (r.retour - instant) / 1000), 2);
  const tables = (condition) => new Set(retours.filter(condition).map((r) => r.table));
  // La sauvegarde est groupée toutes les deux secondes : une panne sèche peut coûter ce temps-là, pas un arrêt propre.
  const enRecul = tables((r) => r.recul);
  const parties = {
    perdues: tables((r) => !r.retour).size,
    en_recul: enRecul.size,
    // Une table en recul a pu être redonnée avant le retour d'un autre joueur : sa main diffère, la perte est la même.
    alterees: tables((r) => r.alteree && !enRecul.has(r.table)).size,
    tours_passes_sans_le_joueur: presents.filter((r) => r.tourPerdu).length,
    tours_au_minuteur: suite.tours_au_minuteur,
  };
  const marges = trier(presents.map((r) => r.resteAJouer).filter((ms) => ms !== null));
  return {
    arret: { signal: P.signal, duree_ms: arretMs, code: codeDeSortie },
    relance: { duree_ms: rond(serveur.demarrageMs, 0), dont_a_vide_ms: rond(ancien.demarrageMs, 0) },
    retour: {
      joueurs,
      revenus: presents.length,
      depuis_le_signal_s: depuis(signalA),
      depuis_la_relance_s: depuis(pretA),
      // De la dernière tentative à la vue : la part du serveur. Le reste est l'attente que le client s'impose.
      service_ms: repartition(presents.map((r) => r.service)),
      reprise_ms: repartition(releve.liste('reprises')),
      tentatives_par_joueur: rond(releve.somme('tentatives') / joueurs),
      photos_a_recharger: presents.reduce((total, r) => total + r.photosNouvelles, 0),
    },
    parties,
    temps_restant_au_joueur_attendu_s: marges.length ? { n: marges.length, min: rond(marges[0] / 1000) } : null,
    serveur: {
      ...retards(ruee),
      fil_principal_s: rond(apres.fil - avant.fil, 2),
      rss_avant_mo: rond(rssAvant, 0),
      rss_max_mo: rond(rssMax, 0),
      tas_vivant_mo: rond(suite.tas_mo, 0),
      reprise_du_jeu: retards(suite),
    },
    accuse_ms: repartition(releve.liste('latences')),
    erreurs: {
      sans_reponse: releve.somme('muets'),
      coupures_en_trop: releve.somme('coupures') - joueurs - P.accueil,
      refus: releve.refus,
      connexions_refusees: releve.connexionsRefusees,
      files_debordees: filesDebordees() - debordees,
      journal: serveur.journal || null,
      journal_de_l_arret: ancien.journal || null,
    },
    generateur: { retard_p99_ms: rond(releve.retardP99) },
    montee,
    verdict: {
      cible: 'tout le monde revient, à la partie qu’il a quittée, sans qu’on ait joué à sa place',
      tenu: presents.length === joueurs && Object.values(parties).every((n) => n === 0),
    },
  };
}

/* ------------------------------------------------------------------ */

const SCENARIOS = { jeu, redemarrage };
const entete = {
  etiquette: process.env.ETIQUETTE ?? null,
  date: new Date().toISOString(),
  node: process.version,
  parametres: { ...P, serveur: SERVEUR },
};
const charge = [loadavg()[0]];
let resultat;
try {
  if (!SCENARIOS[P.scenario]) throw new Error(`SCENARIO=${P.scenario} inconnu : ${Object.keys(SCENARIOS).join(' ou ')}`);
  if (await ecoute()) throw new Error(`le port ${P.port} est déjà pris : choisir PORT=…`);
  const serveur = await demarrerServeur();
  resultat = await SCENARIOS[P.scenario](serveur, consommation(serveur).rss);
} catch (erreur) {
  // Un échec est un résultat : le dire plutôt que laisser croire à une absence de mesure.
  resultat = { echec: String(erreur.message ?? erreur), verdict: { tenu: false } };
  process.exitCode = 1;
}
charge.push(loadavg()[0]);
const machine = { coeurs: cpus().length, modele: cpus()[0]?.model, charge_moyenne: charge.map((x) => rond(x)) };
const texte = JSON.stringify({ ...entete, machine, ...resultat }, null, 2);
if (process.env.SORTIE) writeFileSync(process.env.SORTIE, `${texte}\n`);
console.log(texte);
// Avec un profil, le serveur doit s'arrêter de lui-même : c'est à la sortie qu'il l'écrit.
if (PROFIL) {
  for (const enfant of enfants) enfant.kill('SIGTERM');
  for (let i = 0; i < 100 && enfants.size > 0; i++) await pause(100);
}
await nettoyer();
process.exit();
