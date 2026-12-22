import { describe, expect, it } from 'vitest';
import {
  CARD_RATIO,
  CORNER_H,
  CORNER_W,
  FELT_MAX_W,
  STATUS_H,
  STACK_LIFT,
  TOUCH,
  computeLayout,
  discardFan,
  handLayout,
  spreadLayout,
  stockRect,
  tableFrame,
  type DiscardFan,
} from '../src/components/tableLayout';

/**
 * La géométrie du tapis, verrouillée.
 *
 * On balaie toutes les tailles d'écran plausibles plutôt que de vérifier trois
 * cas choisis : un chevauchement n'apparaît jamais sur le téléphone qu'on a
 * sous la main, il apparaît à six joueurs sur le plus petit écran du marché.
 */

/** Des plus petits téléphones encore en service aux plus grandes tablettes. */
const WIDTHS = [320, 360, 375, 390, 414, 428, 480, 600, 640, 768, 820, 960, 1024];
const HEIGHTS = [480, 560, 640, 700, 780, 844, 926, 1000, 1180];
const OPPONENTS = [1, 2, 3, 4, 5];
/*
 * Ce que l'encoche mange en haut.
 *
 * `0` pour un écran sans encoche ou un navigateur classique ; `47` et `59`
 * sont les valeurs réelles de l'île dynamique d'un iPhone récent en mode
 * installé, qui est **le** mode qu'on vient de promouvoir. Balayer sans elles,
 * c'était vérifier une géométrie que plus personne n'utilise en plein écran.
 */
const INSETS = [0, 47, 59];

function everyCase(check: (w: number, h: number, opp: number, inset: number) => void): void {
  for (const w of WIDTHS) {
    for (const h of HEIGHTS) {
      for (const opp of OPPONENTS) {
        for (const inset of INSETS) check(w, h, opp, inset);
      }
    }
  }
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
const apart = (a: Box, b: Box) =>
  a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
const seatBoxes = (layout: ReturnType<typeof computeLayout>): Box[] =>
  layout.seats.map(({ x, y }) => ({
    left: x - layout.seatW / 2,
    right: x + layout.seatW / 2,
    top: y - layout.seatH / 2,
    bottom: y + layout.seatH / 2,
  }));

describe('sièges', () => {
  it('en place un par adversaire', () => {
    everyCase((w, h, opp, inset) => {
      expect(computeLayout(w, h, opp, inset).seats).toHaveLength(opp);
    });
  });

  it('ne sort jamais du tapis', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      for (const seat of layout.seats) {
        expect(seat.x - layout.seatW / 2).toBeGreaterThanOrEqual(-1);
        expect(seat.x + layout.seatW / 2).toBeLessThanOrEqual(w + 1);
        expect(seat.y - layout.seatH / 2).toBeGreaterThanOrEqual(-1);
        expect(seat.y + layout.seatH / 2).toBeLessThanOrEqual(h + 1);
      }
    });
  });

  it('ne passe jamais sous l’encoche', () => {
    /*
     * L'assertion qui manquait, et qui laissait le défaut passer.
     *
     * « Ne sort jamais du tapis » bornait les sièges à `y >= 0` — le bord
     * *physique* de l'écran. Or depuis `viewport-fit=cover`, le haut du tapis
     * passe **sous** l'horloge et l'île dynamique : un siège à `y = 10` est
     * dans le tapis et pourtant invisible, sa pastille de cartes coupée. Le
     * bord utile n'est pas zéro, c'est l'encoche.
     */
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      for (const seat of layout.seats) {
        expect(seat.y - layout.seatH / 2).toBeGreaterThanOrEqual(inset - 1);
      }
    });
  });

  it('ne passe jamais sous les boutons de coin', () => {
    // La sortie de table vit en haut à gauche, les réactions en haut à droite :
    // un siège qui passe dessous devient à moitié cliquable. Soit il les
    // contourne en largeur, soit toute la rangée descend dessous.
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      for (const seat of layout.seats) {
        const left = seat.x - layout.seatW / 2;
        const right = seat.x + layout.seatW / 2;
        const top = seat.y - layout.seatH / 2;
        const clearsHorizontally = left >= CORNER_W - 1 && right <= w - CORNER_W + 1;
        const clearsVertically = top >= CORNER_H - 1;
        expect(clearsHorizontally || clearsVertically).toBe(true);
      }
    });
  });

  it('descend la rangée seulement quand elle ne peut pas contourner', () => {
    // Écran large, deux adversaires : la place ne manque pas, on contourne.
    expect(computeLayout(414, 840, 2).seatsBelowCorners).toBe(false);
    // Petit écran, cinq adversaires : contourner donnerait 39 px par siège.
    expect(computeLayout(320, 640, 5).seatsBelowCorners).toBe(true);
  });

  it('ne fait jamais chevaucher deux voisins', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      const boxes = seatBoxes(layout);
      for (let i = 1; i < boxes.length; i++) expect(apart(boxes[i - 1], boxes[i])).toBe(true);
    });
  });

  it('les range de gauche à droite', () => {
    everyCase((w, h, opp, inset) => {
      const xs = computeLayout(w, h, opp, inset).seats.map((s) => s.x);
      expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    });
  });

  it('cache le pseudo plutôt que de le tronquer quand c’est serré', () => {
    // À six joueurs sur un écran de 320 px, un pseudo tiendrait sur deux
    // lettres : mieux vaut l'avatar seul, le nom reste lisible au tour du joueur.
    expect(computeLayout(320, 640, 5).showName).toBe(false);
    expect(computeLayout(414, 840, 2).showName).toBe(true);
  });

  it('garde des avatars de taille tactile', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      expect(layout.avatar).toBeGreaterThanOrEqual(30);
      expect(layout.avatar).toBeLessThanOrEqual(52);
    });
  });
});

