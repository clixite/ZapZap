import type { RoundState } from '@zapzap/shared';

/**
 * Statistiques de session, accumulées manche après manche.
 *
 * Le journal d'une manche est remis à zéro à la suivante : ce qui doit
 * survivre à la partie — qui a annoncé, qui a réussi, la meilleure manche de
 * chacun — s'accumule donc ici, au fil des passages en décompte. Jamais
 * persisté : après un redémarrage serveur, une partie reprise repart avec des
 * compteurs vides, ce qui ampute au pire une ligne de statistiques annexes.
 */
export interface SessionStats {
  readonly zapStats: Record<string, { called: number; won: number }>;
  readonly bestRounds: Record<string, number>;
}

/** À appeler au passage en décompte — le seul moment où la manche est à la fois finie et lisible. */
export function addRoundStats({ zapStats, bestRounds }: SessionStats, { zapCall, roundScores }: RoundState): void {
  if (!zapCall) return;
  const caller = zapCall.playerId;
  const stat = (zapStats[caller] ??= { called: 0, won: 0 });
  stat.called += 1;
  if (!zapCall.success) return;
  stat.won += 1;
  if (!roundScores) return;
  // La « meilleure manche » d'un jeu où l'on fuit les points est celle où
  // l'on en prend le moins... mais 0 est banal. On garde donc le plus haut
  // score infligé aux autres par une annonce réussie.
  const inflicted = Object.entries(roundScores)
    .filter(([id]) => id !== caller)
    .reduce((sum, [, score]) => sum + score, 0);
  bestRounds[caller] = Math.max(bestRounds[caller] ?? 0, inflicted);
}
