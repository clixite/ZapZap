import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { LOCALES } from '../../client/src/i18n/types';
import { createApp } from '../src/app';
import { signToken } from '../src/auth/tokens';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { stillAwaited } from '../src/push/awaited';
import { pushServiceUrl } from '../src/push/endpoint';
import { PUSH_LOCALES, turnMessage } from '../src/push/messages';
import {
  MAX_REMINDERS,
  MAX_SUBSCRIPTIONS_PER_USER,
  PushService,
  PUSH_COOLDOWN_MS,
  REMINDER_TICK_MS,
  REMINDERS_PER_TICK,
} from '../src/push/push';
import type { Room } from '../src/rooms/Room';
import { RoomManager } from '../src/rooms/RoomManager';

/**
 * Les abonnements aux notifications.
 *
 * L'envoi lui-même part vers un service tiers : il est remplacé ici par un
 * témoin, qui dit **à qui** et **quoi** l'on aurait écrit. Ce qui se teste est
 * la comptabilité — qui est abonné, avec quel appareil, qui a le droit d'être
 * réveillé maintenant — et la frontière : à quelles adresses le serveur accepte
 * d'ouvrir une connexion.
 */

let db: Db;
let push: PushService;
let sent: { endpoint: string; payload: { title: string; body: string; url: string; silent?: boolean }; timeout: unknown }[];

