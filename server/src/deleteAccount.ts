import type { UsersRepo } from './db/users.repo';
import type { RoomManager } from './rooms/RoomManager';

/**
 * Supprimer un compte, que le joueur l'ait fait dans l'application ou demandé à
 * l'éditeur. Un seul chemin : ce qu'on ajoute à l'un ne peut pas manquer à l'autre.
 *
 * La base d'abord : s'il lui arrive d'échouer, il n'a encore quitté aucune table.
 */
export function deleteAccount(users: UsersRepo, rooms: Pick<RoomManager, 'forgetPlayer'> | null | undefined, id: string): void {
  users.deleteAccount(id);
  rooms?.forgetPlayer(id);
}
