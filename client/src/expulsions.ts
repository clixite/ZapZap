import type { ExpulsionNotice } from '@zapzap/shared';

/**
 * Les exclusions déjà lues sur cet appareil.
 *
 * Le serveur garde la table une semaine pour pouvoir dire ce qui s'est passé ;
 * une fois suffit. C'est du confort : sans stockage, l'annonce revient, voilà
 * tout.
 */
const KEY = 'zapzap.expulsions';

function seen(): string[] {
  try {
    const codes = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(codes) ? (codes as string[]) : [];
  } catch {
    return [];
  }
}

function remember(codes: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(codes));
  } catch {
    // stockage indisponible ou plein
  }
}

export function markExpulsionSeen(code: string): void {
  remember([...new Set([...seen(), code])]);
}

/** Celles qui restent à dire. Une table que le serveur a oubliée l'est ici aussi : son code resservira. */
export function unseenExpulsions(notices: ExpulsionNotice[]): ExpulsionNotice[] {
  const known = seen().filter((code) => notices.some((n) => n.code === code));
  remember(known);
  return notices.filter((n) => !known.includes(n.code));
}
