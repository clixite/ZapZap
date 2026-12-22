import { cardId, type Card } from '@zapzap/shared';
import { useModal } from '../hooks/useModal';
import { useT } from '../i18n';
import { CardFace, describeCard } from './CardFace';
import { spreadLayout, type FeltLayout } from './tableLayout';

/**
 * Une suite dépliée, pour y choisir une carte.
 *
 * Sur un téléphone, cinq cartes entre le talon et le bord ne laissent qu'une
 * vingtaine de pixels chacune : on ramassait la voisine. Elles prennent ici
 * toute la largeur du tapis.
 *
 * Le tapis, et lui seul : la main reste visible en dessous, puisque c'est elle
 * qui dit quelle carte prendre. Pas de `aria-modal` pour la même raison — un
 * lecteur d'écran doit pouvoir aller la relire avant de choisir.
 */
export function RunSpread({
  layout,
  cards,
  touched,
  onTake,
  onClose,
}: {
  layout: FeltLayout;
  cards: readonly Card[];
  /** La carte qu'on visait en dépliant : le clavier repart d'elle. */
  touched: string;
  onTake: (id: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const panel = useModal<HTMLDivElement>(onClose);
  const { cardW, perRow, gap, titleH } = spreadLayout(layout, cards.length);

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={t.felt.pickOne}
      className="absolute inset-0 z-30 flex flex-col items-center justify-center outline-none"
    >
      {/* Toucher à côté replie la suite, sans rien prendre. */}
      <button type="button" className="absolute inset-0 bg-storm-950/80" aria-label={t.passed.close} onClick={onClose} />
      <p
        className="pointer-events-none relative flex items-center text-center text-sm font-medium text-paper-50"
        style={{ height: titleH }}
      >
        {t.felt.pickOne}
      </p>
      <div
        className="zz-fade-up pointer-events-none relative flex flex-wrap justify-center"
        style={{ gap, width: perRow * cardW + (perRow - 1) * gap }}
      >
        {cards.map((card) => {
          const id = cardId(card);
          return (
            // `data-fly` : prise ici, c'est d'ici qu'elle part vers la main.
            <span key={id} data-fly={id} className="pointer-events-auto block">
              <CardFace
                card={card}
                width={cardW}
                onClick={() => onTake(id)}
                label={t.spoken.take(describeCard(card))}
                autofocus={id === touched}
              />
            </span>
          );
        })}
      </div>
    </div>
  );
}
