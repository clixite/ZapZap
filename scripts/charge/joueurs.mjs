/**
 * Les joueurs du banc de charge : un processus générateur, piloté par charge.mjs.
 *
 * Ils passent par la bibliothèque du vrai client, réglée comme lui : ce qui se
 * joue dans une ruée, c'est autant son calendrier de reconnexion que le serveur.
 */
import { readFileSync } from 'node:fs';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { io } from 'socket.io-client';

const P = JSON.parse(process.env.CHARGE_PARAMETRES);
const HTTP = `http://127.0.0.1:${P.port}`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Les réglages du client, lus chez lui. S'ils changent de forme, le banc s'arrête plutôt que d'inventer. */
function reglagesDuClient() {
  const source = readFileSync(new URL('../../client/src/socket.ts', import.meta.url), 'utf8');
  const lire = (motif) => {
    const trouve = motif.exec(source)?.[1];
    if (!trouve) throw new Error(`client/src/socket.ts : ${motif} introuvable, adapter le banc`);
    return trouve;
  };
  const nombre = (motif) => Number(lire(motif).replaceAll('_', ''));
  return {
    transports: JSON.parse(lire(/transports:\s*(\[[^\]]*\])/).replaceAll("'", '"')),
    reconnectionDelay: nombre(/reconnectionDelay:\s*([\d_]+)/),
    reconnectionDelayMax: nombre(/reconnectionDelayMax:\s*([\d_]+)/),
    delaiReponse: nombre(/timeoutMs = ([\d_]+)/),
  };
}
const { delaiReponse, ...CLIENT } = reglagesDuClient();

const compter = (table, cle) => (table[cle] = (table[cle] ?? 0) + 1);
const nomDe = (carte) => carte.suit + carte.rank;

/** À quel point de la partie en est cette vue. Deux vues se comparent champ par champ, dans l'ordre. */
const PHASES = ['lobby', 'dealing', 'playing', 'round-scoring', 'game-over'];
const avancement = (vue) => [
  vue.roundIndex,
  PHASES.indexOf(vue.phase),
  vue.round?.turnsPlayed ?? 0,
  vue.round?.turnStep === 'draw' ? 1 : 0,
];
const ecart = (a, b) => {
  const [x, y] = [avancement(a), avancement(b)];
  const i = x.findIndex((valeur, rang) => valeur !== y[rang]);
  return i < 0 ? 0 : x[i] - y[i];
};

function estAttendu(vue) {
  const siege =
    vue.phase === 'dealing' ? vue.round.dealerSeat : vue.phase === 'playing' ? vue.round.currentSeat : undefined;
  return siege !== undefined && vue.players.find((p) => p.seat === siege)?.id === vue.you;
}

const photosDe = (vue) => vue.players.map((p) => p.photo).filter(Boolean);

class Joueur {
  constructor(jeton, stats) {
    Object.assign(this, { jeton, stats, table: null, code: null, joue: false, vue: null, aJouer: false });
    Object.assign(this, { minuteur: null, enVol: 0, coupure: null });
  }

  connecter() {
    this.socket = io(HTTP, {
      ...CLIENT,
      auth: { token: this.jeton },
      // Une connexion par joueur : sans cela, la bibliothèque les ferait toutes passer par une seule.
      forceNew: true,
      perMessageDeflate: P.deflate ? { threshold: 1024 } : false,
    });
    this.socket.on('game:view', (vue) => this.surVue(vue));
    this.socket.on('game:event', (e) => e.type === 'rematch' && this.table.revanche(this, e.code));
    this.socket.on('room:closed', () => compter(this.stats.refus, 'room:closed'));
    this.socket.on('disconnect', () => this.surCoupure());
    this.socket.io.on('reconnect_attempt', () => {
      this.stats.tentatives++;
      if (this.coupure) this.coupure.tentative = Date.now();
    });
    return new Promise((ok, ko) => {
      this.socket.on('connect', () => {
        ok(this);
        // Ce que fait le client à chaque connexion : redemander la table qu'il affichait.
        if (this.code) void this.rejoindre(this.code);
      });
      this.socket.on('connect_error', (erreur) => {
        compter(this.stats.connexions_refusees, erreur.description?.message ?? erreur.message);
        if (!this.vue && !this.socket.active) ko(erreur);
      });
    });
  }

