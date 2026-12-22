import webpush from 'web-push';
import type { Db } from '../db/db';
import { config } from '../config';
import { RateLimiter } from '../rateLimit';
import { pushServiceUrl } from './endpoint';

/**
 * Les notifications « c'est ton tour ».
 *
 * C'est la pièce qui rend le mode asynchrone jouable. Une partie où chacun joue
 * quand il peut ne tient que si l'on est prévenu qu'on est attendu : sans
 * notification, il faut penser à rouvrir l'application, et la partie meurt
 * d'oubli au bout de deux jours.
 *
 * Trois décisions, et ce sont elles qui font la différence entre une
 * notification utile et une application qu'on finit par couper :
 *
 *  1. **Jamais en direct.** Une partie en temps réel a déjà tout le monde
 *     devant l'écran ; y ajouter une notification par tour, c'est vibrer trente
 *     fois en dix minutes. Seul le rythme « chacun son heure » notifie.
 *  2. **Jamais quelqu'un qui regarde.** Un joueur dont un onglet est connecté à
 *     la table voit son tour arriver ; le prévenir est du bruit.
 *  3. **Une par quart d'heure et par appareil, au maximum.** Deux parties en
 *     parallèle qui vous attendent ne font pas deux notifications : la première
 *     suffit à faire rouvrir l'application, la seconde n'apporte rien.
 *
 * Les clés VAPID sont générées à la première utilisation et gardées en base.
 * Les mettre dans l'environnement obligerait à les fabriquer à la main avant
 * que quoi que ce soit ne fonctionne — et les changer invaliderait d'un coup
 * tous les abonnements existants.
 */

const KEY_SETTING = 'vapid';
/** Silence minimal entre deux notifications au même appareil. */
export const PUSH_COOLDOWN_MS = 15 * 60_000;
/**
 * Appareils abonnés par compte.
 *
 * Un téléphone, une tablette, un ordinateur et deux navigateurs sur chacun : on
 * est encore en dessous. Au-delà, ce sont des abonnements renouvelés dont
 * l'ancien n'a pas encore été déclaré mort — et chaque ligne est une connexion
 * sortante à ouvrir quand vient le tour du joueur.
 */
export const MAX_SUBSCRIPTIONS_PER_USER = 10;
/** Silence du service de push au-delà duquel on abandonne l'envoi. */
const SEND_TIMEOUT_MS = 10_000;

export interface PushKeys {
  publicKey: string;
  privateKey: string;
}

/** Ce que lit le service worker — voir client/public/push-sw.js. */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
}

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * Le service refuse-t-il **notre clé** pour cet abonnement-là ?
 *
 * L'abonnement a été fait avec une autre clé que la nôtre : aucun envoi ne
 * passera plus jamais. Google répond 403, Apple 400 et Mozilla 401, ces deux-là
 * en nommant la discordance. Un 403 qui parle du jeton (`BadJwtToken` chez
 * Apple) est tout autre chose — notre horloge, notre adresse de contact — et
 * vaudrait pour tous les appareils à la fois : effacer là-dessus viderait la
 * table des abonnés pour une erreur de réglage.
 */
function keyRefused(status: number | undefined, body: string): boolean {
  if (/mismatch/i.test(body)) return status === 400 || status === 401 || status === 403;
  return status === 403 && !/jwt/i.test(body);
}

export class PushService {
  private keys: PushKeys;
  /** Vingt lignes, puis six par minute : une panne du service entier se lit aussi bien. */
  private journal = new RateLimiter(20, 1 / 10);
  private unlogged = 0;

  constructor(private db: Db) {
    this.keys = this.loadOrCreateKeys();
    webpush.setVapidDetails(`mailto:${config.contactEmail}`, this.keys.publicKey, this.keys.privateKey);
  }

