import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { runAdminCommand } from '../src/admin';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { PUSH_LOCALES } from '../src/push/messages';
import { PushService } from '../src/push/push';
import { startReportNotice } from '../src/push/reportNotice';

/** Un signalement arrive : l'éditeur l'apprend, lui seul, et sans qu'on lui dise qui ni quoi. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FCM = 'https://fcm.googleapis.com/fcm/send/';
let db: Db;
let users: UsersRepo;
let push: PushService;
let stop: () => void;
let sent: { to: string; payload: { title: string; body: string; url: string; table?: string } }[];
let answer: () => Promise<{ statusCode: number; body: string; headers: object }>;

const run = (...args: string[]) =>
  runAdminCommand(args, { users, rooms: { profileChanged: () => {}, leaveOpenLobbies: () => 0, forgetPlayer: () => {} }, push, publicUrl: 'https://jeu.test' });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const subscribe = (id: string, locale = 'fr') =>
  push.subscribe(`u_${id}`, { endpoint: `${FCM}${id}`, keys: { p256dh: 'p', auth: 'a' } }, locale);
let table = 0;
/** Alice signale Bob, à une nouvelle table à chaque fois. */
const report = () =>
  users.moderation.report({
    reporterId: 'u_alice', reportedId: 'u_bob', pseudo: 'Grossier', photo: '', code: `T${table++}`, reason: 'name',
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 22, 20, 0));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = openDatabase(':memory:');
  users = new UsersRepo(db);
  for (const name of ['alice', 'bob', 'editrice']) users.create(`u_${name}`, name, '⚡');
  push = new PushService(db);
  for (const name of ['alice', 'bob', 'editrice']) subscribe(name);
  sent = [];
  answer = async () => ({ statusCode: 201, body: '', headers: {} });
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async ({ endpoint }, payload) => {
    const reply = await answer();
    sent.push({ to: endpoint.slice(FCM.length), payload: JSON.parse(String(payload)) as (typeof sent)[number]['payload'] });
    return reply as Awaited<ReturnType<typeof webpush.sendNotification>>;
  });
  stop = startReportNotice(push, users.moderation);
});
afterEach(() => {
  stop();
  push.stop();
  db.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('un signalement arrive', () => {
  it('l’éditeur est prévenu dans la minute, et lui seul, sans nom ni détail', async () => {
    run('prevenir', 'u_editrice');
    await pass(5 * MINUTE);
    expect(sent).toEqual([]);
    report();
    await pass(MINUTE);
    expect(sent.map(({ to }) => to)).toEqual(['editrice']);
    expect(sent[0]!.payload).toMatchObject({ title: 'ZapZap', body: 'Un signalement à traiter', url: '/' });
    expect(JSON.stringify(sent)).not.toMatch(/Grossier|alice|bob|T\d|nom/i);
  });

  it('au plus une fois par heure ; celui qui arrive entre-temps est annoncé à la fin de l’heure', async () => {
    run('prevenir', 'u_editrice');
    for (let i = 0; i < 3; i++) {
      report();
      await pass(10 * MINUTE);
    }
    expect(sent).toHaveLength(1);
    await pass(31 * MINUTE);
    expect(sent).toHaveLength(2);
    // Plus rien de nouveau : on ne le harcèle pas avec ce qu'il sait déjà.
    await pass(5 * HOUR);
    expect(sent).toHaveLength(2);
  });

  it('le désigner à nouveau ne le fait pas sonner plus souvent', async () => {
    run('prevenir', 'u_editrice');
    report();
    await pass(16 * MINUTE);
    run('prevenir', 'u_editrice');
    report();
    await pass(30 * MINUTE);
    expect(sent).toHaveLength(1);
    await pass(16 * MINUTE);
    expect(sent).toHaveLength(2);
  });

  it('rien si ceux de l’heure ont été traités avant qu’elle ne finisse', async () => {
    run('prevenir', 'u_editrice');
    report();
    await pass(10 * MINUTE);
    report();
    users.moderation.close('u_bob');
    await pass(2 * HOUR);
    expect(sent).toHaveLength(1);
  });

  it('un appareil qui vient de sonner, un réseau en panne : il est prévenu ensuite', async () => {
    run('prevenir', 'u_editrice');
    await push.notify('u_editrice', () => ({ title: 'à vous', body: '', url: '/table/ABCD', table: 'ABCD' }));
    report();
    await pass(10 * MINUTE);
    expect(sent.map(({ payload }) => payload.title)).toEqual(['à vous']);
    answer = async () => Promise.reject(new Error('réseau'));
    await pass(10 * MINUTE);
    expect(sent).toHaveLength(1);
    answer = async () => ({ statusCode: 201, body: '', headers: {} });
    await pass(16 * MINUTE);
    expect(sent.map(({ payload }) => payload.body)).toEqual(['', 'Un signalement à traiter']);
  });

  it('un redémarrage ne fait ni oublier, ni répéter', async () => {
    run('prevenir', 'u_editrice');
    report();
    await pass(MINUTE);
    report();
    stop();
    push.stop();
    push = new PushService(db);
    stop = startReportNotice(push, users.moderation);
    await pass(30 * MINUTE);
    expect(sent).toHaveLength(1);
    await pass(31 * MINUTE);
    expect(sent).toHaveLength(2);
  });

  it('se dit dans la langue de l’appareil, les treize', async () => {
    const said = new Set<string>();
    for (const locale of PUSH_LOCALES) {
      subscribe('editrice', locale);
      run('prevenir', 'u_editrice');
      report();
      await pass(61 * MINUTE);
      said.add(sent.at(-1)!.payload.body);
    }
    expect(sent).toHaveLength(13);
    expect(said.size).toBe(13);
  });
});

describe('désigner l’éditeur', () => {
  const state = () => run('signalements').split('\n').at(-1);

  it('par son identifiant, son adresse ou son pseudo, et la liste dit qui', () => {
    expect(state()).toMatch(/^Personne n’est prévenu/);
    expect(run('prevenir', 'u_editrice')).toMatch(/« editrice » \(u_editrice\)/);
    expect(state()).toMatch(/« editrice » \(u_editrice\)/);
    users.attachEmail('u_alice', 'alice@exemple.test');
    run('prevenir', 'Alice@exemple.test');
    expect(state()).toContain('(u_alice)');
    run('prevenir', 'editrice');
    expect(state()).toContain('(u_editrice)');
    expect(run('prevenir', '--personne')).toMatch(/^Plus personne/);
    expect(state()).toMatch(/^Personne n’est prévenu/);
  });

  it('un pseudo porté par plusieurs ne désigne personne : la commande donne leurs identifiants', () => {
    run('prevenir', 'u_editrice');
    users.create('u_autre', 'alice', '🦊');
    expect(() => run('prevenir', 'alice')).toThrow(/2 comptes.*u_alice.*u_autre|2 comptes.*u_autre.*u_alice/s);
    expect(() => run('prevenir', 'inconnue')).toThrow('Aucun compte');
    expect(() => run('prevenir')).toThrow('prevenir <compte>');
    expect(state()).toContain('(u_editrice)');
  });

  it('dit sur-le-champ si aucun de ses appareils n’est abonné, et part dès qu’il l’est', async () => {
    db.prepare("DELETE FROM push_subscriptions WHERE user_id = 'u_editrice'").run();
    expect(run('prevenir', 'u_editrice')).toMatch(/aucun de ses appareils/);
    expect(state()).toMatch(/aucun de ses appareils/);
    report();
    await pass(5 * MINUTE);
    expect(sent).toEqual([]);
    subscribe('editrice');
    expect(run('prevenir', 'u_alice')).not.toMatch(/aucun de ses appareils/);
    expect(run('prevenir', 'u_editrice')).toMatch(/1 signalement attend déjà/);
  });

  it('un compte supprimé n’est plus prévenu, et rien n’en reste', async () => {
    run('prevenir', 'u_editrice');
    users.deleteAccount('u_editrice');
    expect(state()).toMatch(/^Personne n’est prévenu/);
    report();
    await pass(2 * HOUR);
    expect(sent).toEqual([]);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[];
    for (const name of tables) expect(JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())).not.toContain('u_editrice');
  });
});
