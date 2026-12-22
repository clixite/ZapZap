import type { Tab } from '../sockets/contract';

/** Les onglets ouverts sur une table. Un joueur peut en avoir plusieurs, et n'est absent que sans aucun. */
export class Tabs {
  private byPlayer = new Map<string, Set<Tab>>();

  /** Combien de joueurs ont la table ouverte. */
  get size(): number {
    return this.byPlayer.size;
  }

  has(playerId: string): boolean {
    return this.byPlayer.has(playerId);
  }

  of(playerId: string): Iterable<Tab> {
    return this.byPlayer.get(playerId) ?? [];
  }

  [Symbol.iterator](): Iterator<[string, Iterable<Tab>]> {
    return this.byPlayer.entries();
  }

  add(playerId: string, tab: Tab): void {
    const tabs = this.byPlayer.get(playerId);
    if (tabs) tabs.add(tab);
    else this.byPlayer.set(playerId, new Set([tab]));
  }

  /** Rend vrai si c'était son dernier. */
  remove(playerId: string, tab: Tab): boolean {
    const tabs = this.byPlayer.get(playerId);
    if (!tabs) return false;
    tabs.delete(tab);
    return tabs.size === 0 && this.byPlayer.delete(playerId);
  }

  forget(playerId: string): void {
    this.byPlayer.delete(playerId);
  }

  clear(): void {
    this.byPlayer.clear();
  }
}
