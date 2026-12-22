import { useCallback, useEffect, useState } from 'react';
import type { Locale } from './i18n';

export const CODE_LENGTH = 4;

/**
 * Le code d'une table, retrouvé dans ce que le joueur tape ou colle.
 *
 * On ne colle presque jamais quatre lettres toutes nues : c'est le lien entier,
 * ou le message reçu avec sa phrase d'invitation. Le lien fait foi, puis le
 * dernier mot de quatre capitales, puis les lettres telles quelles.
 */
export function readCode(raw: string): string {
  const linked = raw.match(/\/(?:j|salon|table)\/([a-z]{4})(?![a-z])/i)?.[1];
  const word = raw.match(/\b[A-Z]{4}\b/g)?.at(-1);
  return (linked ?? word ?? raw)
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, CODE_LENGTH);
}

/**
 * Le lien à envoyer.
 *
 * Il porte la langue de celui qui invite : le robot de la messagerie, qui en
 * fabrique l'aperçu, n'a aucun autre moyen de la connaître.
 */
export function inviteUrl(origin: string, code: string, locale: Locale): string {
  return `${origin}/j/${code}${locale === 'fr' ? '' : `?l=${locale}`}`;
}

export type InviteStatus = 'open' | 'full' | 'started' | 'unknown';

/**
 * L'état d'une table avant d'y entrer. `null` tant qu'on ne sait pas — et si le
 * serveur ne répond pas, on ne sait pas : dans le doute on laisse entrer, c'est
 * lui qui refusera.
 */
export function useInviteStatus(code: string | undefined): { status: InviteStatus | null; recheck: () => void } {
  const [status, setStatus] = useState<InviteStatus | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!code) return;
    let alive = true;
    void fetch(`/api/invite/${encodeURIComponent(code)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { status?: InviteStatus } | null) => alive && setStatus(body?.status ?? null))
      .catch(() => alive && setStatus(null));
    return () => {
      alive = false;
    };
  }, [code, round]);

  return { status, recheck: useCallback(() => setRound((n) => n + 1), []) };
}
