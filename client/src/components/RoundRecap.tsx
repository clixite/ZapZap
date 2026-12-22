import { cardId, ELIMINATION_SCORE, handValue, isEliminated, type GameView } from '@zapzap/shared';
import { useT } from '../i18n';
import { recapRows, type ScoreAlert } from '../recap';
import { Avatar } from './Avatar';
import { CardFace, MiniCards } from './CardFace';

/**
 * L'abattage.
 *
 * Toute la tension d'une manche se résout ici, et il n'y a qu'une question à
 * laquelle l'écran doit répondre : **est-ce que l'annonce est passée ?** On la
 * traite en premier, en toutes lettres, avant le détail des mains — qui sert à
 * comprendre, pas à découvrir.
 *
 * Ensuite vient « et moi, j'en suis où ? » : les points de la manche, le
 * nouveau total, et ce qui reste avant cent. À six, sur le plus petit écran,
 * tout tient sans défiler — la table regarde la même chose au même moment.
 */

const ALERT_TONE: Record<Exclude<ScoreAlert, null>, string> = {
  near: 'text-flash-300',
  danger: 'text-danger',
  out: 'text-danger',
};

export interface RoundRecapProps {
  view: GameView;
  onNext: () => void;
  canAdvance: boolean;
  busy: boolean;
}

export function RoundRecap({ view, onNext, canAdvance, busy }: RoundRecapProps) {
  const t = useT();
  const round = view.round!;
  const call = round.zapCall;
  const caller = call ? view.players.find((p) => p.id === call.playerId) : null;
  const rows = recapRows(view);
  // De vraies cartes tant que la place le permet ; à cinq et six, la version de poche.
  const compact = rows.length > 4;
  const iCalled = call?.playerId === view.you;
  /*
   * Cette manche était-elle la dernière ?
   *
   * La partie s'arrête au premier joueur qui dépasse 100 : le bouton ne doit
   * alors pas promettre une manche suivante qui n'existera pas. On le lit sur
   * les scores plutôt que sur la phase, parce qu'à cet instant précis la table
   * est encore en décompte — c'est justement l'écran où on l'apprend.
   */
  const lastRound = view.players.some((p) => !p.forfeited && isEliminated(p.totalScore));

  return (
    <div
      className="zz-fade-up mx-auto flex min-h-full w-full max-w-lg flex-col gap-2 px-4"
      // Sous les deux repères des coins du tapis — le menu et mon score — quel
      // que soit l'encombrement de l'encoche.
      style={{ paddingTop: 'calc(max(0.25rem, env(safe-area-inset-top)) + 2.75rem)' }}
    >
      <header className="text-center">
        {call === null ? (
          <>
            <h2 className="font-display text-xl font-bold">{t.recap.stuck}</h2>
            <p className="mt-0.5 text-sm text-paper-300">{t.recap.stuckDetail}</p>
          </>
        ) : call.success ? (
          <>
            <h2 className="zz-zap font-display text-2xl font-bold text-success">
              {iCalled ? t.recap.youSucceeded : t.recap.success(caller?.pseudo ?? '…')}
            </h2>
            <p className="mt-0.5 text-sm text-paper-300">{t.recap.successDetail(call.value)}</p>
          </>
        ) : (
          <>
            <h2 className="zz-zap font-display text-2xl font-bold text-danger">
              {iCalled ? t.recap.youFailed : t.recap.failed(caller?.pseudo ?? '…')}
            </h2>
            <p className="mt-0.5 text-sm text-paper-300">
              {t.recap.beatenBy(call.beatenBy.length, caller?.pseudo ?? '…')}
            </p>
          </>
        )}
      </header>

      {/*
        Un vrai tableau : un lecteur d'écran nomme la colonne avant le chiffre,
        et deux nombres sans titre — « 12, 71 » — ne disent rien à personne.
      */}
      <table className="w-full border-separate border-spacing-y-1.5 text-left">
        <thead className="text-[11px] text-paper-300">
          <tr>
            <td />
            <th scope="col" className="w-12 text-right font-medium">
              {t.parcours.recapRound}
            </th>
            <th scope="col" className="w-20 pr-3 text-right font-medium">
              {t.parcours.recapTotal}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ player, hand, isCaller, beat, score, total, alert }) => {
            // Pas plus clair : le rouge du danger s'écrit dessus, et doit s'y lire.
            const tone = isCaller ? 'bg-storm-800' : beat ? 'bg-success/15' : 'bg-storm-800/40';
            return (
              <tr key={player.id}>
                <th scope="row" className={`max-w-0 rounded-l-xl py-1.5 pl-3 font-normal ${tone}`}>
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <Avatar emoji={player.avatar} photo={player.photo} size={22} />
                    <span className="min-w-0 truncate">{player.pseudo}</span>
                    {isCaller && <span className="shrink-0 text-xs text-flash-300">{t.recap.announces}</span>}
                    {beat && <span className="shrink-0 text-xs text-success">{t.recap.counters}</span>}
                  </span>
                  <span className="mt-1 flex min-h-5 items-center gap-2 text-xs whitespace-nowrap text-paper-300">
                    {hand.length === 0 ? (
                      t.recap.emptyHand
                    ) : compact ? (
                      <MiniCards cards={hand} size={13} />
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {hand.map((card) => (
                          <CardFace key={cardId(card)} card={card} width={28} />
                        ))}
                      </span>
                    )}
                    {/* La main ne se dit que là où elle ne se lit pas déjà dans les points marqués. */}
                    {score !== handValue(hand) && hand.length > 0 && <span>{t.recap.inHand(handValue(hand))}</span>}
                  </span>
                </th>
                <td
                  className={`w-12 text-right align-top font-display text-base font-bold tabular-nums ${tone} pt-1.5 ${
                    score > 0 ? 'text-paper-50' : 'text-success'
                  }`}
                >
                  +{score}
                </td>
                <td className={`w-20 rounded-r-xl pt-1.5 pr-3 text-right align-top ${tone}`}>
                  <span
                    className={`block font-display text-base font-bold tabular-nums ${alert ? ALERT_TONE[alert] : 'text-paper-50'}`}
                  >
                    {total}
                  </span>
                  {alert && (
                    <span className={`mt-1 block text-xs leading-5 font-medium whitespace-nowrap ${ALERT_TONE[alert]}`}>
                      {alert === 'out' ? t.table.eliminated : t.parcours.recapLeft(ELIMINATION_SCORE - total)}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/*
        Le bouton ne descend pas avec la liste : il est **toujours à l'écran**.
        À six joueurs, la feuille des mains abattues dépasse largement la
        hauteur du tapis, et il fallait faire défiler pour découvrir qu'il y
        avait quelque chose à toucher — la table entière attendait un joueur qui
        ne voyait pas le bouton.
      */}
      <div className="sticky bottom-0 z-20 -mx-4 mt-auto bg-gradient-to-t from-storm-900 via-storm-900 to-transparent px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={onNext}
          disabled={!canAdvance || busy}
          className="w-full rounded-xl bg-volt-500 py-3 font-display text-lg font-bold text-storm-950 transition-transform active:scale-[0.98] disabled:opacity-40"
        >
          {canAdvance ? (lastRound ? t.recap.seeResult : t.recap.next) : t.recap.waitingHost}
        </button>
      </div>
    </div>
  );
}
