import type { GamePace, Visibility, ZapVariants } from '@zapzap/shared';
import type { Messages } from './i18n';

/**
 * Les règles d'une table, en quelques mots.
 *
 * Le seuil, les suites, le rythme et la porte d'entrée sont toujours dits : ils
 * changent la façon de jouer. Le milieu des suites, les jokers et le rebond
 * n'apparaissent que lorsqu'ils s'écartent des règles de référence — la ligne
 * doit rester une ligne, et ce qui n'est pas dit est ce que tout le monde connaît.
 */
export function rulesSummary(
  t: Messages,
  table: { variants: ZapVariants; pace: GamePace; visibility: Visibility },
): string[] {
  const { variants, pace, visibility } = table;
  return [
    t.parcours.ruleZap(variants.zapThreshold),
    t.parcours.ruleRuns(variants.minRun, variants.sameSuitRuns),
    ...(variants.pickMiddle ? [t.parcours.ruleAnyCard] : []),
    ...(variants.jokers ? [t.parcours.ruleJokers] : []),
    ...(variants.rebound ? [] : [t.parcours.ruleNoRebound]),
    pace === 'async' ? t.lobby.async : t.lobby.live,
    visibility === 'public' ? t.lobby.everyone : t.lobby.onCode,
  ];
}
