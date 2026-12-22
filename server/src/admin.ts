import { lstatSync, rmSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import type { PublicUser, ReportReason } from '@zapzap/shared';
import type { Dossier } from './db/dossier';
import type { FiledReport } from './db/moderation.repo';
import { photoAddress } from './db/photos';
import type { UsersRepo } from './db/users.repo';
import { deleteAccount } from './deleteAccount';
import { describeError, log } from './log';
import { profileSchema } from './profile';
import type { PushService } from './push/push';
import type { RoomManager } from './rooms/RoomManager';

/**
 * Ce que l'éditeur fait des signalements, et comment il répond à qui lui écrit au
 * sujet de son compte. Depuis le serveur, et de nulle part ailleurs.
 *
 * Changer la base sous le jeu ne suffirait pas : les tables vivent en mémoire,
 * et leurs écrans garderaient la photo retirée. C'est donc le processus en cours
 * qui agit. On lui parle par une prise Unix, un fichier à côté de la base :
 * aucun port, aucune adresse, et pour l'ouvrir il faut déjà pouvoir lire la base
 * elle-même. `deploy/moderation.mjs` est l'autre bout ; le mode d'emploi est dans
 * deploy/DEPLOY.md.
 */

export interface AdminDeps {
  users: UsersRepo;
  rooms: Pick<RoomManager, 'profileChanged' | 'leaveOpenLobbies' | 'forgetPlayer'>;
  push: Pick<PushService, 'hasSubscription'>;
  publicUrl: string;
}

/** Une demande refusée : ce qu'il faut lire, sans pile. */
class Refusal extends Error {}

const HELP = `Commandes :
  signalements                 ce qui attend d'être traité, par joueur
  photo <joueur>               retire sa photo, et la même image chez tout autre compte
  pseudo <joueur> <nouveau>    remplace son pseudo, parties passées comprises
  classer <joueur>             marque ses signalements comme traités, sans rien changer
  ecarter <joueur> [jours]     plus de table ouverte à tous pendant ce temps (7 jours sinon) ;
                               il joue toujours sur code. Le refaire remplace la date
  reintegrer <joueur>          met fin à cette mesure tout de suite
  prevenir <compte>            lui envoie une notification quand un signalement arrive
  prevenir --personne          ne prévient plus personne
  compte <compte>              tout ce que la base garde de lui, pour lui répondre
  supprimer <compte>           efface son compte, définitivement ; rien ne s'efface
                               avant d'avoir retapé son identifiant après --confirmer
  aide                         ce rappel

<joueur> est l'identifiant que donne « signalements », par exemple u_5d0e….
<compte> est un identifiant, une adresse e-mail ou un pseudo.`;

const REASONS: Record<ReportReason, string> = { name: 'nom', photo: 'photo', behaviour: 'comportement' };
/** Au-delà, personne ne lit : on traite les premiers, puis on relance. */
const LISTED = 50;

const DAY_MS = 24 * 60 * 60_000;
/** Toujours une fin : personne ne pense à rouvrir ce qui est fermé sans date. */
const PAUSE_DAYS = 7;
const PAUSE_DAYS_MAX = 365;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count > 1 ? many : one}`;

/** Un pseudo, sans ce qui ferait bouger le terminal ou retournerait la ligne. */
const quoted = (text: string) =>
  `« ${text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)} »`;

const minute = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

function groupBy<T>(items: T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return [...groups.values()];
}

/** Un compte supprimé ne se distingue plus d'un autre : chacun compte pour un. */
const complainants = (reports: FiledReport[]) =>
  new Set(reports.map((report, i) => report.reporterId ?? i)).size;

const NO_DEVICE = 'aucun de ses appareils n’est abonné aux notifications : il ne recevra rien';

/** Qui est prévenu, et le sera-t-il vraiment ? */
function noticeState({ users, push }: AdminDeps): string {
  const editor = users.moderation.editor();
  if (!editor) return 'Personne n’est prévenu quand un signalement arrive : « prevenir <compte> ».';
  const who = `${quoted(users.get(editor)!.pseudo)} (${editor})`;
  return push.hasSubscription(editor)
    ? `Prévenu quand un signalement arrive : ${who}.`
    : `Désigné pour être prévenu : ${who}, mais ${NO_DEVICE}.`;
}

/** Ceux qui sont écartés en ce moment : une fois leurs signalements classés, rien d'autre ne les nomme. */
function pausedPlayers({ users }: AdminDeps): string[] {
  const players = users.moderation.paused();
  if (players.length === 0) return [];
  const lines = players.slice(0, LISTED).map(({ id, pseudo, until }) => `  ${quoted(pseudo)} (${id}) jusqu’au ${minute(until)}`);
  if (players.length > LISTED) lines.push(`  … et ${plural(players.length - LISTED, 'autre')}.`);
  return [`Écartés des tables ouvertes à tous :\n${lines.join('\n')}`];
}

function listReports({ users, publicUrl }: AdminDeps): string {
  const reports = users.moderation.listOpen();
  if (reports.length === 0) return 'Aucun signalement à traiter.';
  const players = groupBy(reports, (report) => report.reportedId).sort((a, b) => complainants(b) - complainants(a));

  const lines = [
    `${plural(players.length, 'joueur signalé', 'joueurs signalés')}, ${plural(reports.length, 'signalement')} à traiter.`,
  ];
  for (const about of players.slice(0, LISTED)) {
    const id = about[0]!.reportedId;
    const now = users.get(id)!;
    const photo = now.photo ? `photo ${publicUrl}${now.photo}` : 'sans photo';
    lines.push('', id, `  affiché aujourd’hui : ${quoted(now.pseudo)} ${now.avatar}, ${photo}`);
    const [settled, until] = [users.moderation.settledReports(id), users.moderation.pausedUntil(id)];
    const past = [
      ...(settled > 0 ? [`déjà ${plural(settled, 'signalement traité', 'signalements traités')} en trois mois`] : []),
      ...(until ? [`écarté des tables ouvertes à tous jusqu’au ${minute(until)}`] : []),
    ];
    if (past.length > 0) lines.push(`  ${past.join(', ')}`);
    for (const same of groupBy(about, (r) => `${r.reason} ${r.reason === 'photo' ? r.photo : r.pseudo}`)) {
      const { reason, pseudo, photo: hash } = same[0]!;
      const [shown, current] =
        reason === 'photo' ? [`${publicUrl}${photoAddress(hash)}`, now.photo === photoAddress(hash)] : [quoted(pseudo), now.pseudo === pseudo];
      const codes = [...new Set(same.map((r) => r.code))];
      lines.push(
        `  ${REASONS[reason].padEnd(12)} ${shown}${current ? '' : ' (changé depuis)'} — ${plural(complainants(same), 'joueur')}, ` +
          `${codes.length > 1 ? 'tables' : 'table'} ${codes.slice(0, 5).join(', ')}${codes.length > 5 ? '…' : ''}, ` +
          `dernier le ${minute(same[same.length - 1]!.at)}`,
      );
    }
  }
  if (players.length > LISTED) lines.push('', `… et ${plural(players.length - LISTED, 'autre joueur', 'autres joueurs')}.`);
  return lines.join('\n');
}

/** Le jeu ne montre à personne son identifiant : on cherche par ce qu'on connaît. `byName` : seul le pseudo l'a désigné. */
function findAccount(users: UsersRepo, asked: string): PublicUser & { byName: boolean } {
  const exact = users.get(asked) ?? users.getByEmail(asked.toLowerCase());
  if (exact) return { ...exact, byName: false };
  const namesakes = users.named(asked);
  if (namesakes.length === 0) throw new Refusal(`Aucun compte ${quoted(asked)}, ni identifiant, ni adresse, ni pseudo.`);
  if (namesakes.length > 1) {
    const listed = namesakes.slice(0, LISTED).map(({ id, seenAt }) => `  ${id}, vu le ${minute(seenAt)}`);
    throw new Refusal(`${namesakes.length} comptes s’appellent ${quoted(asked)}. Désignez-le par son identifiant :\n${listed.join('\n')}`);
  }
  return { ...users.get(namesakes[0]!.id)!, byName: true };
}

/** De quoi reconnaître le bon compte avant de répondre, ou de l'effacer. */
function identity(users: UsersRepo, account: ReturnType<typeof findAccount>, { account: known, games, tables }: Dossier): string {
  return [
    `${quoted(account.pseudo)} ${account.avatar}  ${account.id}`,
    ...(account.byName
      ? ['  Trouvé par son pseudo seulement : tout le monde peut prendre le même, ce n’est pas une preuve.']
      : []),
    `  ${account.email ? `adresse ${quoted(account.email)}` : 'invité, sans adresse e-mail'}`,
    `  créé le ${minute(+known.createdAt)}, vu le ${minute(+known.seenAt)}`,
    `  ${plural(games.length, 'partie finie', 'parties finies')}, ${plural(tables.length, 'table en cours', 'tables en cours')}`,
  ].join('\n');
}

/** Une ligne par chose gardée, sans rien d'un autre joueur ; les signalements reçus à part, pour l'éditeur seul. */
function describeAccount({ users, publicUrl }: AdminDeps, account: ReturnType<typeof findAccount>): string {
  const dossier = users.dossier(account.id)!;
  const { statistics: stats, openTablesClosedUntil: closed } = dossier;
  const on = (at: Date) => `le ${minute(+at)}`;
  const used = ({ until, usedAt }: { until: Date; usedAt: Date | null }) =>
    `bon jusqu’au ${minute(+until)}, ${usedAt ? `utilisé ${on(usedAt)}` : 'pas utilisé'}`;
  const facts: [string, string[]][] = [
    ['photo', account.photo ? [`${publicUrl}${account.photo}`] : []],
    [
      'statistiques',
      [
        `${plural(stats.gamesPlayed, 'partie')}, ${plural(stats.gamesWon, 'gagnée')}, ` +
          `${plural(stats.zapsCalled, 'ZapZap annoncé', 'ZapZap annoncés')}, ${plural(stats.zapsWon, 'réussi')}, meilleur tour ${stats.bestRound}`,
      ],
    ],
    ['table', dossier.tables.map(({ code, updatedAt, score }) => `${code}, ${on(updatedAt)}${score === null ? '' : `, ${plural(score, 'point')}`}`)],
    ['illisible', dossier.tablesSetAside.map(({ code, updatedAt }) => `table ${code}, ${on(updatedAt)}`)],
    [
      'navigateur',
      dossier.browsers.map(
        ({ until, heldUntil }) =>
          `rouvre son compte jusqu’au ${minute(+until)}${heldUntil ? `, entré par un code, en attente jusqu’au ${minute(+heldUntil)}` : ''}`,
      ),
    ],
    ['déconnecté', dossier.signedOutBrowsers.map(({ until }) => `un navigateur, retenu jusqu’au ${minute(+until)}`)],
    ['déconnexion', dossier.account.othersSignedOutAt ? [`de ses autres appareils, ${on(dossier.account.othersSignedOutAt)}`] : []],
    ['code', dossier.codes.map(used)],
    ['lien', dossier.signInLinks.map((link) => `vers ${quoted(link.email)}, ${used(link)}`)],
    [
      'notification',
      dossier.notifications.map(
        ({ service, language, since, lastSentAt }) =>
          `${service}, en ${language}, depuis ${on(since)}, dernière sonnerie ${lastSentAt ? on(lastSentAt) : 'jamais'}`,
      ),
    ],
    ['masqués', dossier.hiddenPlayers.length > 0 ? [plural(dossier.hiddenPlayers.length, 'joueur')] : []],
    ['a signalé', dossier.reportsSent.map(({ reason, code, at }) => `${REASONS[reason]}, table ${code}, ${on(at)}`)],
    ['écarté', closed && +closed > Date.now() ? [`jusqu’au ${minute(+closed)}`] : []],
    ['prévenu', dossier.toldOfReports ? ['quand un signalement arrive'] : []],
  ];
  const about = users.moderation.reportsAbout(account.id);
  const lines = (label: string, values: string[]) => values.map((value) => `  ${label.padEnd(13)} ${value}`);
  return [
    identity(users, account, dossier),
    ...facts.flatMap(([label, values]) => lines(label, values)),
    ...(dossier.games.length > 0 ? ['', 'Ses parties finies :'] : []),
    ...dossier.games.map(
      ({ code, playedAt, rank, players, score, openToAll }) =>
        `  ${minute(+playedAt)}  ${code}  ${rank === 1 ? '1er' : `${rank}e`} sur ${players}, ${plural(score, 'point')}${openToAll ? ', table ouverte à tous' : ''}`,
    ),
    ...(about.length > 0 ? ['', 'Pour vous seul, à ne pas lui transmettre : une date et une table disent souvent de qui vient un signalement.'] : []),
    ...lines(
      'signalé',
      about.map(
        ({ reason, pseudo, code, at, settled }) =>
          `${REASONS[reason]} ${quoted(pseudo)}, table ${code}, le ${minute(at)}, ${settled ? 'traité' : 'à traiter'}`,
      ),
    ),
  ].join('\n');
}

/**
 * Exécute une commande et rend ce qu'il faut afficher. Lève un `Refusal` si elle
 * ne peut pas aboutir, et rien n'a alors changé.
 */
export function runAdminCommand([command, id, ...rest]: string[], deps: AdminDeps): string {
  const { users, rooms, push } = deps;
  const player = (usage: string): string => {
    if (!id) throw new Refusal(`Il manque quelque chose : ${usage}`);
    if (!users.get(id)) throw new Refusal(`Aucun joueur ${quoted(id)}. Son identifiant est donné par « signalements ».`);
    return id;
  };
  const settled = (count: number) => `${plural(count, 'signalement marqué traité', 'signalements marqués traités')}.`;
  const done = (action: string, text: string): string => {
    log('info', 'moderation', { action, open: users.moderation.openReports() });
    return text;
  };

  switch (command) {
    case undefined:
    case 'aide':
      return HELP;

    case 'signalements':
      return [listReports(deps), ...pausedPlayers(deps), noticeState(deps)].join('\n\n');

    case 'photo': {
      const accounts = users.removePhotoOf(player('photo <joueur>'));
      if (accounts.length === 0) throw new Refusal('Ce joueur n’a pas de photo.');
      for (const account of accounts) rooms.profileChanged(users.get(account)!);
      const count = accounts.reduce((sum, account) => sum + users.moderation.close(account, 'photo'), 0);
      return done('photo', `Photo retirée, de ${plural(accounts.length, 'compte')}. ${settled(count)}`);
    }

    case 'pseudo': {
      const target = player('pseudo <joueur> <nouveau pseudo>');
      if (rest.length === 0) throw new Refusal('Il manque quelque chose : pseudo <joueur> <nouveau pseudo>');
      const parsed = profileSchema.shape.pseudo.safeParse(rest.join(' '));
      if (!parsed.success) throw new Refusal('Nouveau pseudo refusé : de 1 à 20 caractères visibles.');
      users.rename(target, parsed.data);
      rooms.profileChanged(users.get(target)!);
      const count = users.moderation.close(target, 'name');
      return done('pseudo', `Il s’appelle maintenant ${quoted(parsed.data)}. ${settled(count)}`);
    }

    case 'classer':
      return done('classer', settled(users.moderation.close(player('classer <joueur>'))));

    case 'ecarter': {
      const target = player('ecarter <joueur> [jours]');
      const days = rest.length === 0 ? PAUSE_DAYS : /^\d{1,3}$/.test(rest.join(' ')) ? Number(rest[0]) : 0;
      if (days < 1 || days > PAUSE_DAYS_MAX) throw new Refusal(`Durée refusée : un nombre entier de jours, de 1 à ${PAUSE_DAYS_MAX}.`);
      const until = Date.now() + days * DAY_MS;
      users.moderation.pause(target, until);
      const left = rooms.leaveOpenLobbies(target, until);
      const count = users.moderation.close(target, 'behaviour');
      return done(
        'ecarter',
        `${quoted(users.get(target)!.pseudo)} ne joue plus aux tables ouvertes à tous jusqu’au ${minute(until)} ; il joue toujours sur code, ` +
          `et finit ses parties commencées.${left > 0 ? ` Il vient de quitter ${plural(left, 'salon ouvert', 'salons ouverts')}.` : ''} ${settled(count)}`,
      );
    }

    case 'reintegrer': {
      const target = player('reintegrer <joueur>');
      if (users.moderation.pausedUntil(target) === null) throw new Refusal('Ce joueur n’est pas écarté.');
      users.moderation.unpause(target);
      return done('reintegrer', `${quoted(users.get(target)!.pseudo)} peut de nouveau jouer aux tables ouvertes à tous.`);
    }

    case 'prevenir': {
      const asked = [id, ...rest].join(' ').trim();
      if (!asked) throw new Refusal('Il manque quelque chose : prevenir <compte>, ou prevenir --personne');
      if (asked === '--personne') {
        users.moderation.setEditor(null);
        return done('prevenir', 'Plus personne n’est prévenu quand un signalement arrive.');
      }
      const account = findAccount(users, asked);
      users.moderation.setEditor(account.id);
      const waiting = users.moderation.openReports();
      return done(
        'prevenir',
        [
          `${quoted(account.pseudo)} (${account.id}) sera prévenu quand un signalement arrive, au plus une fois par heure.`,
          ...(push.hasSubscription(account.id)
            ? []
            : [`Attention, ${NO_DEVICE}. Il les active dans le jeu, depuis son profil ; rien à refaire ici ensuite.`]),
          ...(waiting > 0 ? [`${plural(waiting, 'signalement attend', 'signalements attendent')} déjà : « signalements ».`] : []),
        ].join('\n'),
      );
    }

    case 'compte': {
      const asked = [id, ...rest].join(' ').trim();
      if (!asked) throw new Refusal('Il manque quelque chose : compte <compte>');
      return done('compte', describeAccount(deps, findAccount(users, asked)));
    }

    case 'supprimer': {
      const words = [id ?? '', ...rest];
      const at = words.includes('--confirmer') ? words.lastIndexOf('--confirmer') : words.length;
      const asked = words.slice(0, at).join(' ').trim();
      const typed = words.slice(at + 1).join(' ');
      if (!asked) throw new Refusal('Il manque quelque chose : supprimer <compte>');
      const account = findAccount(users, asked);
      if (!typed) {
        throw new Refusal(
          [
            'Rien n’est supprimé. Il s’agirait de ce compte :',
            '',
            identity(users, account, users.dossier(account.id)!),
            '',
            'Est-ce bien lui qui le demande ? DEPLOY.md, « Répondre à un joueur », dit comment le savoir.',
            'C’est définitif. Pour le faire, reprenez la commande en y retapant son identifiant :',
            '  supprimer <compte> --confirmer <identifiant>',
          ].join('\n'),
        );
      }
      if (typed !== account.id) throw new Refusal(`Rien n’est supprimé : cet identifiant n’est pas celui de ${quoted(account.pseudo)}.`);
      const wasEditor = users.moderation.editor() === account.id;
      deleteAccount(users, rooms, account.id);
      return done(
        'supprimer',
        [
          `${quoted(account.pseudo)} (${account.id}) est supprimé. Il a quitté ses tables, et son nom celles des autres.`,
          'Les sauvegardes déjà faites peuvent encore le contenir ; en remettre une en service l’effacerait de nouveau.',
          ...(wasEditor ? [noticeState(deps)] : []),
        ].join('\n'),
      );
    }

    default:
      throw new Refusal(`Commande inconnue : ${quoted(command)}\n\n${HELP}`);
  }
}

/** Une demande tient en une ligne ; au-delà, ce n'en est pas une. */
const REQUEST_MAX = 4_096;
const REQUEST_TIMEOUT_MS = 5_000;

/** Une connexion, une ligne de JSON — les mots de la commande —, une réponse. */
function serve(client: Socket, run: (args: string[]) => string): void {
  let request = '';
  client.setEncoding('utf8').setTimeout(REQUEST_TIMEOUT_MS, () => client.destroy());
  client.on('error', () => client.destroy());
  client.on('data', (chunk: string) => {
    request += chunk;
    if (request.length > REQUEST_MAX) return client.destroy();
    if (!request.endsWith('\n')) return;
    let reply: { ok: boolean; text: string };
    try {
      const args: unknown = JSON.parse(request);
      if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) throw new Refusal(HELP);
      reply = { ok: true, text: run(args) };
    } catch (error) {
      if (!(error instanceof Refusal)) log('error', 'moderation.failed', describeError(error));
      reply = { ok: false, text: error instanceof Refusal ? error.message : 'La commande a échoué : voir le journal.' };
    }
    client.end(JSON.stringify(reply));
  });
}

/**
 * Ouvre la prise à côté de la base. Rend de quoi la fermer.
 *
 * Elle ne vaut pas une partie : si elle ne s'ouvre pas, on le dit au journal et
 * le jeu continue sans elle.
 */
export function openAdminDoor(dbPath: string, run: (args: string[]) => string): () => void {
  const path = join(dirname(dbPath), 'admin.sock');
  const unavailable = (error: unknown) => log('warn', 'admin.unavailable', describeError(error));
  const server = createServer((client) => serve(client, run));

  const listen = () => {
    // Fermée à tous les autres comptes dès sa création, et non juste après.
    const previous = process.umask(0o177);
    try {
      server.listen(path);
    } finally {
      process.umask(previous);
    }
  };

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EADDRINUSE') return unavailable(error);
    // Déjà là : à un autre serveur en marche, ou oubliée par un arrêt brutal ?
    const probe = connect(path);
    probe.once('connect', () => {
      probe.destroy();
      unavailable(new Error('un autre serveur en marche utilise cette base'));
    });
    probe.once('error', () => {
      try {
        if (!lstatSync(path).isSocket()) return unavailable(error);
        rmSync(path);
        listen();
      } catch (failure) {
        unavailable(failure);
      }
    });
  });
  listen();
  server.unref();
  return () => void server.close();
}
