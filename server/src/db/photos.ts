import { createHash } from 'node:crypto';

/**
 * Les photos de profil : des octets d'un côté, une adresse de l'autre.
 *
 * L'adresse est l'empreinte du contenu. Elle change donc quand l'image change —
 * ce qui permet de la mettre en cache pour toujours — et ne dit rien du compte :
 * on ne peut ni la deviner, ni en déduire à qui elle appartient.
 */

const PREFIX = 'data:image/jpeg;base64,';
const MAX_LENGTH = 64_000;
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

/** Les octets d'un JPEG reçu en data URL, ou `null` si ce n'en est pas un. */
export function jpegFromDataUrl(value: unknown): Buffer | null {
  if (typeof value !== 'string' || !value.startsWith(PREFIX) || value.length > MAX_LENGTH) return null;
  const bytes = Buffer.from(value.slice(PREFIX.length), 'base64');
  // L'étiquette est écrite par l'expéditeur, la signature par l'encodeur : on
  // va servir ces octets sous notre nom, on regarde donc ce qu'ils sont.
  return bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE) ? bytes : null;
}

export function photoHash(jpeg: Buffer): string {
  return createHash('sha256').update(jpeg).digest('hex').slice(0, 32);
}

export function photoAddress(hash: string): string {
  return `/api/photo/${hash}.jpg`;
}

/** L'empreinte portée par le nom demandé, ou `null` si ce n'est pas un nom de photo. */
export function hashFromName(name: string): string | null {
  return /^([0-9a-f]{32})\.jpg$/.exec(name)?.[1] ?? null;
}
