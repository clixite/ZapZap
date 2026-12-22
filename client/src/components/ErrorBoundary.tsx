import { Component, type ReactNode } from 'react';
import { useT } from '../i18n';
import { IconBolt } from './icons';

interface Props {
  children: ReactNode;
  /** Où l'on est. En changer efface l'erreur : le retour arrière doit marcher. */
  place?: string;
  /** Repartir d'un état neuf. Fourni, on l'essaie une fois avant de déranger le joueur. */
  recover?: () => void;
}

/** Une seconde erreur dans ce délai : la reprise n'a rien réglé. */
const RELAPSE_MS = 30_000;

/**
 * Le filet sous les écrans.
 *
 * Sans lui, une seule exception de rendu vidait la page — en pleine partie, et
 * sans bouton pour recharger dans une application installée. Une erreur coûte
 * désormais l'écran où elle est née, et laisse toujours une sortie.
 */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };
  private recoveredAt = -Infinity;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch() {
    const { recover } = this.props;
    if (!recover || Date.now() - this.recoveredAt < RELAPSE_MS) return;
    this.recoveredAt = Date.now();
    recover();
    this.setState({ failed: false });
  }

  override componentDidUpdate(before: Props) {
    if (this.state.failed && before.place !== this.props.place) this.setState({ failed: false });
  }

  override render() {
    return this.state.failed ? <Crashed /> : this.props.children;
  }
}

function Crashed() {
  const t = useT();
  return (
    <main className="zz-safe mx-auto flex min-h-full w-full max-w-sm flex-col items-center justify-center gap-4 pb-10 text-center">
      <IconBolt size={36} className="text-volt-300" />
      <div role="alert" className="flex flex-col gap-2">
        <h1 className="font-display text-xl font-bold">{t.session.crashed}</h1>
        <p className="text-sm text-paper-300">{t.session.crashedDetail}</p>
      </div>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-2 min-h-11 w-full rounded-xl bg-volt-500 py-3 font-display text-base font-bold text-storm-950 transition-transform active:scale-[0.99]"
      >
        {t.session.reload}
      </button>
      {/* Un vrai chargement, pas une navigation : si l'erreur tient à cet écran, on en sort. */}
      <a href="/" className="flex min-h-11 items-center text-sm text-paper-300 underline underline-offset-4">
        {t.history.home}
      </a>
    </main>
  );
}
