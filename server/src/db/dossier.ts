import type { ReportReason, UserStats } from '@zapzap/shared';
import type { Db } from './db';

/**
 * Tout ce que la base garde d'un joueur : la réponse à « que savez-vous de moi ? ».
 *
 * Il peut finir n'importe où, dans un e-mail ou sur un ordinateur partagé. Rien n'y
 * désigne donc quelqu'un d'autre, ni ceux qu'il a masqués, ni qui l'a signalé ; et
 * rien n'y ouvre quoi que ce soit : les empreintes et les clés restent ici, on dit
 * seulement qu'elles existent. Les signalements qui le visent n'y sont pas non
 * plus : une date et une table suffisent souvent à deviner leur auteur.
 */
export interface Dossier {
  account: {
    id: string;
    pseudo: string;
    avatar: string;
    email: string | null;
    guest: boolean;
    createdAt: Date;
    seenAt: Date;
    /** Son dernier « Déconnecter les autres appareils ». */
    othersSignedOutAt: Date | null;
  };
  statistics: UserStats;
  /** `openToAll` : jouée à une table ouverte à tous. Une partie d'avant ne le dit pas. */
  games: { code: string; playedAt: Date; players: number; rank: number; score: number; won: boolean; openToAll: boolean | null }[];
  tables: { code: string; updatedAt: Date; score: number | null }[];
  /** Celles qu'on n'a pas su relire. */
  tablesSetAside: { code: string; updatedAt: Date }[];
  /** Les navigateurs qui savent rouvrir son compte. `heldUntil` : voir auth/hold.ts. */
  browsers: { until: Date; heldUntil: Date | null }[];
  signedOutBrowsers: { until: Date }[];
  codes: { until: Date; usedAt: Date | null }[];
  signInLinks: { email: string; until: Date; usedAt: Date | null }[];
  notifications: { service: string; language: string; since: Date; lastSentAt: Date | null }[];
  hiddenPlayers: { since: Date }[];
  reportsSent: { reason: ReportReason; code: string; at: Date }[];
  openTablesClosedUntil: Date | null;
  /** C'est lui qu'on prévient quand un signalement arrive. */
  toldOfReports: boolean;
  /** L'image elle-même, en data URL. En dernier : elle est longue. */
  photo: string | null;
}

type Row = Record<string, string | number | null>;

const date = (at: unknown): Date => new Date(at as number);
/** Zéro ou rien : ce n'est jamais arrivé. */
const maybe = (at: unknown): Date | null => (at ? date(at) : null);

/** Ses points, si la partie enregistrée se laisse lire. */
function scoreIn(state: string, id: string): number | null {
  try {
    const { players } = JSON.parse(state) as { players: { id: string; totalScore: number }[] };
    return players.find((player) => player.id === id)?.totalScore ?? null;
  } catch {
    return null;
  }
}

export function dossierOf(db: Db, id: string, statistics: UserStats): Dossier | null {
  const all = (sql: string) => db.prepare(sql).all({ id }) as Row[];
  const [account] = all('SELECT * FROM users WHERE id = @id');
  if (!account) return null;
  const jpeg = db.prepare('SELECT jpeg FROM photos WHERE user_id = ?').pluck().get(id) as Buffer | undefined;

  return {
    account: {
      id,
      pseudo: account.pseudo as string,
      avatar: account.avatar as string,
      email: account.email as string | null,
      guest: account.is_guest === 1,
      createdAt: date(account.created_at),
      seenAt: date(account.seen_at),
      // Celle-ci est en secondes, comme l'heure des jetons.
      othersSignedOutAt: maybe((account.tokens_since as number) * 1000),
    },
    statistics,
    games: all('SELECT * FROM game_history WHERE user_id = @id ORDER BY played_at DESC').map((game) => ({
      code: game.code as string,
      playedAt: date(game.played_at),
      players: game.players_count as number,
      rank: game.my_rank as number,
      score: game.my_score as number,
      won: game.won === 1,
      openToAll: game.strangers === null ? null : game.strangers === 1,
    })),
    tables: all('SELECT * FROM live_rooms WHERE instr(state, @id) > 0 ORDER BY updated_at DESC').map((table) => ({
      code: table.code as string,
      updatedAt: date(table.updated_at),
      score: scoreIn(table.state as string, id),
    })),
    tablesSetAside: all('SELECT * FROM live_rooms_aside WHERE instr(state, @id) > 0 ORDER BY updated_at DESC').map(
      (table) => ({ code: table.code as string, updatedAt: date(table.updated_at) }),
    ),
    browsers: all('SELECT * FROM handoffs WHERE user_id = @id ORDER BY expires_at DESC').map((ticket) => ({
      until: date(ticket.expires_at),
      heldUntil: maybe(ticket.held_until),
    })),
    signedOutBrowsers: all('SELECT * FROM signed_out_tickets WHERE user_id = @id ORDER BY expires_at DESC').map(
      (ticket) => ({ until: date(ticket.expires_at) }),
    ),
    codes: all('SELECT * FROM account_codes WHERE user_id = @id ORDER BY expires_at DESC').map((code) => ({
      until: date(code.expires_at),
      usedAt: maybe(code.used_at),
    })),
    signInLinks: all(
      `SELECT * FROM magic_links WHERE user_id = @id OR email = (SELECT email FROM users WHERE id = @id)
       ORDER BY expires_at DESC`,
    ).map((link) => ({ email: link.email as string, until: date(link.expires_at), usedAt: maybe(link.used_at) })),
    notifications: all('SELECT * FROM push_subscriptions WHERE user_id = @id ORDER BY created_at DESC').map((device) => ({
      service: new URL(device.endpoint as string).hostname,
      language: device.locale as string,
      since: date(device.created_at),
      lastSentAt: maybe(device.notified_at),
    })),
    hiddenPlayers: all('SELECT hidden_at FROM hidden_players WHERE user_id = @id ORDER BY hidden_at DESC').map((row) => ({
      since: date(row.hidden_at),
    })),
    reportsSent: all('SELECT * FROM reports WHERE reporter_id = @id ORDER BY created_at DESC').map((report) => ({
      reason: report.reason as ReportReason,
      code: report.code as string,
      at: date(report.created_at),
    })),
    openTablesClosedUntil: maybe(all('SELECT until FROM open_table_pauses WHERE user_id = @id')[0]?.until),
    toldOfReports: all('SELECT 1 FROM report_editor WHERE user_id = @id').length > 0,
    photo: jpeg ? `data:image/jpeg;base64,${jpeg.toString('base64')}` : null,
  };
}