describe('centre : pioche et défausse', () => {
  it('les pose côte à côte, sans chevauchement', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      const gap = layout.discard.x - layout.stock.x;
      expect(gap).toBeGreaterThanOrEqual(layout.cardW);
    });
  });

  it('les garde dans le tapis', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      for (const pile of [layout.stock, layout.discard]) {
        expect(pile.x - layout.cardW / 2).toBeGreaterThanOrEqual(-1);
        expect(pile.x + layout.cardW / 2).toBeLessThanOrEqual(w + 1);
      }
    });
  });

  it('les centre symétriquement', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      const middle = (layout.stock.x + layout.discard.x) / 2;
      expect(Math.abs(middle - w / 2)).toBeLessThanOrEqual(1);
    });
  });

  /*
   * Le tas entier, pas la seule carte.
   *
   * Ces deux contrôles ne mesuraient que `cardH`. Or un tas porte au-dessus son
   * étiquette et au-dessous sa légende, plus le relief du talon : près de
   * cinquante pixels que personne ne comptait. Sur un iPhone SE, la légende
   * « 30 cartes » descendait donc sur la ligne d'état et le bandeau de tour
   * coupait les cartes en deux — pendant que ces tests restaient au vert.
   */
  it('ne descend jamais sur la ligne d’état, étiquettes comprises', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      const bottom = layout.stock.y + layout.pileH / 2;
      expect(bottom).toBeLessThanOrEqual(h - STATUS_H + 1);
    });
  });

  it('ne remonte jamais sur les sièges, étiquettes comprises', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      // En rectangles, pas en hauteur : autour d'une grande table, les sièges des
      // bouts descendent à côté des tas sans jamais les toucher.
      const piles = [layout.stock, layout.discard].map(({ x, y }) => ({
        left: x - layout.cardW / 2,
        right: x + layout.cardW / 2,
        top: y - layout.pileH / 2,
        bottom: y + layout.pileH / 2,
      }));
      for (const seat of seatBoxes(layout)) for (const pile of piles) expect(apart(seat, pile)).toBe(true);
    });
  });

  it('publie une hauteur de tas cohérente avec la carte', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      expect(layout.pileH).toBeGreaterThan(layout.cardH);
      expect(Number.isFinite(layout.pileH)).toBe(true);
    });
  });

  it('garde des cartes lisibles', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      // En dessous de 40 px, le rang n'est plus lisible.
      expect(layout.cardW).toBeGreaterThanOrEqual(40);
      expect(layout.cardH).toBe(Math.round(layout.cardW * CARD_RATIO));
    });
  });

  /*
   * La borne haute portait un chiffre, pas une raison.
   *
   * Elle recopiait le plafond de la constante — « au-delà de 84, les deux tas
   * mangent le tapis » — si bien qu'elle ne pouvait rien découvrir : elle
   * répétait le code au lieu de le contredire. Baisser le plafond l'aurait
   * laissée verte alors que les cartes seraient devenues minuscules.
   *
   * Ce qui compte vraiment, c'est que les deux tas tiennent côte à côte sans se
   * toucher ni sortir du feutre. On le mesure, cette fois, au lieu de le
   * supposer.
   */
  it('laisse les deux tas côte à côte dans le feutre', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      const half = layout.cardW / 2;
      expect(layout.stock.x - half).toBeGreaterThanOrEqual(0);
      expect(layout.discard.x + half).toBeLessThanOrEqual(w);
      // Un vrai intervalle entre les deux : sans lui, on vise la pioche et on
      // ramasse la défausse.
      expect(layout.discard.x - half).toBeGreaterThan(layout.stock.x + half);
    });
  });

  /*
   * Le cas qui a réellement débordé.
   *
   * Une carte seule tenait ; c'est la **paire** qui sortait de l'écran, parce
   * que la défausse étale ses cartes et que rien dans la géométrie ne le
   * comptait. Le test précédent, qui ne mesurait qu'une carte, passait au vert
   * pendant que le tapis se décalait à l'écran.
   *
   * Deux cartes chevauchées à 32 % occupent 1,68 largeur de carte, centrées sur
   * le point de la défausse.
   */
  it('garde une défausse de deux cartes dans le feutre', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      const fanHalf = (layout.cardW * 1.68) / 2;
      expect(layout.discard.x + fanHalf).toBeLessThanOrEqual(w);
      expect(layout.discard.x - fanHalf).toBeGreaterThan(layout.stock.x - layout.cardW / 2);
    });
  });
});

