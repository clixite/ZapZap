/**
 * Un événement, une ligne de JSON.
 *
 * Le journal du conteneur est tout ce qu'on a quand ça casse, et on le lit avec
 * `docker logs … | grep`. Une trace d'erreur étalée sur vingt lignes ne se
 * filtre pas, ne se compte pas et se mélange à celle d'à côté.
 *
 * Aucune donnée personnelle n'y entre : ni pseudo, ni identifiant de joueur, ni
 * jeton, ni adresse. Ces journaux se copient-collent dans un ticket.
 */

type Level = 'info' | 'warn' | 'error';
type Fields = Record<string, string | number | boolean | null | undefined | string[]>;

export function log(level: Level, event: string, fields: Fields = {}): void {
  console[level](JSON.stringify({ t: new Date().toISOString(), level, event, ...fields }));
}

/**
 * Ce qu'on garde d'une exception : le motif et où elle est née.
 *
 * Un message d'erreur cite parfois ce qu'il a reçu — une adresse refusée par le
 * serveur de messagerie, un jeton mal formé. On masque ces formes-là plutôt que
 * de faire confiance à chaque bibliothèque.
 */
export function describeError(error: unknown): { message: string; stack?: string[] } {
  const clean = (text: string) =>
    text
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<adresse>')
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jeton>')
      .slice(0, 300);
  if (!(error instanceof Error)) return { message: clean(String(error)) };
  const stack = (error.stack ?? '')
    .split('\n')
    .filter((line) => /^\s*at /.test(line))
    .slice(0, 6)
    .map((line) => clean(line.trim()));
  return { message: clean(`${error.name}: ${error.message}`), stack };
}
