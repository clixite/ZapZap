import { lstatSync, rmSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import type { ReportReason } from '@zapzap/shared';
import type { FiledReport } from './db/moderation.repo';
import { photoAddress } from './db/photos';
import type { UsersRepo } from './db/users.repo';
import { describeError, log } from './log';
import { profileSchema } from './profile';
import type { RoomManager } from './rooms/RoomManager';

/**
 * Ce que l'éditeur fait des signalements, depuis le serveur et de nulle part ailleurs.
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
  rooms: Pick<RoomManager, 'profileChanged'>;
  publicUrl: string;
}

/** Une demande refusée : ce qu'il faut lire, sans pile. */
class Refusal extends Error {}

const HELP = `Commandes :
  signalements                 ce qui attend d'être traité, par joueur
  photo <joueur>               retire sa photo, et la même image chez tout autre compte
  pseudo <joueur> <nouveau>    remplace son pseudo, parties passées comprises
  classer <joueur>             marque ses signalements comme traités, sans rien changer
  aide                         ce rappel

<joueur> est l'identifiant que donne « signalements », par exemple u_3fK9….`;

const REASONS: Record<ReportReason, string> = { name: 'nom', photo: 'photo', behaviour: 'comportement' };
/** Au-delà, personne ne lit : on traite les premiers, puis on relance. */
const LISTED = 50;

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

/**
 * Exécute une commande et rend ce qu'il faut afficher. Lève un `Refusal` si elle
 * ne peut pas aboutir, et rien n'a alors changé.
 */
export function runAdminCommand([command, id, ...rest]: string[], deps: AdminDeps): string {
  const { users, rooms } = deps;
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
      return listReports(deps);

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