/*
 * La défausse étalée, et le talon qu'elle recouvrait.
 *
 * Tout ce qui précède mesure un tas d'une ou deux cartes. Une suite de cinq
 * passait donc sous le radar : elle s'ouvrait par-dessus la pioche et lui
 * prenait le doigt — 14 % du talon seulement restait touchable sur un iPhone
 * ouvert dans Safari, et toucher la pioche ramassait la tête de la suite.
 *
 * Les hauteurs sont ici celles de **vrais tapis**, mesurées dans le navigateur :
 * un iPhone SE n'en laisse que 320 px une fois la main posée, un iPhone courant
 * dans Safari autant. Les balayer à partir de 480 px, comme plus haut, c'est
 * vérifier des écrans que personne n'a.
 */
describe('la défausse étalée', () => {
  const FELT_HEIGHTS = [226, 260, 290, 322, 360, 420, 478, 560, 700, 844, 1000];
  const COUNTS = Array.from({ length: 13 }, (_, i) => i + 1);

  // Construits une fois : trente mille étalements suffisent, inutile de les refaire à chaque test.
  const cases = [...WIDTHS, 1366, 1440, 1920].flatMap((w) =>
    FELT_HEIGHTS.flatMap((h) =>
      OPPONENTS.flatMap((opp) =>
        [0, 59].flatMap((inset) => {
          const layout = computeLayout(w, h, opp, inset);
          return COUNTS.map((n) => ({
            fan: discardFan(layout, n),
            layout,
            usable: h - inset,
            where: `${w}×${h}, ${opp + 1} joueurs, ${n} cartes, encoche ${inset}`,
          }));
        }),
      ),
    ),
  );

  type Check = (fan: DiscardFan, layout: ReturnType<typeof computeLayout>, where: string, usable: number) => void;
  function everyFan(check: Check): void {
    for (const { fan, layout, where, usable } of cases) check(fan, layout, where, usable);
  }

  /** La partie d'une carte que sa voisine de droite laisse voir, à mi-hauteur. */
  function visible(fan: DiscardFan, i: number): number {
    const next = fan.cards[i + 1];
    return next ? next.x - fan.cards[i].x : fan.cardW;
  }

  it('laisse le talon entièrement libre', () => {
    everyFan((fan, layout, where) => {
      expect(fan.left, where).toBeGreaterThanOrEqual(stockRect(layout).right + 8);
    });
  });

  it('ne sort jamais du tapis', () => {
    everyFan((fan, layout, where) => {
      expect(fan.right, where).toBeLessThanOrEqual(layout.width);
    });
  });

  it('garde la place d’un doigt sur la tête et sur la queue', () => {
    everyFan((fan, _layout, where) => {
      expect(visible(fan, 0), where).toBeGreaterThanOrEqual(TOUCH);
      expect(visible(fan, fan.cards.length - 1), where).toBeGreaterThanOrEqual(TOUCH);
      expect(fan.cardH, where).toBeGreaterThanOrEqual(TOUCH);
    });
  });

  it('ne descend jamais sur sa légende', () => {
    everyFan((fan, layout, where) => {
      const floor = stockRect(layout).bottom;
      const lowest = Math.max(
        ...fan.cards.map((card) => {
          const a = (Math.abs(card.angle) * Math.PI) / 180;
          return card.y + (fan.cardW * Math.sin(a) + fan.cardH * Math.cos(a)) / 2;
        }),
      );
      expect(lowest, where).toBeLessThanOrEqual(floor + 0.5);
    });
  });

  it('garde au-dessus d’une suite la place où soulever ses deux bouts', () => {
    everyFan((fan, layout, where) => {
      if (fan.cards.length < 3 || fan.cardW <= TOUCH) return;
      expect(fan.lift, where).toBe(8);
      // Soulevée, la carte ne monte pas sur le nom de celui qui l'a posée.
      expect(fan.bottom - fan.top, where).toBeLessThanOrEqual(layout.cardH + STACK_LIFT + 0.5);
    });
  });

  it('ne s’étale jamais sur un joueur', () => {
    everyFan((fan, layout, where, usable) => {
      // Sur un téléphone, les sièges sont tous au-dessus : c'est vérifié plus haut.
      // Et un tapis large n'a jamais moins de 290 px de haut : voir `tableFrame`.
      if (layout.width < 640 || usable < 290) return;
      const label = { ...fan, top: layout.discard.y - layout.pileH / 2 };
      expect(seatBoxes(layout).every((seat) => apart(seat, label)), where).toBe(true);
    });
  });

  it('range les cartes de gauche à droite, toutes visibles', () => {
    everyFan((fan, _layout, where) => {
      expect(Math.min(...fan.cards.map((_, i) => visible(fan, i))), where).toBeGreaterThan(0);
    });
  });

  it('resserre avant de rapetisser : une carte seule garde sa pleine taille', () => {
    const layout = computeLayout(390, 478, 3);
    expect(discardFan(layout, 1).cardW).toBe(layout.cardW);
    expect(discardFan(layout, 1).x).toBeCloseTo(layout.discard.x, 0);
    // Quatre cartes et plus : le rang de chacune reste lisible sur un téléphone.
    const five = discardFan(layout, 5);
    expect(five.cards[2].x - five.cards[1].x).toBeGreaterThanOrEqual(five.cardW * 0.25);
  });
});

