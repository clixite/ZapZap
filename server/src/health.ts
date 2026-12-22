import { timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { config } from './config';
import type { Db } from './db/db';
import { describeError, log } from './log';
import { CAPACITY_LIMITS, metrics } from './metrics';
import { buildId, commit } from './version';

/** Une sonde publique ne doit pas devenir un moyen de faire travailler le disque. */
const PROBE_EVERY_MS = 10_000;
/** Après un échec on regarde plus souvent : le retour à la normale doit se voir vite. */
const RETRY_EVERY_MS = 2_000;

/** Ce qui mérite un regard sans empêcher de jouer. Voir deploy/INCIDENT.md. */
export type Concern =
  | 'new-database'
  | 'secret-changed'
  | 'backup-late'
  | 'event-loop-busy'
  | 'event-loop-lag'
  | 'many-connections';

const concerns = new Map<Concern, () => boolean>();

export function raiseConcern(name: Concern, active: () => boolean = () => true): void {
  concerns.set(name, active);
}

raiseConcern('event-loop-busy', () => metrics.exceeds('loopBusyPercent'));
raiseConcern('event-loop-lag', () => metrics.exceeds('loopLagP99Ms'));
raiseConcern('many-connections', () => metrics.exceeds('connections'));

/**
 * La base répond-elle vraiment ?
 *
 * Écrire puis relire : un disque plein ou un volume monté en lecture seule
 * laissent toutes les lectures réussir. Le joueur, lui, perd sa partie au
 * prochain redémarrage — c'est exactement la panne qu'une sonde doit voir.
 */
function databaseProbe(db: Db) {
  let last = { ok: true, ms: 0 };
  let checkedAt = -Infinity;

  return (now = Date.now()): { ok: boolean; ms: number } => {
    if (now - checkedAt < (last.ok ? PROBE_EVERY_MS : RETRY_EVERY_MS)) return last;
    checkedAt = now;
    const startedAt = performance.now();
    let failure: unknown = null;
    try {
      const mark = String(now);
      db.prepare(
        `INSERT INTO settings (key, value) VALUES ('health', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(mark);
      const read = db.prepare(`SELECT value FROM settings WHERE key = 'health'`).get() as { value: string };
      if (read.value !== mark) failure = 'relecture différente de l’écriture';
      db.prepare('SELECT id FROM users LIMIT 1').get();
    } catch (error) {
      failure = error;
    }
    const ok = failure === null;
    // Seulement au changement : une base en panne ne doit pas remplir le journal.
    if (ok !== last.ok) {
      if (ok) log('info', 'database.recovered');
      else log('error', 'database.unavailable', describeError(failure));
    }
    last = { ok, ms: Math.round((performance.now() - startedAt) * 10) / 10 };
    return last;
  };
}

/**
 * Les compteurs ne sont pas publics.
 *
 * Depuis le conteneur lui-même (`docker exec`), rien à présenter : qui y est
 * peut déjà tout lire. D'ailleurs, il faut `METRICS_TOKEN`. Un en-tête de proxy
 * trahit une requête venue du dehors, même quand le proxy tourne sur la machine.
 */
function mayReadMetrics(req: Request): boolean {
  const address = req.socket.remoteAddress ?? '';
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
  if (local && !req.header('x-forwarded-for') && !req.header('forwarded') && !req.header('x-real-ip')) return true;
  if (!config.metricsToken) return false;
  const given = Buffer.from(req.header('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${config.metricsToken}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function healthRoutes(db: Db): Router {
  const router = Router();
  const probe = databaseProbe(db);

  /**
   * L'état du service, pour la surveillance et le déploiement.
   *
   * `ok` ne passe à faux, avec un 503, que si la base ne répond pas. Le reste
   * — boucle en retard, sauvegarde manquante — se lit dans `concerns` avec un
   * 200 : ralentir n'est pas être en panne, et une sonde trop nerveuse qui fait
   * remplacer le conteneur coupe toutes les parties pour en soigner une.
   */
  router.get('/health', (_req, res) => {
    const database = probe();
    res.set('cache-control', 'no-store');
    res.status(database.ok ? 200 : 503).json({
      ok: database.ok,
      version: buildId,
      commit,
      uptimeS: Math.round(process.uptime()),
      databaseMs: database.ms,
      rooms: metrics.read('rooms'),
      connections: metrics.read('connections'),
      stalledTables: metrics.read('stalledTables'),
      loopLagMs: metrics.loop().p99,
      concerns: [...concerns].filter(([, active]) => active()).map(([name]) => name),
    });
  });

  /**
   * Le processus est-il en vie ? Rien d'autre.
   *
   * C'est la question que pose Docker, et la seule qui justifie de remplacer un
   * conteneur : redémarrer ne répare ni un disque plein ni un volume illisible,
   * mais fait perdre les parties qui, elles, tournent encore en mémoire.
   */
  router.get('/health/live', (_req, res) => {
    res.json({ ok: true });
  });

  router.get('/metrics', (req, res, next) => {
    // Comme si la route n'existait pas : inutile de signaler ce qu'on garde.
    if (!mayReadMetrics(req)) return next();
    // Chaque seuil à côté de sa mesure : on lit la réponse un soir d'incident.
    const measured = metrics.capacity();
    const capacity = Object.fromEntries(
      Object.entries(CAPACITY_LIMITS).map(([name, alertAbove]) => [
        name,
        { value: measured[name as keyof typeof measured], alertAbove },
      ]),
    );
    res.json({ version: buildId, ...metrics.snapshot(), capacity });
  });

  return router;
}