  quitter() {
    this.voulu = true;
    clearTimeout(this.minuteur);
    this.socket.disconnect();
  }

  octetsLus() {
    return this.socket.io.engine?.transport?.ws?._socket?.bytesRead ?? 0;
  }

  /** Un appel avec accusé, et le délai au-delà duquel le client renonce. */
  appel(evenement, charge, mesurer = false) {
    return new Promise((ok) => {
      const debut = performance.now();
      const garde = setTimeout(() => {
        this.stats.muets++;
        ok({ ok: false, muet: true });
      }, delaiReponse);
      this.socket.emit(evenement, ...(charge === undefined ? [] : [charge]), (reponse) => {
        clearTimeout(garde);
        if (mesurer) this.stats.latences.push(performance.now() - debut);
        if (!reponse.ok) compter(this.stats.refus, reponse.error.code);
        ok(reponse);
      });
    });
  }

  async rejoindre(code) {
    this.code = code;
    const debut = performance.now();
    const reponse = await this.appel('room:join', { code });
    if (this.coupure && reponse.ok) this.stats.reprises.push(performance.now() - debut);
    return reponse;
  }

  /* ---- Jouer ---- */

  surVue(vue) {
    this.stats.vues++;
    if (this.coupure && !this.coupure.retour && vue.code === this.coupure.avant.code) this.surRetour(vue);
    this.vue = vue;
    const r = vue.round;
    const hote = this === this.table?.hote && (vue.phase === 'round-scoring' || vue.phase === 'game-over');
    this.aJouer = this.joue && Boolean(hote || r?.legalCombos || r?.drawOptions || r?.dealChoices);
    if (!this.aJouer) {
      clearTimeout(this.minuteur);
      this.minuteur = null;
      return;
    }
    this.minuteur ??= setTimeout(() => {
      this.minuteur = null;
      void this.agir();
    }, P.penseeMs * (0.5 + Math.random()));
  }

  async agir() {
    // Hors connexion on ne joue pas : la vue du retour redonnera la main, si elle est toujours à lui.
    if (!this.aJouer || !this.socket.connected) return;
    this.aJouer = false;
    this.enVol++;
    await this.coup();
    this.enVol--;
  }

  coup() {
    const { phase, round: r } = this.vue;
    if (phase === 'game-over') return this.table.relancer();
    if (phase === 'round-scoring') return this.appel('game:nextRound', undefined, true).then(() => this.stats.manches++);
    if (r.dealChoices) {
      return this.appel('game:deal', { handSize: r.dealChoices[Math.floor(Math.random() * r.dealChoices.length)] }, true);
    }
    if (r.canZap) return this.appel('game:zap', undefined, true);
    if (r.legalCombos) return this.appel('game:discard', { cardIds: r.legalCombos[0].cards.map(nomDe) }, true);
    const prendre = r.drawOptions.length > 0 && Math.random() < 0.3;
    return this.appel(
      'game:draw',
      prendre ? { source: 'discard', cardId: r.drawOptions[0].cardId } : { source: 'stock' },
      true,
    );
  }

  /* ---- Perdre la connexion, et revenir ---- */

  surCoupure() {
    if (this.voulu) return;
    this.stats.coupures++;
    // Une seconde coupure pendant la ruée ne remet pas le compteur à zéro : le joueur attend toujours.
    if (this.vue && !this.coupure) this.coupure = { avant: this.vue, coupEnVol: this.enVol > 0, retour: null };
  }

  /** La première vue de sa table : c'est là, et pas à la connexion, que l'écran du joueur revit. */
  surRetour(vue) {
    const { avant, tentative } = this.coupure;
    const maintenant = Date.now();
    const avance = ecart(vue, avant);
    const main = (v) => (v.round?.myHand ?? []).map(nomDe).sort().join();
    const scores = (v) => v.players.map((p) => p.totalScore).join();
    const connues = new Set(photosDe(avant));
    Object.assign(this.coupure, {
      retour: maintenant,
      service: maintenant - tentative,
      recul: avance < 0,
      alteree: avance === 0 && (main(vue) !== main(avant) || scores(vue) !== scores(avant)),
      // Son tour a passé sans lui. S'il avait un coup en vol, c'est peut-être le sien : on ne compte pas.
      tourPerdu: avance > 0 && estAttendu(avant) && !this.coupure.coupEnVol,
      photosNouvelles: photosDe(vue).filter((adresse) => !connues.has(adresse)).length,
      resteAJouer: estAttendu(vue) && vue.turnDeadline ? vue.turnDeadline - maintenant : null,
    });
  }
}