/*
 * Une suite dont l'hôte a ouvert toutes les cartes.
 *
 * Il n'y a pas la place de cinq doigts entre le talon et le bord d'un téléphone.
 * Soit chaque carte se vise, soit la pose dit qu'elle est serrée et se déplie en
 * grand : jamais une bande de onze pixels qui ramasse la carte d'à côté.
 */
describe('une suite entièrement ouverte', () => {
  const FELTS: [number, number][] = [
    ...WIDTHS.flatMap((w) => [226, 290, 328, 400, 478, 604, 844].map((h): [number, number] => [w, h])),
    // Écrans couchés : la main est à côté, et le tapis plus étroit qu'un téléphone debout.
    ...[[568, 320], [640, 400], [667, 375], [844, 390]].map(([w, h]): [number, number] => [w - tableFrame(w, h).panelW, h]),
  ];
  const cases = FELTS.flatMap(([w, h]) =>
    OPPONENTS.flatMap((opp) =>
      [2, 3, 4, 5, 6, 7].map((n) => ({ layout: computeLayout(w, h, opp), n, where: `${w}×${h}, ${opp + 1} joueurs, ${n} cartes` })),
    ),
  );

  it('laisse un doigt à chaque carte, ou se dit serrée', () => {
    const tight = new Set<number>();
    for (const { layout, n, where } of cases) {
      const fan = discardFan(layout, n, true);
      const steps = fan.cards.slice(1).map((card, i) => card.x - fan.cards[i].x);
      if (!fan.tight) expect(Math.min(...steps), where).toBeGreaterThanOrEqual(TOUCH);
      expect(fan.cardW, where).toBeGreaterThanOrEqual(TOUCH);
      expect(fan.left, where).toBeGreaterThan(stockRect(layout).right + 8);
      expect(fan.right, where).toBeLessThanOrEqual(layout.width);
      // Le rang se lit encore, même serré : on sait ce qu'on déplie.
      expect(Math.min(...steps), where).toBeGreaterThanOrEqual(10);
      if (fan.tight && layout.width >= 320) tight.add(n);
    }
    // Téléphone debout, une suite de trois — la plus courante — se prend toujours d'un seul geste.
    expect(Math.min(...tight)).toBeGreaterThan(3);
  });

  it('ne serre jamais une suite dont on ne prend que les bouts', () => {
    for (const { layout, n } of cases) expect(discardFan(layout, n).tight).toBe(false);
  });

  it('se déplie avec la place d’un doigt pour chaque carte, sans sortir du tapis', () => {
    for (const { layout, n, where } of cases) {
      const { cardW, perRow, gap, titleH } = spreadLayout(layout, n);
      const rows = Math.ceil(n / perRow);
      expect(cardW, where).toBeGreaterThanOrEqual(TOUCH);
      expect(perRow * cardW + (perRow - 1) * gap, where).toBeLessThanOrEqual(layout.width - 16);
      expect(titleH + rows * (cardW * 1.5 + gap), where).toBeLessThanOrEqual(layout.height);
    }
  });
});

