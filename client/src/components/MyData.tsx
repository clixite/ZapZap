import { useState } from 'react';
import { ApiFailure, fetchMyData } from '../api';
import { useHeldUntil } from '../hooks/useHeldUntil';
import { useT } from '../i18n';
import { errorText, type ErrorKey } from '../i18n/errors';
import { saveFile } from '../saveFile';
import { say } from '../store/narrator';
import { NotYet } from './NotYet';

/** « zapzap-2026-12-23.json », à la date d'ici. Sans le pseudo : un fichier téléchargé traîne. */
function dataFile(data: unknown): File {
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  return new File([JSON.stringify(data, null, 2)], `zapzap-${day}.json`, { type: 'application/json' });
}

/** « Télécharger mes données » : le joueur emporte ce que le serveur garde sur lui. */
export function MyData() {
  const t = useT();
  const held = useHeldUntil();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  /** Arrivé, mais pas encore remis : voir `saveFile`. */
  const [ready, setReady] = useState<File | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const file = ready ?? dataFile(await fetchMyData());
      const outcome = await saveFile(file, ready !== null);
      setReady(outcome === 'touch-again' ? file : null);
      // Le bouton change de sens sous le doigt : qui ne voit pas doit l'entendre.
      if (outcome === 'touch-again') say(t.myData.save);
      if (outcome === 'downloaded') {
        setSaved(file.name);
        say(t.myData.look(file.name));
      }
    } catch (cause) {
      setError(cause instanceof ApiFailure ? cause.code : 'INTERNAL');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-2 rounded-2xl bg-storm-800/70 p-4">
      <p id="my-data" className="text-sm text-paper-300">
        {t.myData.what}
      </p>
      <button
        type="button"
        aria-describedby={held === null ? 'my-data' : 'my-data my-data-wait'}
        disabled={busy || held !== null}
        onClick={() => void save()}
        className="rounded-xl bg-storm-700 px-3 py-3 font-display font-bold disabled:opacity-40"
      >
        {ready ? t.myData.save : t.myData.download}
      </button>
      {held !== null && <NotYet id="my-data-wait" until={held} />}
      {/* Rien ne dit à la page si le fichier est bien arrivé : au joueur de le voir, et de savoir quoi faire sinon. */}
      {saved && <p className="text-sm wrap-anywhere text-paper-100">{t.myData.look(saved)}</p>}
      {error && (
        <p role="alert" className="text-center text-sm text-danger">
          {errorText(error)}
        </p>
      )}
    </section>
  );
}
