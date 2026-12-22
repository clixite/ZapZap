import type { Player } from '@zapzap/shared';
import { locale, t } from './i18n';

/**
 * À total égal, la victoire est partagée : la phrase qui le dit, ou `null` quand
 * un seul l'emporte.
 *
 * Le rang vient du serveur, on ne le recalcule pas sur les scores : une partie
 * finie avant cette règle garde son vainqueur unique.
 *
 * `you` est celui qui lit. Sur la carte à partager il n'y a personne : elle part
 * chez des gens qui n'étaient pas à table.
 */
export function sharedWinLine(players: readonly Pick<Player, 'id' | 'pseudo' | 'finishRank'>[], you?: string): string | null {
  const winners = players.filter((p) => p.finishRank === 1);
  if (winners.length < 2) return null;
  const list = (names: string[]) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(names);
  const others = winners.filter((p) => p.id !== you).map((p) => p.pseudo);
  return others.length < winners.length ? t().gameOver.tiedWith(list(others)) : t().gameOver.tiedWinners(list(others));
}
