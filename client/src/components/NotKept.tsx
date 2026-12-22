import { accountKept } from '../api';
import { useT } from '../i18n';

/**
 * « Ce compte ne sera pas gardé » — seulement quand c'est vrai.
 *
 * Un navigateur qui bloque les données de site laisse jouer sans rien laisser
 * paraître : le joueur découvrait la perte de son compte en revenant le lendemain.
 */
export function NotKept() {
  const t = useT();
  if (accountKept()) return null;
  return <p className="rounded-lg bg-storm-800 px-3 py-2 text-sm text-paper-300">{t.session.notKept}</p>;
}