const FCM = 'https://fcm.googleapis.com/fcm/send/';
const sub = (endpoint: string, keys = { p256dh: 'p', auth: 'a' }) => ({ endpoint, keys });
const countOf = (userId: string) =>
  (db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?').get(userId) as { n: number }).n;
/** Une ligne écrite comme l'aurait fait une version antérieure, sans aucun contrôle. */
const insertRaw = (endpoint: string, userId = 'u_alice', locale = 'fr') =>
  db
    .prepare(
      'INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, locale, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(endpoint, userId, 'p', 'a', locale, Date.now());

beforeEach(() => {
  db = openDatabase(':memory:');
  new UsersRepo(db).create('u_alice', 'alice', '⚡');
  new UsersRepo(db).create('u_bob', 'bob', '⚡');
  push = new PushService(db);
  sent = [];
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async (target, payload, options) => {
    sent.push({ endpoint: target.endpoint, payload: JSON.parse(String(payload)), timeout: options?.timeout });
    return { statusCode: 201, body: '', headers: {} };
  });
});

afterEach(() => {
  push.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

describe('clés VAPID', () => {
  it('en fabrique une paire au premier démarrage', () => {
    expect(push.publicKey()).toMatch(/^[A-Za-z0-9_-]{80,}$/);
  });

  it('garde la même paire d’un démarrage à l’autre', () => {
    // Changer de clé invaliderait tous les abonnements existants : chacun
    // devrait réautoriser les notifications sans comprendre pourquoi.
    const again = new PushService(db);
    expect(again.publicKey()).toBe(push.publicKey());
  });

  it('en refait une plutôt que de tomber sur une valeur illisible', () => {
    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('{pas du json', 'vapid');
    expect(new PushService(db).publicKey()).toMatch(/^[A-Za-z0-9_-]{80,}$/);
  });
});

describe('abonnements', () => {
  it('enregistre un appareil', () => {
    push.subscribe('u_alice', sub('https://fcm.googleapis.com/fcm/send/a'), 'fr');
    expect(push.hasSubscription('u_alice')).toBe(true);
    expect(push.hasSubscription('u_bob')).toBe(false);
  });

  it('garde un abonnement par appareil', () => {
    // Téléphone et tablette : les deux doivent sonner.
    push.subscribe('u_alice', sub('https://fcm.googleapis.com/fcm/send/telephone'), 'fr');
    push.subscribe('u_alice', sub('https://fcm.googleapis.com/fcm/send/tablette'), 'fr');
    const count = db
      .prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?')
      .get('u_alice') as { n: number };
    expect(count.n).toBe(2);
  });

  it('remplace un abonnement renouvelé plutôt que de le doubler', () => {
    push.subscribe('u_alice', sub('https://fcm.googleapis.com/fcm/send/a'), 'fr');
    push.subscribe('u_alice', sub('https://fcm.googleapis.com/fcm/send/a'), 'nl');
    const row = db
      .prepare('SELECT COUNT(*) AS n, MAX(locale) AS locale FROM push_subscriptions WHERE user_id = ?')
      .get('u_alice') as { n: number; locale: string };
    expect(row.n).toBe(1);
    expect(row.locale).toBe('nl');
  });

  it('se désabonne', () => {
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    push.unsubscribe('u_alice', `${FCM}a`);
    expect(push.hasSubscription('u_alice')).toBe(false);
  });

  it('ne laisse personne couper l’appareil d’un autre', () => {
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    push.unsubscribe('u_bob', `${FCM}a`);
    expect(push.hasSubscription('u_alice')).toBe(true);
  });

  it('suit l’appareil quand un autre compte s’y connecte', () => {
    // Même navigateur, donc mêmes clés : c'est le même téléphone, passé d'un
    // compte invité à un compte retrouvé par e-mail.
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    expect(push.subscribe('u_bob', sub(`${FCM}a`), 'fr')).toBe(true);
    expect(countOf('u_alice')).toBe(0);
    expect(countOf('u_bob')).toBe(1);
  });

  it('n’y écrit plus au compte d’avant, même pour un rappel déjà promis', async () => {
    vi.useFakeTimers();
    const compose = () => ({ title: 't', body: 'b', url: '/' });
    push.subscribe('u_alice', sub(`${FCM}1`), 'fr');
    await push.notify('u_alice', compose);
    await push.notify('u_alice', compose, () => compose);
    expect(push.pendingReminders()).toBe(1);

    push.subscribe('u_bob', sub(`${FCM}1`), 'fr');
    sent.length = 0;
    await vi.advanceTimersByTimeAsync(PUSH_COOLDOWN_MS + 2 * REMINDER_TICK_MS);
    expect(await push.notify('u_alice', compose)).toBe(0);
    expect(sent).toEqual([]);
    expect(await push.notify('u_bob', compose)).toBe(1);
  });

  it('ne cède pas l’appareil à qui n’en a pas les clés', () => {
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    expect(push.subscribe('u_bob', sub(`${FCM}a`, { p256dh: 'autre', auth: 'autre' }), 'fr')).toBe(false);
    expect(countOf('u_alice')).toBe(1);
    expect(countOf('u_bob')).toBe(0);
  });

  it('borne les appareils d’un compte, en gardant les plus récents', () => {
    const total = MAX_SUBSCRIPTIONS_PER_USER + 3;
    push.subscribe('u_bob', sub(`${FCM}bob`), 'fr');
    for (let i = 0; i < total; i++) push.subscribe('u_alice', sub(`${FCM}${i}`), 'fr');
    const kept = db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id = ?').all('u_alice') as {
      endpoint: string;
    }[];
    expect(kept).toHaveLength(MAX_SUBSCRIPTIONS_PER_USER);
    expect(kept.map((r) => r.endpoint)).toContain(`${FCM}${total - 1}`);
    expect(kept.map((r) => r.endpoint)).not.toContain(`${FCM}0`);
    expect(countOf('u_bob')).toBe(1);
  });

  it('emporte les abonnements avec le compte supprimé', () => {
    push.subscribe('u_alice', sub('https://fcm.googleapis.com/fcm/send/a'), 'fr');
    db.prepare('DELETE FROM users WHERE id = ?').run('u_alice');
    expect(push.hasSubscription('u_alice')).toBe(false);
  });
});

describe('silence entre deux sonneries', () => {
  const compose = () => ({ title: 't', body: 'b', url: '/' });

  it('sans rappel, ne retient que les appareils sortis du silence', async () => {
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    db.prepare('UPDATE push_subscriptions SET notified_at = ?').run(Date.now());
    expect(await push.notify('u_alice', compose)).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('laisse passer une fois le silence écoulé', async () => {
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    db.prepare('UPDATE push_subscriptions SET notified_at = ?').run(Date.now() - PUSH_COOLDOWN_MS - 1_000);
    expect(await push.notify('u_alice', compose)).toBe(1);
    expect(await push.notify('u_alice', compose)).toBe(0);
  });

  it('garde l’abonnement après un échec passager, l’oublie quand il est mort', async () => {
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    vi.mocked(webpush.sendNotification).mockRejectedValueOnce(new Error('Socket timeout'));
    expect(await push.notify('u_alice', compose)).toBe(0);
    expect(push.hasSubscription('u_alice')).toBe(true);
    vi.mocked(webpush.sendNotification).mockRejectedValueOnce(Object.assign(new Error('Gone'), { statusCode: 410 }));
    expect(await push.notify('u_alice', compose)).toBe(0);
    expect(push.hasSubscription('u_alice')).toBe(false);
  });

  it('borne l’attente du service de push', async () => {
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    await push.notify('u_alice', compose);
    expect(sent[0].timeout).toBeGreaterThan(0);
    expect(sent[0].timeout).toBeLessThanOrEqual(15_000);
  });
});

describe('échec d’envoi', () => {
  const compose = () => ({ title: 't', body: 'b', url: '/' });
  const failWith = (statusCode: number, body = '') =>
    vi.mocked(webpush.sendNotification).mockRejectedValueOnce(Object.assign(new Error('refusé'), { statusCode, body }));

  it('laisse une ligne avec le statut et le service, jamais l’adresse', async () => {
    const journal = vi.spyOn(console, 'error').mockImplementation(() => {});
    push.subscribe('u_alice', sub(`${FCM}adresse-secrete`), 'fr');
    failWith(500);
    await push.notify('u_alice', compose);
    expect(journal).toHaveBeenCalledTimes(1);
    const line = String(journal.mock.calls[0]);
    expect(line).toContain('500');
    expect(line).toContain('fcm.googleapis.com');
    expect(line).not.toContain('adresse-secrete');
    expect(push.hasSubscription('u_alice')).toBe(true);
  });

  it('dit aussi ce qui n’a pas de statut', async () => {
    const journal = vi.spyOn(console, 'error').mockImplementation(() => {});
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    vi.mocked(webpush.sendNotification).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ECONNRESET' }));
    await push.notify('u_alice', compose);
    expect(String(journal.mock.calls[0])).toContain('ECONNRESET');
  });

  it('n’inonde pas le journal quand le service entier est en panne', async () => {
    const journal = vi.spyOn(console, 'error').mockImplementation(() => {});
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    for (let i = 0; i < 200; i++) {
      failWith(503);
      await push.notify('u_alice', compose);
    }
    expect(journal.mock.calls.length).toBeGreaterThan(5);
    expect(journal.mock.calls.length).toBeLessThan(50);
  });

  it.each([
    ['403 de Google', 403, 'the VAPID credentials in the authorization header do not correspond'],
    ['400 d’Apple', 400, '{"reason":"VapidPkHashMismatch"}'],
    ['401 de Mozilla', 401, '{"errno":109,"message":"VAPID public key mismatch"}'],
  ])('oublie l’abonnement fait avec une autre clé : %s', async (_name, status, body) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    failWith(status, body);
    await push.notify('u_alice', compose);
    expect(push.hasSubscription('u_alice')).toBe(false);
  });

  it('garde l’abonnement quand c’est notre signature qui est en cause', async () => {
    // Horloge décalée, adresse de contact refusée : tous les appareils
    // répondraient la même chose, et on viderait la table pour notre erreur.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
    failWith(403, '{"reason":"BadJwtToken"}');
    await push.notify('u_alice', compose);
    expect(push.hasSubscription('u_alice')).toBe(true);
  });
});

describe('rappel après le silence', () => {
  const compose = () => ({ title: 'maintenant', body: 'b', url: '/' });
  const later = () => () => ({ title: 'rappel', body: 'b', url: '/' });
  /** Ce qui a sonné ; le reste s'est ajouté sans bruit. */
  const titles = () => sent.filter((s) => !s.payload.silent).map((s) => s.payload.title);

  beforeEach(() => {
    vi.useFakeTimers();
    push.subscribe('u_alice', sub(`${FCM}a`), 'fr');
  });

  it('prévient à l’échéance celui dont l’appel est tombé dans le silence', async () => {
    await push.notify('u_alice', compose, later);
    expect(titles()).toEqual(['maintenant']);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await push.notify('u_alice', compose, later);
    expect(titles()).toEqual(['maintenant']);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(titles()).toEqual(['maintenant']);
    await vi.advanceTimersByTimeAsync(60_000 + 2 * REMINDER_TICK_MS);
    expect(titles()).toEqual(['maintenant', 'rappel']);
  });

  it('n’en envoie qu’un, quel que soit le nombre de tables qui attendent', async () => {
    await push.notify('u_alice', compose, later);
    for (let i = 0; i < 5; i++) await push.notify('u_alice', compose, later);
    expect(push.pendingReminders()).toBe(1);
    await vi.advanceTimersByTimeAsync(10 * PUSH_COOLDOWN_MS);
    expect(titles()).toEqual(['maintenant', 'rappel']);
    expect(push.pendingReminders()).toBe(0);
  });

  it('se tait si le joueur est repassé', async () => {
    await push.notify('u_alice', compose, later);
    await push.notify('u_alice', compose, later);
    push.cancelReminder('u_alice');
    await vi.advanceTimersByTimeAsync(2 * PUSH_COOLDOWN_MS);
    expect(titles()).toEqual(['maintenant']);
  });

  it('se tait si plus rien ne l’attend à l’échéance', async () => {
    await push.notify('u_alice', compose, later);
    await push.notify('u_alice', compose, () => null);
    await vi.advanceTimersByTimeAsync(2 * PUSH_COOLDOWN_MS);
    expect(titles()).toEqual(['maintenant']);
  });

  it('ne programme rien pour qui n’a pas d’appareil abonné', async () => {
    await push.notify('u_bob', compose, later);
    expect(push.pendingReminders()).toBe(0);
  });

  it('retente une fois un envoi qui a échoué en chemin', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(webpush.sendNotification).mockRejectedValueOnce(new Error('Socket timeout'));
    await push.notify('u_alice', compose, later);
    expect(push.pendingReminders()).toBe(1);
    await vi.advanceTimersByTimeAsync(PUSH_COOLDOWN_MS + 2 * REMINDER_TICK_MS);
    expect(titles()).toEqual(['rappel']);
  });

  it('ne double pas un envoi encore en cours', async () => {
    // Deux tables qui l'attendent au même instant : la seconde demande arrive
    // avant que le service de push n'ait répondu à la première.
    await Promise.all([push.notify('u_alice', compose, later), push.notify('u_alice', compose, later)]);
    expect(titles()).toEqual(['maintenant']);
  });

  it('tient des milliers de joueurs avec une seule minuterie, et étale les envois', async () => {
    const users = new UsersRepo(db);
    const total = REMINDERS_PER_TICK * 3;
    for (let i = 0; i < total; i++) {
      users.create(`u_${i}`, 'x', '⚡');
      push.subscribe(`u_${i}`, sub(`${FCM}${i}`), 'fr');
      db.prepare('UPDATE push_subscriptions SET notified_at = ? WHERE user_id = ?').run(Date.now(), `u_${i}`);
      await push.notify(`u_${i}`, compose, later);
    }
    expect(push.pendingReminders()).toBe(total);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(PUSH_COOLDOWN_MS + REMINDER_TICK_MS);
    expect(titles().length).toBeGreaterThan(0);
    expect(titles().length).toBeLessThanOrEqual(REMINDERS_PER_TICK * 2);
    await vi.advanceTimersByTimeAsync(5 * REMINDER_TICK_MS);
    expect(titles()).toHaveLength(total);
    // Plus rien à rappeler : la minuterie s'arrête.
    expect(vi.getTimerCount()).toBe(0);
    expect(MAX_REMINDERS).toBeGreaterThanOrEqual(10_000);
  });
});

describe('ce qui attend encore à l’échéance d’un rappel', () => {
  const io = new Server();
  let rooms: RoomManager;
  let room: Room;

  /** Une partie « chacun son heure », sans personne devant l'écran. */
  beforeEach(() => {
    rooms = new RoomManager(io, db);
    room = open('u_alice', 'u_bob');
  });
  afterEach(() => rooms.stop());

  function open(host: string, guest: string): Room {
    const table = rooms.create({ id: host, pseudo: host, avatar: '⚡' });
    table.apply({ type: 'ADD_PLAYER', player: { id: guest, pseudo: guest, avatar: '⚡' } });
    table.apply({ type: 'SET_PACE', playerId: host, pace: 'async' });
    table.apply({ type: 'START_GAME', playerId: host });
    for (const id of [host, guest]) table.apply({ type: 'SET_CONNECTED', playerId: id, connected: false });
    return table;
  }
  const awaitedOne = () => rooms.gamesOf('u_alice').some((g) => g.code === room.code && g.myTurn) ? 'u_alice' : 'u_bob';

  it('nomme la table qui attend, et ne dit rien à celui qu’on n’attend pas', () => {
    const awaited = awaitedOne();
    const message = stillAwaited(rooms, awaited)?.('fr');
    expect(message?.url).toContain(room.code);
    expect(stillAwaited(rooms, awaited === 'u_alice' ? 'u_bob' : 'u_alice')).toBeNull();
  });

  it('se tait si le joueur a la table sous les yeux, ou sa place en pause', () => {
    const playerId = awaitedOne();
    room.apply({ type: 'SET_CONNECTED', playerId, connected: true });
    expect(stillAwaited(rooms, playerId)).toBeNull();
    room.apply({ type: 'SET_CONNECTED', playerId, connected: false });
    expect(stillAwaited(rooms, playerId)).not.toBeNull();
    expect(room.apply({ type: 'SET_AWAY', playerId, away: true }).ok).toBe(true);
    expect(stillAwaited(rooms, playerId)).toBeNull();
  });

  it('se tait si la table a fermé entre-temps', () => {
    const playerId = awaitedOne();
    rooms.remove(room.code, 'fermée');
    expect(stillAwaited(rooms, playerId)).toBeNull();
    expect(stillAwaited(null, playerId)).toBeNull();
  });
});

/** Ce que les navigateurs fabriquent, et ce qu'aucun ne fabriquera jamais. */
const KNOWN = [
  'https://fcm.googleapis.com/fcm/send/abc:APA91b',
  'https://fcm.googleapis.com/wp/abc:APA91b',
  'https://jmt17.google.com/fcm/send/abc',
  'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
  'https://web.push.apple.com/QGuQyavXutnMH',
  'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAD%2bx%3d',
  'https://fcm.googleapis.com:443/fcm/send/abc',
];
const UNKNOWN = [
  'https://127.0.0.1/a',
  'https://127.0.0.1:8443/a',
  'https://[::1]/a',
  'https://169.254.169.254/latest',
  'https://10.0.0.4/a',
  'https://2130706433/a',
  'https://localhost/a',
  'https://exemple.be/a',
  'http://fcm.googleapis.com/fcm/send/abc',
  'https://fcm.googleapis.com:8443/fcm/send/abc',
  'https://quelqu-un:secret@fcm.googleapis.com/fcm/send/abc',
  'https://fcm.googleapis.com@127.0.0.1/a',
  'https://127.0.0.1#@fcm.googleapis.com/a',
  'https://127.0.0.1\\@fcm.googleapis.com/a',
  'https://fcm.googleapis.com.exemple.be/a',
  'https://mauvaisfcm.googleapis.com/a',
  'https://storage.googleapis.com/a',
  'https://pasnotify.windows.com/w/',
  'https://notify.windows.com.exemple.be/w/',
  'https://fauxpush.apple.com/a',
  'ftp://fcm.googleapis.com/a',
  'fcm.googleapis.com/fcm/send/abc',
  '',
];

describe('services de push reconnus', () => {
  it.each(KNOWN)('accepte %s', (endpoint) => {
    expect(pushServiceUrl(endpoint)).not.toBeNull();
    expect(push.subscribe('u_alice', sub(endpoint), 'fr')).toBe(true);
  });

  it.each(UNKNOWN)('refuse %s', (endpoint) => {
    expect(pushServiceUrl(endpoint)).toBeNull();
    expect(push.subscribe('u_alice', sub(endpoint), 'fr')).toBe(false);
    expect(countOf('u_alice')).toBe(0);
  });

  it('n’écrit pas aux adresses inconnues déjà enregistrées', async () => {
    // La base de production peut contenir des lignes d'avant ce contrôle.
    for (const [i, endpoint] of UNKNOWN.entries()) if (endpoint) insertRaw(`${endpoint}?${i}`);
    insertRaw(`${FCM}connu`);
    expect(await push.notify('u_alice', () => ({ title: 't', body: 'b', url: '/' }))).toBe(1);
    expect(sent.map((s) => s.endpoint)).toEqual([`${FCM}connu`]);
  });
});

describe('par l’API', () => {
  let http: HttpServer;
  let url: string;

  beforeEach(async () => {
    http = createServer(createApp(db, () => null, push));
    await new Promise<void>((resolve) => http.listen(0, resolve));
    url = `http://localhost:${(http.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((resolve) => void http.close(() => resolve())));

  const post = (path: string, userId: string, body: unknown) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${signToken(userId)}` },
      body: JSON.stringify(body),
    });

  it('n’enregistre qu’une adresse de service de push', async () => {
    const refused = await post('/api/push/subscribe', 'u_alice', {
      subscription: sub('https://127.0.0.1:8443/a'),
      locale: 'fr',
    });
    expect(refused.status).toBe(400);
    expect(countOf('u_alice')).toBe(0);

    const accepted = await post('/api/push/subscribe', 'u_alice', { subscription: sub(`${FCM}a`), locale: 'nl' });
    expect(accepted.status).toBe(200);
    expect(countOf('u_alice')).toBe(1);
  });

  it('répond « session expirée » au jeton d’un compte supprimé', async () => {
    const res = await post('/api/push/subscribe', 'u_parti', { subscription: sub(`${FCM}a`), locale: 'fr' });
    expect(res.status).toBe(401);
  });

  it('ne coupe que les appareils du compte qui le demande', async () => {
    await post('/api/push/subscribe', 'u_alice', { subscription: sub(`${FCM}a`), locale: 'fr' });
    await post('/api/push/unsubscribe', 'u_bob', { endpoint: `${FCM}a` });
    expect(countOf('u_alice')).toBe(1);
    await post('/api/push/unsubscribe', 'u_alice', { endpoint: `${FCM}a` });
    expect(countOf('u_alice')).toBe(0);
  });
});

describe('langue de la notification', () => {
  it('parle toutes les langues de l’application', () => {
    // Ajouter une langue au client sans l'ajouter ici laisserait partir ses
    // notifications en français : ce test est le rappel.
    expect([...PUSH_LOCALES].sort()).toEqual([...LOCALES].sort());
  });

  it('écrit à chaque appareil dans sa langue', async () => {
    push.subscribe('u_alice', sub(`${FCM}fr`), 'fr');
    push.subscribe('u_alice', sub(`${FCM}nl`), 'nl');
    push.subscribe('u_alice', sub(`${FCM}de`), 'de-BE');
    push.subscribe('u_alice', sub(`${FCM}xx`), 'xx');
    await push.notify('u_alice', (locale) => turnMessage(locale, 'ABCD', 3));
    const titles = Object.fromEntries(sent.map((s) => [s.endpoint.slice(FCM.length), s.payload.title]));
    expect(titles.fr).toContain('c’est à vous');
    expect(titles.nl).toContain('jij bent aan zet');
    expect(titles.de).toContain('du bist dran');
    // Une langue inconnue retombe sur la langue de référence.
    expect(titles.xx).toBe(titles.fr);
  });

  it.each([...LOCALES])('nomme la table et accorde le nombre d’adversaires — %s', (locale) => {
    const one = turnMessage(locale, 'ABCD', 1);
    const three = turnMessage(locale, 'ABCD', 3);
    const five = turnMessage(locale, 'ABCD', 5);
    for (const message of [one, three, five]) {
      expect(message.body).toContain('ABCD');
      expect(message.url).toBe('/table/ABCD');
      expect(message.body).not.toContain('undefined');
    }
    // En suédois, « motståndare » ne change pas au pluriel.
    if (locale !== 'sv') expect(one.body.replace('1', 'N')).not.toBe(three.body.replace('3', 'N'));
    expect(three.body).toContain('3');
    expect(five.body).toContain('5');
  });

  it('accorde le polonais et le tchèque au petit nombre et au grand', () => {
    expect(turnMessage('pl', 'ABCD', 3).body).toContain('3 przeciwnicy czekają');
    expect(turnMessage('pl', 'ABCD', 5).body).toContain('5 przeciwników czeka');
    expect(turnMessage('cs', 'ABCD', 3).body).toContain('3 soupeři čekají');
    expect(turnMessage('cs', 'ABCD', 5).body).toContain('5 soupeřů čeká');
  });
});
