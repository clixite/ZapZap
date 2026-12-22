import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config';

/**
 * La base.
 *
 * SQLite en fichier : le jeu tient sur une seule machine, les écritures sont
 * rares (une partie terminée, un profil modifié) et les lectures triviales. Une
 * base serveur serait une pièce de plus à administrer pour aucun gain.
 */
export function openDatabase(path = config.dbPath): Database.Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);

  // WAL : les lectures ne bloquent plus les écritures. Sans lui, sauvegarder
  // une partie en cours fige les requêtes du reste de la table.
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id          TEXT PRIMARY KEY,
      pseudo      TEXT NOT NULL,
      avatar      TEXT NOT NULL,
      photo       TEXT,
      email       TEXT UNIQUE,
      is_guest    INTEGER NOT NULL DEFAULT 1,
      created_at  INTEGER NOT NULL,
      seen_at     INTEGER NOT NULL,
      /* « Déconnecter les autres appareils », voir auth/devices.ts. */
      tokens_since INTEGER NOT NULL DEFAULT 0,
      kept_token  TEXT
    );

    /*
     * Les photos de profil, à part des comptes.
     *
     * users.photo n'en garde que l'adresse : les octets ne sont relus que
     * quand un navigateur les demande, et non à chaque lecture d'un compte.
     * Une ligne par joueur, et non par image — deux joueurs peuvent avoir la
     * même, et le départ de l'un ne doit pas effacer celle de l'autre.
     */
    CREATE TABLE IF NOT EXISTS photos (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      hash    TEXT NOT NULL,
      jpeg    BLOB NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_photos_hash ON photos(hash);

    CREATE TABLE IF NOT EXISTS stats (
      user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      games_played INTEGER NOT NULL DEFAULT 0,
      games_won    INTEGER NOT NULL DEFAULT 0,
      zaps_called  INTEGER NOT NULL DEFAULT 0,
      zaps_won     INTEGER NOT NULL DEFAULT 0,
      best_round   INTEGER NOT NULL DEFAULT 0
    );

    /*
     * Liens magiques : connexion sans mot de passe, par e-mail.
     *
     * On ne stocke que le condensat du jeton — un vol de base ne donne aucun
     * lien utilisable — et une échéance courte : un lien magique est un geste,
     * pas un mot de passe de secours.
     */
    CREATE TABLE IF NOT EXISTS magic_links (
      token_hash TEXT PRIMARY KEY,
      /* Invité connecté au moment de la demande : celui qu'on promeut. */
      user_id    TEXT,
      email      TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at    INTEGER,
      /* Empreinte de la preuve de l'appareil qui l'a ouvert, voir auth/magicLink.ts. */
      proof_hash TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_magic_links_email ON magic_links(email);
    /* Pour le ménage horaire, voir housekeeping.ts. */
    CREATE INDEX IF NOT EXISTS idx_magic_links_expiry ON magic_links(expires_at);

    /*
     * De quoi rendre son compte à un navigateur au stockage vide, voir
     * auth/handoff.ts. L'empreinte seulement, comme pour les liens. held_until :
     * voir auth/hold.ts.
     *
     * used_at et proof_hash ne servent plus : ils restent pour que la version
     * précédente sache encore lire la table.
     */
    CREATE TABLE IF NOT EXISTS handoffs (
      ticket_hash TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at  INTEGER NOT NULL,
      used_at     INTEGER,
      proof_hash  TEXT,
      held_until  INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_handoffs_user ON handoffs(user_id);
    CREATE INDEX IF NOT EXISTS idx_handoffs_expiry ON handoffs(expires_at);

    /*
     * Les billets que le joueur a retirés à ses autres appareils.
     *
     * Ils n'ouvrent rien. Ils permettent seulement de dire à ce navigateur
     * pourquoi il n'a plus son compte, au lieu de lui proposer d'en créer un.
     */
    CREATE TABLE IF NOT EXISTS signed_out_tickets (
      ticket_hash TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at  INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_signed_out_tickets_user ON signed_out_tickets(user_id);
    CREATE INDEX IF NOT EXISTS idx_signed_out_tickets_expiry ON signed_out_tickets(expires_at);

    /*
     * Les codes à recopier d'un appareil à l'autre, voir auth/accountCode.ts.
     * Le début est en clair, c'est lui qu'on cherche ; le reste, une empreinte.
     */
    CREATE TABLE IF NOT EXISTS account_codes (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      prefix     TEXT NOT NULL,
      code_hash  TEXT NOT NULL,
      tries      INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      used_at    INTEGER,
      proof_hash TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_account_codes_user ON account_codes(user_id);
    CREATE INDEX IF NOT EXISTS idx_account_codes_prefix ON account_codes(prefix);
    CREATE INDEX IF NOT EXISTS idx_account_codes_expiry ON account_codes(expires_at);

    /*
     * Les parties en cours.
     *
     * Une partie asynchrone peut durer des jours : elle doit survivre à un
     * redémarrage du serveur. L'état est sérialisé tel quel — le moteur étant
     * déterministe et sans effet de bord, le relire suffit à reprendre.
     */
    CREATE TABLE IF NOT EXISTS live_rooms (
      code       TEXT PRIMARY KEY,
      state      TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    /*
     * Les parties qu'on n'a pas su relire, telles qu'elles étaient écrites.
     *
     * Elles ne sont ni reprises ni perdues : une fois la cause corrigée, les
     * recopier dans live_rooms suffit à les faire revenir au démarrage suivant.
     */
    CREATE TABLE IF NOT EXISTS live_rooms_aside (
      code       TEXT NOT NULL,
      state      TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      reason     TEXT NOT NULL,
      aside_at   INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_live_rooms_aside_at ON live_rooms_aside(aside_at);

    /*
     * Abonnements aux notifications, un par appareil.
     *
     * La clé est l'adresse d'envoi : c'est elle que le navigateur renouvelle, et
     * deux appareils du même joueur en ont deux différentes. On garde donc
     * plusieurs lignes par personne — quelqu'un qui joue sur son téléphone et
     * sa tablette doit être prévenu sur les deux.
     *
     * notified_at porte le silence : on ne réveille pas le même appareil deux
     * fois de suite parce que deux parties l'attendent.
     */
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint   TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      p256dh     TEXT NOT NULL,
      auth       TEXT NOT NULL,
      locale     TEXT NOT NULL DEFAULT 'fr',
      created_at INTEGER NOT NULL,
      notified_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

    /*
     * Qui ne veut plus lire le nom de qui. Voir moderation.repo.ts.
     *
     * Attachée aux deux comptes : le départ de l'un ou de l'autre l'efface.
     */
    CREATE TABLE IF NOT EXISTS hidden_players (
      user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hidden_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hidden_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, hidden_id)
    ) WITHOUT ROWID;

    CREATE INDEX IF NOT EXISTS idx_hidden_players_hidden ON hidden_players(hidden_id);

    /*
     * Les signalements, effacés au bout de trois mois (voir housekeeping.ts).
     *
     * Ils partent avec le compte signalé : il n'y a plus ni nom à changer ni
     * photo à retirer. Sans celui qui signale, ils restent, mais ne disent plus
     * de qui ils viennent — partir ne doit pas effacer ce qu'on a dénoncé.
     *
     * La contrainte d'unicité est ce qui écarte les doublons.
     */
    CREATE TABLE IF NOT EXISTS reports (
      reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      reported_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pseudo      TEXT NOT NULL,
      photo       TEXT NOT NULL,
      code        TEXT NOT NULL,
      reason      TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      handled_at  INTEGER,
      UNIQUE (reporter_id, reported_id, code, reason, pseudo, photo)
    );

    CREATE INDEX IF NOT EXISTS idx_reports_reported ON reports(reported_id);
    CREATE INDEX IF NOT EXISTS idx_reports_created ON reports(created_at);
    /* Seulement ceux qui attendent : leur nombre se lit sans parcourir les autres. */
    CREATE INDEX IF NOT EXISTS idx_reports_open ON reports(reported_id) WHERE handled_at IS NULL;

    /*
     * Qui prévenir d'un signalement : une ligne, ou aucune.
     *
     * Une table et non un réglage de plus dans settings : attachée au compte, la
     * ligne tombe avec lui, quel que soit ce qui le supprime.
     */
    CREATE TABLE IF NOT EXISTS report_editor (
      only_row    INTEGER PRIMARY KEY CHECK (only_row = 1),
      user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      /* Il connaît déjà les signalements arrivés avant cette date. */
      knows_until INTEGER NOT NULL,
      told_at     INTEGER NOT NULL DEFAULT 0
    );

    /*
     * Qui ne joue plus aux tables ouvertes à tous, et jusqu'à quand.
     *
     * Le compte, et lui seul : ni appareil, ni adresse. Passé la date, la ligne
     * ne compte plus et s'efface (voir housekeeping.ts).
     */
    CREATE TABLE IF NOT EXISTS open_table_pauses (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      until   INTEGER NOT NULL
    );

    /*
     * Réglages du serveur qui doivent survivre à un redémarrage.
     *
     * Une seule entrée pour l'instant : la paire de clés VAPID. Elle pourrait
     * vivre dans l'environnement, mais alors une installation neuve exigerait
     * de la générer à la main avant que les notifications ne fonctionnent — et
     * la changer invaliderait tous les abonnements existants. La base est
     * l'endroit où l'on garde ce qui doit rester stable sans être configuré.
     */
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  openHistory(db);
  // La version d'avant n'écrit pas cette colonne, et n'en a pas besoin.
  if (!columnsOf(db, 'magic_links').includes('proof_hash')) {
    db.exec('ALTER TABLE magic_links ADD COLUMN proof_hash TEXT');
  }
  // Vide pour tous : aucun appareil déjà entré n'attend quoi que ce soit.
  if (!columnsOf(db, 'handoffs').includes('held_until')) {
    db.exec('ALTER TABLE handoffs ADD COLUMN held_until INTEGER');
  }
  // Zéro pour tous : aucun jeton déjà distribué n'est retiré.
  if (!columnsOf(db, 'users').includes('tokens_since')) {
    db.exec('ALTER TABLE users ADD COLUMN tokens_since INTEGER NOT NULL DEFAULT 0');
  }
  if (!columnsOf(db, 'users').includes('kept_token')) {
    db.exec('ALTER TABLE users ADD COLUMN kept_token TEXT');
  }

  return db;
}

const columnsOf = (db: Db, table: string): string[] =>
  (db.pragma(`table_info(${table})`) as { name: string }[]).map((column) => column.name);

/**
 * L'historique : une ligne par joueur et par partie.
 *
 * Il était rangé par code de table. Or les codes se réutilisent — 130 321, et
 * chaque partie finie rend le sien : la seconde partie jouée sous un même code
 * effaçait la première, et le classement asseyait ensemble deux tablées qui ne
 * s'étaient jamais vues. Chaque partie a donc son identifiant ; le code reste,
 * pour l'affichage.
 *
 * `game_id` admet l'absence de valeur : la version précédente, si l'on doit y
 * revenir, écrit sans le connaître.
 *
 * `my_line` est la ligne du joueur dans `standings`, à partir de zéro. Le rang ne
 * la donne plus depuis que l'égalité se partage, et le pseudo change : sans elle,
 * supprimer un compte pourrait effacer le nom du voisin. Vide pour les parties
 * d'avant, dont les rangs étaient uniques. Elle ne sort pas du serveur.
 *
 * `strangers` : jouée à une table ouverte à tous. Vide pour les parties d'avant,
 * dont on ne le sait plus.
 */
const historyTable = (name: string) => `
  CREATE TABLE IF NOT EXISTS ${name} (
    code         TEXT NOT NULL,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    played_at    INTEGER NOT NULL,
    players_count INTEGER NOT NULL,
    my_score     INTEGER NOT NULL,
    my_rank      INTEGER NOT NULL,
    won          INTEGER NOT NULL,
    standings    TEXT NOT NULL,
    game_id      TEXT,
    my_line      INTEGER,
    strangers    INTEGER
  );`;

function openHistory(db: Db): void {
  db.exec(historyTable('game_history'));
  const columns = columnsOf(db, 'game_history');
  if (!columns.includes('game_id')) rebuildHistory(db);
  else {
    for (const added of ['my_line', 'strangers']) {
      if (!columns.includes(added)) db.exec(`ALTER TABLE game_history ADD COLUMN ${added} INTEGER`);
    }
  }

  /*
   * Les parties d'avant, et celles qu'une version précédente a écrites depuis.
   * Leurs lignes ont toutes la même heure de fin, à la milliseconde : avec le
   * code, elle désigne la partie. Rejouable : seules les lignes sans
   * identifiant sont touchées, et une ligne déjà là n'empêche pas de démarrer.
   */
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_game_history_game ON game_history(game_id, user_id);
    UPDATE OR IGNORE game_history SET game_id = code || '-' || played_at WHERE game_id IS NULL;
    CREATE INDEX IF NOT EXISTS idx_game_history_user ON game_history(user_id, played_at DESC);
    /*
     * Pour la version précédente seulement : son classement cherche par code, et
     * sans index il relit tout l'historique à chaque partie du joueur — un
     * retour arrière figerait le serveur. À retirer à la version suivante.
     */
    CREATE INDEX IF NOT EXISTS idx_game_history_code ON game_history(code);
  `);
}

/** SQLite ne sait pas retirer une clé primaire : on recopie, tout ou rien. */
function rebuildHistory(db: Db): void {
  // Sans vérification des comptes pendant la copie : une ligne orpheline est
  // un défaut d'hier, pas une raison de refuser de démarrer.
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      const kept = 'code, user_id, played_at, players_count, my_score, my_rank, won, standings';
      const before = db.prepare('SELECT COUNT(*) FROM game_history').pluck().get();
      db.exec(historyTable('game_history_next'));
      const { changes } = db.prepare(`INSERT INTO game_history_next (${kept}) SELECT ${kept} FROM game_history`).run();
      if (changes !== before) throw new Error(`historique : ${changes} lignes recopiées sur ${String(before)}`);
      db.exec('DROP TABLE game_history; ALTER TABLE game_history_next RENAME TO game_history;');
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

export type Db = Database.Database;
