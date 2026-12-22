/**
 * Les avatars qu'un joueur peut porter : la liste du jeu, et sa seule copie.
 *
 * Un avatar se montre à toute la table comme un pseudo, sans qu'on puisse le
 * signaler. Le serveur n'en accepte donc pas d'autres. En retirer un d'ici ne
 * casse rien : ceux qui le portent reviennent à l'avatar par défaut.
 */
export const AVATARS = ['⚡', '🌩️', '🔥', '❄️', '🌊', '🍀', '🎲', '🐙', '🦊', '🐺', '🦅', '🐉'] as const;

export const DEFAULT_AVATAR = AVATARS[0];

/** Certains claviers et systèmes laissent tomber la marque de présentation : c'est le même dessin. */
const bare = (avatar: string) => avatar.replaceAll('\uFE0F', '');
const KNOWN = new Map<string, string>(AVATARS.map((avatar) => [bare(avatar), avatar]));

/** Cet avatar, tel que le jeu l'écrit ; `null` s'il n'est pas du jeu. */
export function gameAvatar(raw: string): string | null {
  return KNOWN.get(bare(raw)) ?? null;
}

/** L'avatar à montrer pour un joueur, quoi que la base ait gardé d'autrefois. */
export function shownAvatar(stored: string): string {
  return gameAvatar(stored) ?? DEFAULT_AVATAR;
}
