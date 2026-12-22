import { isBotId } from '@zapzap/shared';
import type { Room } from './Room';

/**
 * Une table qui accepte n'importe qui : publique, au salon, pas pleine — et où
 * quelqu'un est là, maintenant.
 *
 * Un siège gardé ne suffit pas. Un hôte coupé retrouve le sien, mais un inconnu
 * assis en face de lui n'a personne avec qui jouer ni pour lancer la partie ;
 * après un redémarrage, c'était le cas de toutes les tables à la fois.
 */
function isOpen({ state }: Room): boolean {
  return (
    state.visibility === 'public' &&
    state.phase === 'lobby' &&
    state.players.length < state.maxPlayers &&
    state.players.some((p) => p.connected && !isBotId(p.id))
  );
}

/**
 * Qui est assis où, et quelles tables sont ouvertes, sans relire tous les salons.
 *
 * Chaque joueur à l'accueil redemande les tables ouvertes toutes les cinq
 * secondes ; parcourir cinq mille salons à chaque fois occupait le processeur à
 * ne rien trouver.
 *
 * L'index ne suit pas les actions une à une — il faudrait en connaître la liste
 * et ne jamais l'oublier en en ajoutant une. Il compare ce qu'il savait d'un
 * salon à ce que son état dit maintenant : quelle que soit la façon dont un
 * joueur est entré ou sorti, un seul appel après le changement suffit, et un
 * appel de trop ne coûte rien.
 */
export class RoomIndex {
  private known = new Map<Room, { rank: number; humans: string[] }>();
  private byPlayer = new Map<string, Set<Room>>();
  private open = new Set<Room>();
  private nextRank = 0;

  /** Réaligne l'index sur l'état du salon, et l'y inscrit s'il est nouveau. */
  update(room: Room): void {
    let entry = this.known.get(room);
    if (!entry) this.known.set(room, (entry = { rank: this.nextRank++, humans: [] }));

    // Les robots portent le même nom à toutes les tables : les suivre ferait
    // une liste de tous les salons, que personne ne demande.
    const humans = room.state.players.map((p) => p.id).filter((id) => !isBotId(id));
    for (const id of entry.humans) if (!humans.includes(id)) this.unseat(id, room);
    for (const id of humans) {
      const rooms = this.byPlayer.get(id);
      if (rooms) rooms.add(room);
      else this.byPlayer.set(id, new Set([room]));
    }
    entry.humans = humans;

    if (isOpen(room)) this.open.add(room);
    else this.open.delete(room);
  }

  delete(room: Room): void {
    for (const id of this.known.get(room)?.humans ?? []) this.unseat(id, room);
    this.known.delete(room);
    this.open.delete(room);
  }

  clear(): void {
    this.known.clear();
    this.byPlayer.clear();
    this.open.clear();
  }

  /** Les tables d'un joueur, parties finies comprises, de la plus ancienne à la plus récente. */
  roomsOf(userId: string): Room[] {
    return this.oldestFirst(this.byPlayer.get(userId));
  }

  /** Les tables ouvertes à tous, de la plus ancienne à la plus récente. */
  openRooms(): Room[] {
    return this.oldestFirst(this.open);
  }

  /** Salons et places suivis — pour les tests. */
  size(): { rooms: number; seats: number } {
    let seats = 0;
    for (const rooms of this.byPlayer.values()) seats += rooms.size;
    return { rooms: this.known.size, seats };
  }

  private unseat(id: string, room: Room): void {
    const rooms = this.byPlayer.get(id);
    rooms?.delete(room);
    if (rooms?.size === 0) this.byPlayer.delete(id);
  }

  /**
   * Les ensembles rendent les tables dans l'ordre où l'on s'y est assis, ou
   * dans celui où elles se sont ouvertes. Ce qu'on veut est l'ordre de leur
   * création : c'est lui qui désigne « la » table d'un joueur assis à plusieurs.
   */
  private oldestFirst(rooms: Iterable<Room> = []): Room[] {
    return [...rooms].sort((a, b) => this.known.get(a)!.rank - this.known.get(b)!.rank);
  }
}
