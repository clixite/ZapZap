import { Link } from 'react-router-dom';
import { DEFAULT_VARIANTS, type GameView } from '@zapzap/shared';
import { useTitle } from '../hooks/useTitle';
import { useT } from '../i18n';
import { buttonClass } from '../components/Button';
import { rulesSummary } from '../tableRules';

/**
 * Les règles.
 *
 * Écrites dans l'ordre où on en a besoin quand on apprend : le but d'abord, le
 * tour ensuite, l'annonce — qui est le vrai sujet — en son milieu, et les
 * subtilités à la fin. Le tutoriel animé viendra s'y greffer : lire des règles
 * ne remplace pas voir une manche se jouer.
 *
 * Le texte lui-même vit dans les catalogues de traduction, pas ici. C'était le
 * dernier écran entièrement en français en dur : deux cents mots de prose qui
 * accueillaient en français un joueur qui avait choisi le néerlandais, sur
 * l'écran précisément fait pour celui qui ne connaît pas encore le jeu.
 *
 * Ouvertes depuis une table, elles disent les règles de **cette** table ; depuis
 * l'accueil, celles de référence, en prévenant qu'un hôte peut en changer.
 */
export function Rules({
  table,
  back,
}: {
  table?: Pick<GameView, 'variants' | 'pace' | 'visibility'>;
  /** Le retour fourni par l'écran qui ouvre les règles par-dessus lui. */
  back?: React.ReactNode;
}) {
  const t = useT();
  useTitle(back ? null : t.rules.title);
  const variants = table?.variants ?? DEFAULT_VARIANTS;

  return (
    <div className="zz-safe mx-auto flex w-full max-w-md flex-col gap-6 pb-8">
      {back}
      <header>
        {!back && (
          <Link to="/" className={buttonClass({ tone: 'quiet', className: '-ml-2' })}>
            {t.rules.back}
          </Link>
        )}
        <h1 className={`font-display text-3xl font-bold ${back ? '' : 'mt-3'}`}>{t.rules.title}</h1>
        <p className="mt-1 text-sm text-paper-300">{t.rules.subtitle}</p>
        <div className="mt-3 rounded-xl bg-storm-800 px-4 py-2.5 text-sm">
          {table ? (
            <>
              <p className="font-medium text-volt-300">{t.parcours.tableRules}</p>
              <p className="mt-0.5 text-paper-100">{rulesSummary(t, table).join(' · ')}</p>
              {variants.jokers && <p className="mt-1.5 text-paper-300">{t.parcours.jokerRule}</p>}
              {table.pace === 'async' && <p className="mt-1.5 text-paper-300">{t.lobby.asyncRule}</p>}
            </>
          ) : (
            <p className="text-paper-300">{t.parcours.defaultRules}</p>
          )}
        </div>
      </header>

      {t.rules.sections(variants).map((section) => (
        <section key={section.title} className="flex flex-col gap-2">
          <h2 className="font-display text-lg font-bold text-volt-300">{section.title}</h2>
          <Body lines={section.body} />
        </section>
      ))}
    </div>
  );
}

/**
 * Rend les lignes d'une section.
 *
 * Les puces d'une même section forment une seule liste — sinon un lecteur
 * d'écran annonce « liste de un élément » cinq fois d'affilée là où il devrait
 * annoncer « liste de cinq éléments ».
 */
function Body({ lines }: { lines: readonly string[] }) {
  const bullets = lines.filter((line) => line.startsWith('-'));
  const paragraphs = lines.filter((line) => !line.startsWith('-'));

  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed">
      {paragraphs.map((line) => (
        <p key={line} className={line.startsWith('~') ? 'text-paper-300' : line.startsWith('!') ? 'font-medium text-flash-300' : undefined}>
          <Inline text={strip(line)} />
        </p>
      ))}
      {bullets.length > 0 && (
        <ul className="list-disc pl-5">
          {bullets.map((line) => (
            <li key={line}>
              <Inline text={strip(line)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Retire la marque de tête, qui n'appartient pas au texte lu. */
function strip(line: string): string {
  return /^[~!-]/.test(line) ? line.slice(1) : line;
}

/** `**gras**` — la seule mise en forme dans le texte, et la seule dont il ait besoin. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
        part.startsWith('**') && part.endsWith('**') ? (
          <strong key={i}>{part.slice(2, -2)}</strong>
        ) : (
          part
        ),
      )}
    </>
  );
}
