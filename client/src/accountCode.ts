import { create } from 'zustand';
import { codeState } from './api';
import { t } from './i18n';
import { say } from './store/narrator';

/**
 * Le code affiché ici a-t-il servi ?
 *
 * Il ouvre le compte à qui le recopie, et « donne-moi le code de ton profil » se
 * demande très bien autour d'une table. L'appareil qui l'a affiché s'en souvient
 * donc, demande ce qu'il devient, et le dit tant que le joueur ne l'a pas lu,
 * même si l'application a été fermée entre-temps.
 */

const KEY = 'zapzap.code';
const EVERY_MS = 5_000;

interface Shown {
  user: string;
  /** Le code affiché, tant qu'il peut encore servir. */
  id: string | null;
  /** Un code a servi, et le joueur ne l'a pas encore lu. */
  used: boolean;
}

/** Copie de travail : elle sert seule quand l'appareil refuse le stockage. */
let shown: Shown | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

export const useCodeWatch = create<{ live: string | null; used: boolean; dismiss: () => void }>(() => ({
  live: null,
  used: false,
  dismiss: () => keep(shown && { ...shown, used: false }),
}));

function stored(): Shown | null {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? 'null') as Shown | null) ?? shown;
  } catch {
    return shown;
  }
}

function keep(next: Shown | null): void {
  shown = next && (next.id || next.used) ? next : null;
  clearInterval(timer);
  if (shown?.id) timer = setInterval(() => void checkCode(), EVERY_MS);
  useCodeWatch.setState({ live: shown?.id ?? null, used: shown?.used ?? false });
  try {
    if (shown) localStorage.setItem(KEY, JSON.stringify(shown));
    else localStorage.removeItem(KEY);
  } catch {
    /* sans mémoire, on ne le saura que d'ici à la fermeture */
  }
}

/** Demander ce que devient le code affiché. */
export async function checkCode(): Promise<void> {
  const asked = shown;
  if (!asked?.id || document.visibilityState !== 'visible') return;
  const state = await codeState(asked.id);
  // Pas de réponse ne conclut rien ; et un autre code a pu s'afficher depuis.
  if (shown?.id !== asked.id || state === null || state === 'live') return;
  // Éteint par un autre onglet, qui en a affiché un plus récent : suivre celui-là.
  const latest = stored();
  const id = latest?.user === asked.user && latest.id !== asked.id ? latest.id : null;
  keep({ user: asked.user, id, used: shown.used || state === 'used' });
  if (state === 'used') say(t().accountCode.used);
}

/** Un code de plus n'efface pas l'avis du précédent : c'est le seul signe d'un compte pris. */
export function codeShown(user: string, id: string): void {
  keep({ user, id, used: shown?.user === user && shown.used });
}

/** À l'ouverture, compte reconnu : reprendre où l'on en était. */
export function followCode(user: string): void {
  const known = stored();
  if (!known) return;
  // Parti avec le compte d'avant : ce code n'était pas celui-ci.
  keep(known.user === user ? known : null);
  void checkCode();
}
