import { beforeEach, expect, it } from 'vitest';
import { openDatabase, type Db } from '../src/db/db';
import { UsersRepo } from '../src/db/users.repo';
import { jpeg } from './helpers/jpeg';

/**
 * Le dossier d'un joueur : tout ce que la base garde de lui, et rien d'un autre.
 *
 * C'est la réponse à « que savez-vous de moi ? ». Une table ajoutée demain doit y
 * entrer, ou dire ici pourquoi elle n'y est pas.
 */

let db: Db;
let users: UsersRepo;
const AT = Date.UTC(2026, 11, 22, 20, 11);

/** Où le dossier range chaque table qui parle d'un joueur. */
const WHERE = {
  account_codes: 'codes',
  game_history: 'games',
  handoffs: 'browsers',
  hidden_players: 'hiddenPlayers',
  live_rooms: 'tables',
  live_rooms_aside: 'tablesSetAside',
  magic_links: 'signInLinks',
  open_table_pauses: 'openTablesClosedUntil',
  photos: 'photo',
  push_subscriptions: 'notifications',
  report_editor: 'toldOfReports',
  reports: 'reportsSent',
  signed_out_tickets: 'signedOutBrowsers',
  stats: 'statistics',
  users: 'account',
} as const;
/** Les clés du serveur : elles ne parlent de personne. */
const NOBODYS = ['settings'];

beforeEach(() => {
  db = openDatabase(':memory:');
  users = new UsersRepo(db);
  for (const [id, pseudo] of [['u_zoe', 'Zoé'], ['u_max', 'Maximilien']] as const) users.create(id, pseudo, '⚡');
  const run = (sql: string, ...values: unknown[]) => db.prepare(sql).run(...values);
  const state = (...ids: string[]) =>
    JSON.stringify({ players: ids.map((id) => ({ id, pseudo: 'Maximilien', totalScore: 41, hand: ['S5'] })) });
  for (const [id, mail] of [['u_zoe', 'zoe'], ['u_max', 'max']] as const) {
    users.attachEmail(id, `${mail}@exemple.test`);
    users.updatePhoto(id, jpeg(mail === 'zoe' ? 1 : 2));
    users.recordGameResult(id, true, 2, 1, 0);
    users.addHistoryEntry(id, {
      code: 'KRTL', playedAt: AT, playersCount: 2, myScore: 7, myRank: 1, won: true,
      standings: [{ pseudo: 'Zoé', avatar: '⚡', score: 7 }, { pseudo: 'Maximilien', avatar: '⚡', score: 104 }],
    });
    run('INSERT INTO account_codes VALUES (?, ?, ?, ?, 0, ?, NULL, ?)', `c_${mail}`, id, `PRE${mail}`, `secret-code-${mail}`, AT, `secret-preuve-${mail}`);
    run('INSERT INTO handoffs VALUES (?, ?, ?, NULL, NULL, ?)', `secret-billet-${mail}`, id, AT, AT);
    run('INSERT INTO signed_out_tickets VALUES (?, ?, ?)', `secret-retiré-${mail}`, id, AT);
    run('INSERT INTO magic_links VALUES (?, ?, ?, ?, NULL, NULL)', `secret-lien-${mail}`, id, `${mail}@exemple.test`, AT);
    run(
      'INSERT INTO push_subscriptions VALUES (?, ?, ?, ?, ?, ?, 0)',
      `https://push.exemple.test/secret-adresse-${mail}`, id, 'secret-cle', 'secret-auth', 'nl', AT,
    );
    users.moderation.pause(id, Date.now() + 1e6);
  }
  run('INSERT INTO live_rooms VALUES (?, ?, ?)', 'ENSM', state('u_zoe', 'u_max'), AT);
  run('INSERT INTO live_rooms VALUES (?, ?, ?)', 'SEUL', state('u_max'), AT);
  run('INSERT INTO live_rooms_aside VALUES (?, ?, ?, ?, ?)', 'ABIM', '{"u_zoe', AT, 'illisible', AT);
  users.moderation.hide('u_zoe', 'u_max', AT);
  users.moderation.setEditor('u_zoe', AT);
  for (const [from, about] of [['u_zoe', 'u_max'], ['u_max', 'u_zoe']] as const) {
    users.moderation.report({ reporterId: from, reportedId: about, pseudo: 'Maximilien', photo: '', code: from === 'u_zoe' ? 'KRTL' : 'DITE', reason: 'name' }, AT);
  }
});

it('range chaque table de la base quelque part', () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
  expect(tables.filter((name) => !NOBODYS.includes(name)).sort()).toEqual(Object.keys(WHERE).sort());
  const dossier = users.dossier('u_zoe')!;
  expect(Object.keys(dossier).sort()).toEqual(Object.values(WHERE).sort());
  for (const [table, key] of Object.entries(WHERE)) {
    const found = dossier[key];
    expect(Array.isArray(found) ? found.length : found, table).toBeTruthy();
  }
});

it('ne garde aucune colonne du compte pour lui', () => {
  const columns = db.prepare("SELECT name FROM pragma_table_info('users')").pluck().all() as string[];
  // `photo` est à part. `kept_token` ne dit rien : le numéro d'une clé.
  expect(columns.filter((name) => !['photo', 'kept_token'].includes(name))).toHaveLength(
    Object.keys(users.dossier('u_zoe')!.account).length,
  );
});

it('ne dit rien d’un autre, ni qui l’a signalé, ni rien qui ouvre une porte', () => {
  const text = JSON.stringify(users.dossier('u_zoe'));
  expect(text).not.toMatch(/u_max|Maximilien|max@|DITE|SEUL|S5/);
  expect(text).not.toMatch(/secret|PREzoe|c_zoe/);
  expect(text).toContain('push.exemple.test');
});

it('écrit ses dates en clair', () => {
  const { games, tables } = JSON.parse(JSON.stringify(users.dossier('u_zoe'))) as Record<string, unknown>;
  expect(games).toEqual([
    { code: 'KRTL', playedAt: '2026-12-22T20:11:00.000Z', players: 2, rank: 1, score: 7, won: true, openToAll: false },
  ]);
  expect(tables).toEqual([{ code: 'ENSM', updatedAt: '2026-12-22T20:11:00.000Z', score: 41 }]);
});

it('n’existe pas sans compte', () => {
  expect(users.dossier('u_personne')).toBeNull();
});