/*
 * L'écran couché, et le zoom à 200 %.
 *
 * Sous 560 px de haut, le tapis empilé sur la main n'avait plus la place de ses
 * deux tas : la barre d'état puis le panneau passaient devant, et la pioche ne
 * recevait plus aucun toucher.
 */
describe('un écran plus large que haut', () => {
  /** Téléphones couchés, avec et sans barres, et portables zoomés. */
  const SHORT: [number, number][] = [
    [568, 320],
    [640, 290],
    [640, 400],
    [667, 331],
    [667, 375],
    [740, 360],
    [844, 340],
    [844, 390],
    [853, 533],
    [932, 430],
  ];

  it('met la main à côté du tapis, et jamais dans un écran debout', () => {
    for (const [w, h] of SHORT) expect(tableFrame(w, h).side, `${w}×${h}`).toBe(true);
    for (const [w, h] of [[375, 553], [390, 664], [820, 1180], [1440, 900], [1280, 800], [1920, 1080]]) {
      expect(tableFrame(w, h).side, `${w}×${h}`).toBe(false);
    }
  });

  it('ne rapetisse pas la main d’un téléphone debout, barres du navigateur comprises', () => {
    for (const [w, h] of [[375, 553], [390, 664], [390, 844]]) expect(tableFrame(w, h).cardMax, `${w}×${h}`).toBe(82);
  });

  it('garde les deux tas entiers au-dessus de la barre d’état', () => {
    for (const [w, h] of SHORT) {
      const felt = w - tableFrame(w, h).panelW;
      for (const opp of OPPONENTS) {
        const layout = computeLayout(felt, h, opp);
        const stock = stockRect(layout);
        const where = `${w}×${h}, ${opp + 1} joueurs`;
        expect(stock.bottom, where).toBeLessThanOrEqual(h - STATUS_H);
        expect(stock.left, where).toBeGreaterThanOrEqual(0);
        for (const n of [1, 3, 7]) {
          const fan = discardFan(layout, n);
          expect(fan.left, where).toBeGreaterThan(stock.right);
          expect(fan.right, where).toBeLessThanOrEqual(felt);
          expect(fan.bottom, where).toBeLessThanOrEqual(h - STATUS_H);
        }
      }
    }
  });
});

/*
 * Le grand écran.
 *
 * Rien ne bornait la table : sur 1440 px, un joueur était à mille cinquante
 * pixels d'un autre, « Défausser » faisait 1 401 px de large, et la main — ce
 * qu'on touche — était plus petite que ce qu'on regarde.
 */