class Table {
  constructor(joueurs) {
    this.joueurs = joueurs;
    this.hote = joueurs[0];
    for (const joueur of joueurs) joueur.table = this;
  }

  async ouvrir() {
    const { code } = await this.hote.appel('room:create');
    this.hote.code = code;
    for (const joueur of this.joueurs.slice(1)) await joueur.rejoindre(code);
    for (const joueur of this.joueurs) joueur.joue = true;
    await this.hote.appel('game:start');
  }

  async relancer() {
    this.assis = 1;
    const reponse = await this.hote.appel('room:rematch');
    if (reponse.ok) this.hote.code = reponse.code;
  }

  async revanche(joueur, code) {
    if (joueur === this.hote) return;
    await joueur.rejoindre(code);
    if (++this.assis === this.joueurs.length) await this.hote.appel('game:start');
  }
}

/* ------------------------------------------------------------------ */
/* Le processus                                                        */
/* ------------------------------------------------------------------ */

const neuf = () => ({
  ...{ latences: [], reprises: [], accueil: [], accueilOctets: 0, vues: 0, manches: 0 },
  ...{ muets: 0, coupures: 0, tentatives: 0, refus: {}, connexions_refusees: {} },
});
const stats = neuf();
const boucle = monitorEventLoopDelay({ resolution: 10 });
boucle.enable();
let tous = [];
let attables = [];
let octetsAuDepart = 0;
const octetsLus = () => tous.reduce((somme, joueur) => somme + joueur.octetsLus(), 0);

async function installer({ jetonsTables, jetonsAccueil, parSeconde }) {
  const jetons = [...jetonsTables.flat(), ...jetonsAccueil];
  const debut = Date.now();
  for (let i = 0; i < jetons.length; i += 25) {
    const lot = jetons.slice(i, i + 25).map((jeton) => new Joueur(jeton, stats).connecter());
    tous.push(...(await Promise.all(lot)));
    const avance = ((i + 25) / parSeconde) * 1000 - (Date.now() - debut);
    if (avance > 0) await pause(avance);
  }
  attables = tous.slice(0, jetonsTables.flat().length);
  let n = 0;
  const tables = jetonsTables.map((groupe) => new Table(attables.slice(n, (n += groupe.length))));
  for (let i = 0; i < tables.length; i += 10) await Promise.all(tables.slice(i, i + 10).map((t) => t.ouvrir()));
  for (const joueur of tous.slice(attables.length)) setTimeout(() => void sonderAccueil(joueur), Math.random() * 5000);
  process.send({ pret: tous.length });
}

/** L'écran d'accueil : les tables ouvertes et mes parties, toutes les cinq secondes. */
async function sonderAccueil(joueur) {
  if (joueur.voulu) return;
  const debut = performance.now();
  const reponse = await joueur.appel('room:openTables');
  stats.accueil.push(performance.now() - debut);
  stats.accueilOctets += JSON.stringify(reponse).length;
  await fetch(`${HTTP}/api/me/games`, { headers: { authorization: `Bearer ${joueur.jeton}` } })
    .then((r) => r.arrayBuffer())
    .catch(() => {});
  setTimeout(() => void sonderAccueil(joueur), 5000);
}

process.on('message', (message) => {
  if (message.lot) installer(message.lot).catch((erreur) => process.send({ echec: String(erreur) }));
  if (message === 'zero') {
    Object.assign(stats, neuf());
    for (const joueur of tous) joueur.coupure = null;
    octetsAuDepart = octetsLus();
    boucle.reset();
  }
  if (message === 'revenus?') process.send({ revenus: attables.filter((joueur) => joueur.coupure?.retour).length });
  if (message === 'lire') {
    const retours = attables.map((joueur) => ({ table: joueur.code, ...joueur.coupure, avant: undefined }));
    const retard = boucle.percentile(99) / 1e6 - 10;
    process.send({ stats: { ...stats, retours, octetsFil: octetsLus() - octetsAuDepart, retard_p99_ms: retard } });
  }
  if (message === 'fin') {
    for (const joueur of tous) joueur.quitter();
    process.exit(0);
  }
});
