import { isIos } from './install';

/** Le navigateur range le fichier où il veut, et ne dit jamais s'il y est arrivé. */
export function download(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  // Pas tout de suite : Safari lit le fichier après le clic.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** `touch-again` : le fichier est prêt, mais il faut un nouveau geste pour le remettre. */
export type Saved = 'shared' | 'cancelled' | 'touch-again' | 'downloaded';

/**
 * Remet un fichier au joueur.
 *
 * Sur un iPhone, par la feuille de partage : elle sait « Enregistrer dans
 * Fichiers », là où un téléchargement peut ne rien faire dans l'application
 * installée. Ailleurs, un téléchargement : la feuille d'un Mac n'enregistre pas.
 *
 * Safari n'ouvre cette feuille qu'aussitôt après un geste, et le réseau a pu
 * prendre trop longtemps. `lastTry` : ce geste vient d'être refait.
 */
export async function saveFile(file: File, lastTry: boolean): Promise<Saved> {
  if (isIos() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (error) {
      const { name } = error as Error;
      if (name === 'AbortError') return 'cancelled';
      if (name === 'NotAllowedError' && !lastTry) return 'touch-again';
    }
  }
  download(file);
  return 'downloaded';
}