describe('un ordinateur, une tablette', () => {
  const LARGE: [number, number][] = [
    [820, 1180],
    [1180, 820],
    [1280, 800],
    [1366, 650],
    [1440, 900],
    [1920, 1080],
  ];
  const felts = LARGE.map(([w, h]) => {
    const frame = tableFrame(w, h);
    // Le panneau de la main, tel que mesuré à l'écran : l'éventail et ses boutons.
    const feltH = frame.side ? h : h - 164 - frame.cardMax * CARD_RATIO * 1.36;
    return { where: `${w}×${h}`, frame, feltW: Math.min(FELT_MAX_W, w - (frame.side ? frame.panelW : 0)), feltH };
  });

  it('tient d’un seul regard', () => {
    for (const { where, frame, feltW, feltH } of felts) {
      for (const opp of OPPONENTS) {
        const { seats } = computeLayout(feltW, feltH, opp, 0, frame.centreMax);
        expect(seats[opp - 1].x - seats[0].x, `${where}, ${opp + 1} joueurs`).toBeLessThanOrEqual(760);
      }
    }
  });

  it('ne donne jamais au centre de plus grandes cartes qu’à la main', () => {
    for (const { where, frame, feltW, feltH } of felts) {
      const { cardW } = computeLayout(feltW, feltH, 3, 0, frame.centreMax);
      for (const n of [3, 5, 7]) {
        expect(handLayout(frame.handW, frame.cardMax, n).cardW, `${where}, ${n} cartes`).toBeGreaterThanOrEqual(cardW);
      }
    }
  });

  it('assied les joueurs autour, pas en rang', () => {
    const { seats } = computeLayout(960, 500, 5);
    expect(seats[0].y).toBeGreaterThan(seats[1].y);
    expect(seats[1].y).toBeGreaterThan(seats[2].y);
    expect(seats[4].y).toBe(seats[0].y);
  });
});

describe('la main en éventail', () => {
  const HANDS = [1, 2, 3, 4, 5, 6, 7, 8];
  const PANELS = [284, 300, 320, 350, 360, 375, 390, 414, 430, 480, 640, 820, 960];

  it('ne dépasse jamais son panneau, coins inclinés compris', () => {
    for (const w of PANELS) {
      for (const n of HANDS) {
        for (const max of [52, 66, 82]) {
          expect(handLayout(w, max, n).span, `${n} cartes sur ${w} px`).toBeLessThanOrEqual(w - 8);
        }
      }
    }
  });

  it('laisse la place d’un doigt entre deux cartes dès 350 px', () => {
    for (const w of PANELS.filter((p) => p >= 350)) {
      for (const n of HANDS.filter((h) => h <= 7)) {
        expect(handLayout(w, 82, n).step, `${n} cartes sur ${w} px`).toBeGreaterThanOrEqual(TOUCH);
      }
    }
  });

  it('ne rapetisse que si la place manque', () => {
    expect(handLayout(390, 82, 5)).toMatchObject({ cardW: 82, angle: 10 });
    expect(handLayout(375, 82, 7).cardW).toBeGreaterThanOrEqual(70);
  });
});

describe('robustesse', () => {
  it('ne produit jamais de valeur non finie', () => {
    everyCase((w, h, opp, inset) => {
      const layout = computeLayout(w, h, opp, inset);
      const numbers = [
        layout.seatW,
        layout.seatH,
        layout.avatar,
        layout.cardW,
        layout.cardH,
        layout.stock.x,
        layout.stock.y,
        layout.discard.x,
        layout.discard.y,
        ...layout.seats.flatMap((s) => [s.x, s.y]),
      ];
      for (const n of numbers) expect(Number.isFinite(n)).toBe(true);
    });
  });

  it('tient sur un tapis dégénéré sans lever', () => {
    // Une mesure à zéro arrive au premier rendu, avant que le tapis ait sa
    // taille : elle ne doit pas produire de NaN ni faire tomber l'écran.
    for (const opp of OPPONENTS) {
      const layout = computeLayout(0, 0, opp);
      expect(Number.isFinite(layout.cardW)).toBe(true);
      expect(layout.seats).toHaveLength(opp);
    }
  });
});
