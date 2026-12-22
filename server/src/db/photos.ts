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
/** Notre client envoie 96 px. La marge laisse passer un écran plus fin, pas une affiche. */
const MAX_SIDE = 256;

/**
 * Le plus grand côté annoncé par un JPEG, ou `null` s'il n'en annonce pas.
 *
 * Quelques kilo-octets peuvent déclarer 65 000 px de côté : c'est le téléphone
 * de chaque joueur de la table qui réserverait la mémoire pour les dessiner. Il
 * suffit de lire l'annonce, sans décoder l'image : on saute de segment en
 * segment jusqu'à celui qui la porte (SOF), toujours placé avant les données.
 */
function announcedSide(jpeg: Buffer): number | null {
  let at = 2;
  while (at + 9 <= jpeg.length) {
    if (jpeg[at] !== 0xff) return null;
    const marker = jpeg[at + 1]!;
    // C4, C8 et CC partagent la plage des SOF sans en être.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const [height, width] = [jpeg.readUInt16BE(at + 5), jpeg.readUInt16BE(at + 7)];
      return height > 0 && width > 0 ? Math.max(height, width) : null;
    }
    // Les données commencent, ou l'image finit : trop tard pour l'annoncer.
    if (marker === 0xda || marker === 0xd9) return null;
    const length = jpeg.readUInt16BE(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

/** Les octets d'un JPEG à taille de pastille reçu en data URL, ou `null` si ce n'en est pas un. */
export function jpegFromDataUrl(value: unknown): Buffer | null {
  if (typeof value !== 'string' || !value.startsWith(PREFIX) || value.length > MAX_LENGTH) return null;
  const bytes = Buffer.from(value.slice(PREFIX.length), 'base64');
  // L'étiquette est écrite par l'expéditeur, la signature par l'encodeur : on
  // va servir ces octets sous notre nom, on regarde donc ce qu'ils sont.
  if (!bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) return null;
  const side = announcedSide(bytes);
  return side !== null && side <= MAX_SIDE ? bytes : null;
}

export function photoHash(jpeg: Buffer): string {
  return createHash('sha256').update(jpeg).digest('hex').slice(0, 32);
}

export function photoAddress(hash: string): string {
  return `/api/photo/${hash}.jpg`;
}

/** L'empreinte d'une photo telle qu'un joueur la porte, ou `null` s'il n'en a pas. */
export function hashFromAddress(address: string | null | undefined): string | null {
  return address ? hashFromName(address.slice(address.lastIndexOf('/') + 1)) : null;
}

/** L'empreinte portée par le nom demandé, ou `null` si ce n'est pas un nom de photo. */
export function hashFromName(name: string): string | null {
  return /^([0-9a-f]{32})\.jpg$/.exec(name)?.[1] ?? null;
}