  private loadOrCreateKeys(): PushKeys {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY_SETTING) as
      | { value: string }
      | undefined;
    if (row) {
      try {
        return JSON.parse(row.value) as PushKeys;
      } catch {
        // Valeur illisible : on en refait une plutôt que de partir en erreur au
        // démarrage. Les abonnements existants deviendront caducs et seront
        // nettoyés d'eux-mêmes au premier envoi.
      }
    }
    const keys = webpush.generateVAPIDKeys();
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(KEY_SETTING, JSON.stringify(keys));
    return keys;
  }

  /** La clé publique, que le navigateur doit connaître pour s'abonner. */
  publicKey(): string {
    return this.keys.publicKey;
  }

  /**
   * Enregistre un appareil. `false` = refusé, rien n'a été écrit.
   *
   * Deux refus. L'adresse ne mène à aucun service de push connu — voir
   * endpoint.ts. Ou l'appareil appartient à un autre compte et l'on n'en
   * présente pas les clés : le même navigateur, passé d'un compte à l'autre,
   * présente toujours les mêmes, donc l'abonnement le suit ; qui ne connaît que
   * l'adresse ne peut pas détourner les notifications de quelqu'un.
   */
  subscribe(userId: string, sub: PushSubscription, locale: string): boolean {
    if (!pushServiceUrl(sub.endpoint)) return false;
    const { changes } = this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, locale, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           user_id = excluded.user_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           locale = excluded.locale,
           created_at = excluded.created_at
         WHERE user_id = excluded.user_id
            OR (p256dh = excluded.p256dh AND auth = excluded.auth)`,
      )
      .run(sub.endpoint, userId, sub.keys.p256dh, sub.keys.auth, locale, Date.now());
    if (changes === 0) return false;

    // Au-delà du plafond on oublie les plus anciens plutôt que de refuser : le
    // joueur a son téléphone neuf en main, pas celui de l'an dernier.
    this.db
      .prepare(
        `DELETE FROM push_subscriptions
         WHERE user_id = @userId AND endpoint NOT IN (
           SELECT endpoint FROM push_subscriptions WHERE user_id = @userId
           ORDER BY created_at DESC, rowid DESC LIMIT @max
         )`,
      )
      .run({ userId, max: MAX_SUBSCRIPTIONS_PER_USER });
    return true;
  }

  /** Retire un appareil — le sien seulement. Sans effet s'il est à un autre. */
  unsubscribe(userId: string, endpoint: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(endpoint, userId);
  }

  /** Le joueur a-t-il au moins un appareil abonné ? */
  hasSubscription(userId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS ok FROM push_subscriptions WHERE user_id = ? LIMIT 1')
      .get(userId) as { ok: number } | undefined;
    return row !== undefined;
  }

  /**
   * Prévient un joueur, sauf si l'un de ses appareils vient déjà de l'être.
   *
   * `compose` reçoit la langue de chaque appareil : le téléphone en néerlandais
   * et la tablette en français d'une même personne ne lisent pas le même texte.
   *
   * Rend le nombre d'appareils réellement notifiés — zéro quand le silence est
   * encore en cours, ce qui permet à l'appelant de ne pas s'inquiéter.
   */
  async notify(userId: string, compose: (locale: string) => PushPayload): Promise<number> {
    const now = Date.now();
    const rows = this.db
      .prepare(
        `SELECT endpoint, p256dh, auth, locale FROM push_subscriptions
         WHERE user_id = ? AND notified_at < ?`,
      )
      .all(userId, now - PUSH_COOLDOWN_MS) as { endpoint: string; p256dh: string; auth: string; locale: string }[];

    let sent = 0;
    for (const row of rows) {
      // Vérifiée ici aussi : la base peut contenir des lignes antérieures au
      // contrôle d'enregistrement. On les ignore sans les effacer — si un
      // navigateur manquait à la liste, l'y ajouter suffira à les réveiller.
      const endpoint = pushServiceUrl(row.endpoint);
      if (!endpoint) continue;
      try {
        await webpush.sendNotification(
          { endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
          JSON.stringify(compose(row.locale)),
          { timeout: SEND_TIMEOUT_MS },
        );
        this.db
          .prepare('UPDATE push_subscriptions SET notified_at = ? WHERE endpoint = ?')
          .run(now, row.endpoint);
        sent += 1;
      } catch (error) {
        // Réseau, quota : passager, l'abonnement mérite qu'on réessaie plus tard.
        if (this.isDead(endpoint, error)) this.unsubscribe(userId, row.endpoint);
      }
    }
    return sent;
  }

  /**
   * L'abonnement est-il définitivement perdu ? Tout le reste laisse une trace.
   *
   * 404 et 410 sont la vie normale d'un abonnement — application désinstallée,
   * autorisation retirée — et ne méritent pas une ligne. Les autres échecs, si :
   * quand plus aucune notification ne part, c'est le seul endroit où cela se
   * voit. Le statut et le service, jamais l'adresse complète : elle permet
   * d'écrire à l'appareil de quelqu'un.
   */
  private isDead(url: string, error: unknown): boolean {
    const failure = error as { statusCode?: number; body?: unknown; code?: string; message?: string };
    const status = failure.statusCode;
    if (status === 404 || status === 410) return true;

    const refused = keyRefused(status, String(failure.body ?? ''));
    if (this.journal.allow('push')) {
      const reason = status ? `statut ${status}` : (failure.code ?? failure.message ?? 'sans réponse');
      const others = this.unlogged > 0 ? ` (${this.unlogged} autres échecs non détaillés)` : '';
      this.unlogged = 0;
      console.error(
        `[push] envoi refusé par ${new URL(url).hostname} : ${reason}${refused ? ', abonnement retiré' : ''}${others}`,
      );
    } else {
      this.unlogged += 1;
    }
    return refused;
  }
}
