import { useCallback, useLayoutEffect, useMemo, useState } from 'react';

/**
 * Géométrie du tapis.
 *
 * Tout est calculé depuis la taille réelle du feutre plutôt que fixé en
 * pourcentages : à six joueurs sur un petit téléphone, des positions écrites à
 * la main finissent toujours par se chevaucher.
 *
 * Le tapis se lit en trois bandes, de haut en bas :
 *
 *  - les **sièges adverses**, sur un arc surbaissé — rien ne sort du tapis,
 *    rien ne chevauche son voisin ;
 *  - le **centre**, où voisinent la pioche et la défausse. C'est la pièce
 *    propre à ZapZap : il n'y a pas de pli à montrer, mais deux tas entre
 *    lesquels le joueur doit choisir à chaque tour, donc ils doivent être
 *    côte à côte et de même taille ;
 *  - la **ligne d'état**, réservée en bas, où vivent « au tour de… » et les
 *    réactions. Rien ne doit y descendre, sinon le texte passe sous une carte.
 *
 * La main, elle, ne vit pas sur le tapis : elle a son propre panneau, toujours
 * visible, y compris pendant la donne.
 */

export interface Point {
  x: number;
  y: number;
}

export interface FeltLayout {
  /** Taille réelle du tapis : sert aux animations qui partent d'un point précis. */
  width: number;
  height: number;
  /** Ce que l'encoche mange en haut. */
  insetTop: number;
  /** Centre de chaque siège adverse, dans l'ordre du tour à partir de moi. */
  /** `w` : la largeur du siège, moindre aux bouts quand les tas passent entre eux. */
  seats: (Point & { w: number })[];
  seatW: number;
  seatH: number;
  /**
   * Les sièges occupent-ils toute la largeur, sous les boutons de coin ?
   * Vrai seulement quand la table est trop serrée pour les contourner.
   */
  seatsBelowCorners: boolean;
  avatar: number;
  /** Le pseudo tient-il sous l'avatar, ou la table est-elle trop serrée ? */
  showName: boolean;
  /** Centre de la pioche et de la défausse. */
  stock: Point;
  discard: Point;
  cardW: number;
  cardH: number;
  /**
   * L'étiquette au-dessus du tas tient-elle ?
   *
   * « Pioche » et « Carte retournée » sont un confort, pas une information :
   * un dos de carte se reconnaît, et la légende chiffrée en dessous reste
   * toujours affichée. Sur un feutre très court — un iPhone SE n'en donne que
   * 226 px — les deux étiquettes se chevauchaient horizontalement et
   * débordaient sur la ligne de score des sièges. On les retire plutôt que de
   * les laisser se marcher dessus ; les lecteurs d'écran les gardent.
   */
  showPileLabels: boolean;
  /** Jusqu'où la défausse peut s'étaler : le bord du tapis, ou le siège de droite. */
  fanRight: number;
  /** Jusqu'où va l'étiquette de la défausse : un siège peut l'arrêter avant les cartes. */
  labelRight: number;
  /**
   * Hauteur totale d'un tas : étiquette, carte, relief et légende.
   *
   * Publiée parce que c'est **elle** qui doit tenir dans la bande centrale, et
   * non la seule hauteur de carte. La contrainte portait sur la carte : les
   * deux lignes de texte et le relief du talon débordaient donc par-dessous, et
   * la légende « 30 cartes » descendait sur la ligne d'état — visible sur un
   * iPhone SE, invisible pour un test qui ne mesurait que la carte.
   */
  pileH: number;
}

/** L'air entre deux choses posées sur le tapis. */
const PAD = 8;
/**
 * L'air entre la table et le bord de l'écran, encoche non comprise.
 *
 * Les repères des coins étaient à quatre pixels du bord : ils semblaient tomber
 * de l'écran. `--zz-edge-top` en est la moitié CSS, qui ajoute l'encoche.
 */
export const EDGE = 12;
/** Un bouton de 44 px dans un coin, et quatre pixels avant le premier siège. */
const CORNER = EDGE + 44 + 4;
/**
 * Marge réservée en haut à gauche et à droite : la sortie de table et, plus
 * tard, tout bouton de coin. Sans elle, le premier siège passait sous le bouton
 * retour et son avatar devenait à moitié cliquable.
 */
export const CORNER_W = CORNER;
/** Mon score, dans l'autre coin : 68 px de large, il couvrait la pastille du dernier siège. */
export const SCORE_W = EDGE + 68 + 4;
/** Hauteur de ces mêmes boutons, marge comprise. */
export const CORNER_H = CORNER;
/** Respiration minimale entre deux sièges voisins. */
const GUTTER = 6;
const GUTTER_ARC = 4;
/** En dessous, un siège n'a plus la place d'un avatar tactile. */
const SEAT_W_MIN = 44;
/** La place d'un nom : huit lettres environ, et cinq au strict minimum. */
const NAME_W = 56;
const NAME_W_MIN = 48;
/** En dessous, il ne reste pas une carte de haut entre les sièges et la ligne d'état. */
const SHORT_FELT = 290;
/** Deux marges, un talon, et trois cartes ouvertes qui se prennent chacune du doigt. */
const PILES_W_MIN = 224;
/** De combien une pastille déborde d'un petit visage : `-right-2`, voir `PlayerSeats`. */
const BADGE_OUT = 8;
/** Entre un siège du bout et le tas qui le côtoie. */
const FLANK = 3;
/**
 * Bande réservée en bas du tapis : ligne d'état et bouton des réactions.
 * Rien du centre ne doit y descendre.
 */
export const STATUS_H = 48;

/**
 * Le relief du talon, réservé dans la géométrie.
 *
 * Cinq feuillets au maximum, chacun décalé de deux pixels et demi : un tas
 * plein dépasse donc sa carte de douze pixels vers le haut. La valeur est fixe
 * plutôt que dérivée de la largeur de carte, parce que celle-ci se déduit
 * justement de la place disponible — on tournerait en rond.
 */
export const STACK_LIFT = 12;

/*
 * L'épaisseur d'un tas, partagée avec le dessin des feuillets.
 *
 * Un tas ne monte pas droit : chaque feuillet recule aussi vers la gauche, et
 * un talon plein est donc plus large que sa carte. Tant que ce calcul ne vivait
 * que dans le dessin, la géométrie croyait le talon plus étroit qu'il n'est.
 */
export const STACK_LAYERS_MAX = 5;
export const STACK_SLANT = 0.6;
export function stackStep(cardW: number): number {
  return Math.max(1.5, cardW * 0.028);
}

/** De combien un talon plein dépasse sa carte en largeur. */
const stackSlant = (cardW: number) => STACK_LAYERS_MAX * stackStep(cardW) * STACK_SLANT;

/**
 * Étiquette et légende, au-dessus et au-dessous de chaque tas.
 *
 * Elles n'étaient comptées nulle part : la carte prenait 62 % de la bande
 * centrale, et les deux lignes de texte débordaient par-dessous — la légende
 * « 30 cartes » descendait dans la bande réservée à la ligne d'état, où se
 * trouvent le bouton du journal et celui des réactions. Mesuré, pas supposé.
 *
 * Dix-sept pixels par ligne : quatorze de texte et trois d'écart. `TableCentre`
 * impose ces hauteurs plutôt que de laisser l'interligne décider.
 */
const LABELS_H = 34;

/**
 * Part de la bande centrale que le tas peut occuper, texte et relief compris.
 *
 * Le reste est du blanc autour, qui n'est pas perdu : c'est lui qui empêche le
 * centre de toucher les sièges au-dessus et la ligne d'état au-dessous.
 */
const PILE_SHARE = 0.78;
/** En arc, le blanc est déjà là : au milieu, les sièges sont plus hauts que ceux des bouts. */
const PILE_SHARE_ARC = 0.86;
/** En dessous, la bande ne porte pas à la fois les étiquettes, la carte et sa légende. */
const LABELLED_FROM = 150;
export const CARD_RATIO = 1.5;

/*
 * Plancher de largeur de carte.
 *
 * Volontairement bas : sur un écran très court, mieux vaut une carte petite
 * mais entière qu'une carte confortable qui passe sous le bandeau de tour. La
 * lisibilité est vérifiée par ailleurs — voir « garde des cartes lisibles ».
 */
const CARD_W_MIN = 34;
/*
 * Plafond de largeur de carte au centre.
 *
 * Il valait 84 px, et c'était **lui** qui creusait le tapis. Sur un téléphone
 * courant, la bande centrale offre environ 148 px de large par tas : le plafond
 * en jetait 43 %, et la place ainsi rendue ne servait à rien — elle devenait un
 * vide de deux cents pixels entre la défausse et la main, exactement là où le
 * regard tombe entre deux coups.
 *
 * Or ces deux tas ne sont pas un décor : choisir entre la pioche et la défausse
 * est l'une des deux décisions de chaque tour, et le rang de la carte retournée
 * commande la moitié du jeu. C'est la chose qu'on regarde le plus souvent sur
 * cet écran ; elle doit prendre la place que l'écran lui laisse.
 *
 * Le plafond ne disparaît pas pour autant : sur une tablette, deux cartes
 * grandes comme la main entière seraient grotesques. Il monte au niveau où la
 * hauteur de la bande reprend la main sur un téléphone, et redevient la
 * contrainte réelle.
 */
const CARD_W_MAX = 132;
const AVATAR_MIN = 30;
const AVATAR_MAX = 52;

/** Hauteur réellement occupée par un siège : avatar, pseudo, pastille de cartes. */
function seatHeight(avatar: number, withName: boolean): number {
  return avatar + (withName ? 40 : 30);
}

type Seating = Pick<FeltLayout, 'seats' | 'seatW' | 'seatH' | 'avatar' | 'showName' | 'seatsBelowCorners'>;

/** Les sièges sur un téléphone : une rangée à peine courbée, en haut du tapis. */
function seatsInRow(width: number, height: number, opponents: number, insetTop: number): Seating {
  const usableW = Math.max(120, width - EDGE * 2);
  const usableH = Math.max(160, height - PAD * 2 - STATUS_H - insetTop);
  const n = Math.max(1, opponents);

  /*
   * Les coins du haut appartiennent aux boutons : la sortie de table à gauche,
   * mon score à droite. La rangée les contourne, **tant qu'un nom y tient**.
   *
   * Elle les contournait jusqu'à ne plus laisser que 44 px par siège. À six sur
   * un téléphone, cela coûtait leur nom aux cinq adversaires — il n'existe que
   * douze avatars, et on ne savait plus qui avait deux cartes ni qui approchait
   * de 100. Quand un nom n'y tient plus, on s'assied donc autour de la table :
   * toute la largeur, les deux sièges des bouts sous les boutons, les autres
   * entre eux.
   */
  const fits = (bandW: number, name: number) => bandW / n - GUTTER >= name;
  const between = width - SCORE_W * 2;
  /*
   * Sur un tapis très court, à quatre, descendre coûte plus qu'un nom coupé : la
   * rangée se serre jusqu'à la sortie, plus étroite que mon score, quitte à
   * perdre le milieu. À cinq ou six, elle n'y tient plus : les sièges des bouts
   * descendent, étroits, et les tas se logent entre eux — voir `flanked`.
   */
  const short = height - insetTop < SHORT_FELT;
  const beside = width - CORNER_W - SCORE_W;
  const squeezed = !fits(between, NAME_W) && short && n <= 3 && fits(beside, NAME_W_MIN);
  const seatsBelowCorners = !squeezed && !fits(between, NAME_W);
  const seatBandX = seatsBelowCorners ? EDGE : squeezed ? CORNER_W : SCORE_W;
  const seatBandW = seatsBelowCorners ? usableW : squeezed ? beside : Math.max(120, between);

  // Le siège doit tenir dans la bande, quel que soit le nombre d'adversaires.
  // En arc, deux voisins ne sont pas à la même hauteur : ils peuvent se serrer.
  // Sur un tapis très court, les bouts laissent entre eux le talon et une suite de trois.
  const sides = (width - PILES_W_MIN) / 2;
  const widest = short && seatsBelowCorners ? Math.min(NAME_W, Math.max(NAME_W_MIN, sides)) : Infinity;
  const share = Math.max(SEAT_W_MIN, seatBandW / n - (seatsBelowCorners ? GUTTER_ARC : GUTTER));
  const slotW = Math.min(widest, share);
  // Assis en arc, ce sont les sièges des bouts qui poussent les tas vers le bas :
  // on y dépense un peu moins de hauteur en portrait, la place va au nom.
  const face = seatsBelowCorners ? 0.5 : 0.62;
  const avatar = Math.round(Math.min(AVATAR_MAX, Math.max(AVATAR_MIN, Math.min(slotW * face, usableH * 0.16))));
  const showName = slotW >= NAME_W_MIN;
  const seatH = seatHeight(avatar, showName);
  // Celle des bouts, la plus étroite : c'est entre eux que passent les tas.
  const seatW = Math.round(slotW);

  const seats: Seating['seats'] = [];
  if (opponents > 0) {
    // Arc surbaissé : les sièges des extrémités descendent un peu, ce qui
    // creuse le haut du tapis et fait lire une table plutôt qu'une barre. Sous
    // les boutons, c'est leur hauteur qui commande.
    const arc = seatsBelowCorners ? CORNER_H - EDGE : Math.min(usableH * 0.08, 22);
    const top = insetTop + EDGE + seatH / 2;
    for (let i = 0; i < opponents; i++) {
      const t = opponents === 1 ? 0.5 : i / (opponents - 1);
      const out = Math.abs(t - 0.5) * 2;
      // Seuls les sièges des bouts se serrent contre le bord : leurs voisins
      // gardent leur place, leur nom, et leurs pastilles à côté de mon score.
      const own = out === 1 ? slotW : share;
      const clear = seatsBelowCorners && out < 1 ? width - SCORE_W + 2 - avatar / 2 - BADGE_OUT : Infinity;
      const x = Math.min(seatBandX + own / 2 + t * (seatBandW - own), clear);
      const y = top + (seatsBelowCorners ? out ** 2 : out) * arc;
      seats.push({ x: Math.round(x), y: Math.round(y), w: Math.round(own) });
    }
  }

  return { seats, seatW, seatH, avatar, showName, seatsBelowCorners };
}

/**
 * La donne tient-elle d'un seul tenant, le tableau des scores avant le choix ?
 *
 * Sinon le choix descendait derrière la ligne d'état, sur la seule décision que
 * l'écran demande. 300 px de titre, de choix et d'explication, trente par
 * joueur, entre les repères des coins et la ligne d'état.
 */
export const dealFits = (layout: FeltLayout, players: number): boolean =>
  layout.height - layout.insetTop - CORNER_H - STATUS_H >= 300 + 30 * players;

/** À partir de cette largeur de tapis, on s'assied autour de la table. */
const WIDE = 640;
/** Demi-largeur de l'arc : au-delà, l'œil traverse l'écran pour relier un nom et une carte. */
const ARC_RX = 380;
const ARC_RY = 180;
const SEAT_W_MAX = 120;
/** Ouverture de l'arc, du siège du haut à celui du bout, selon le nombre d'adversaires. */
const ARC_REACH = [0, 0, 45, 60, 72, 80];
/** Place que les deux tas occupent de part et d'autre du milieu, une paire comprise. */
const CENTRE_HALF = 230;

/**
 * Les sièges sur un grand écran : un arc autour des deux tas.
 *
 * La rangée s'étirait d'un bord à l'autre — mille cinquante pixels entre le
 * premier et le dernier joueur sur un ordinateur portable —, les adversaires
 * partaient dans les coins et le centre restait vide. Une table se lit d'un seul
 * regard : on la garde à la taille d'une table, et l'écran autour reste du
 * feutre.
 */
function seatsAround(width: number, height: number, opponents: number, insetTop: number): Seating {
  const seatH = seatHeight(AVATAR_MAX, true);
  const top = insetTop + EDGE;
  const ry = Math.max(0, Math.min(ARC_RY, (height - STATUS_H - top - seatH) * 0.45));
  const reach = ARC_REACH[Math.min(opponents, ARC_REACH.length - 1)];
  const angles = Array.from({ length: opponents }, (_, i) =>
    opponents === 1 ? 0 : (((i / (opponents - 1)) * 2 - 1) * reach * Math.PI) / 180,
  );
  const last = angles[opponents - 1];

  // Le siège du bout passe sous les boutons de coin, ou s'arrête avant eux.
  const drop = ry * (1 - Math.cos(last));
  const edge = EDGE + drop >= CORNER_H ? EDGE : CORNER_W;
  const rx = Math.min(ARC_RX, (width / 2 - edge - SEAT_W_MAX / 2) / Math.max(0.5, Math.sin(last)));

  const xs = angles.map((a) => Math.round(width / 2 + rx * Math.sin(a)));
  const apart = Math.min(SEAT_W_MAX + GUTTER, ...xs.slice(1).map((x, i) => x - xs[i]));
  const seatW = apart - GUTTER;
  const seats = angles.map((a, i) => ({ x: xs[i], y: Math.round(top + seatH / 2 + ry * (1 - Math.cos(a))), w: seatW }));
  return { seats, seatW, seatH, avatar: AVATAR_MAX, showName: true, seatsBelowCorners: false };
}

/**
 * La géométrie, pour une taille de tapis et un nombre d'adversaires donnés.
 *
 * Fonction pure : c'est ce qui permet de la balayer sur toutes les tailles
 * d'écran plausibles dans un test unitaire, plutôt que de découvrir un
 * chevauchement sur un téléphone qu'on n'a pas sous la main.
 */
export function computeLayout(
  width: number,
  height: number,
  opponents: number,
  /*
   * Ce que l'encoche mange en haut du feutre.
   *
   * `viewport-fit=cover` fait monter le tapis jusqu'au bord physique de
   * l'écran. Les sièges partaient donc à huit pixels du haut — et
   * sur un téléphone à encoche, le siège du milieu se retrouvait derrière
   * l'horloge, sa pastille de cartes coupée. Un décalage plutôt qu'une marge
   * CSS : un élément en position absolue se place par rapport à la boîte de
   * remplissage, une `padding-top` ne l'aurait pas déplacé d'un pixel.
   */
  insetTop = 0,
  /** Sur grand écran, une carte du centre n'est jamais plus grande que celles de la main. */
  cardCap = CARD_W_MAX,
): FeltLayout {
  const wide = width >= WIDE && opponents > 0;
  const { seats, seatW, seatH, avatar, showName, seatsBelowCorners } = wide
    ? seatsAround(width, height, opponents, insetTop)
    : seatsInRow(width, height, opponents, insetTop);

  /*
   * Ce qui reste entre le bas des sièges et la ligne d'état.
   *
   * Seuls comptent les sièges **au-dessus** du centre. Sur un téléphone ils y
   * sont tous ; autour d'une grande table, ceux des bouts encadrent les tas au
   * lieu de les coiffer, et les compter repousserait le centre vers le bas.
   */
  const above = seats.filter((s) => !wide || Math.abs(s.x - width / 2) - seatW / 2 < CENTRE_HALF);
  const lowestSeat = above.length > 0 ? Math.max(...above.map((s) => s.y)) + seatH / 2 : insetTop + EDGE;
  /*
   * Assis en arc, les deux sièges des bouts descendent plus bas que les autres,
   * et sur un écran court ils coûteraient leurs étiquettes aux deux tas. Rien ne
   * les coiffe pourtant : on loge alors les étiquettes **entre** eux, et seules
   * les cartes attendent qu'ils soient finis.
   */
  const bandUnder = (bottom: number) => height - STATUS_H - PAD - bottom;
  const tucked = lowestSeat - LABELS_H / 2;
  const tuck = seatsBelowCorners && bandUnder(lowestSeat) < LABELLED_FROM && bandUnder(tucked) >= LABELLED_FROM;
  const seatsBottom = tuck ? tucked : lowestSeat;
  const centreBand = Math.max(60, bandUnder(seatsBottom));

  /*
   * Le centre remonte vers les sièges plutôt que de flotter au milieu.
   *
   * Centré dans la bande restante, il laissait un grand vide entre lui et la
   * ligne d'état sur les écrans hauts : le regard tombait dans le trou. À 42 %
   * de la bande, pioche et défausse restent dans le prolongement de la table,
   * et l'espace libre se retrouve là où il sert — au-dessus de la main.
   */
  /*
   * Deux tas côte à côte, plus leurs étiquettes et leur épaisseur.
   *
   * La carte ne peut pas dépasser le quart de la largeur, ni la moitié de la
   * bande en hauteur. `STACK_LIFT` réserve en plus le relief du talon : un tas
   * épais est plus haut qu'une carte, et sans cette réserve sa légende
   * descendait sur la barre du minuteur, en bas du feutre.
   */
  // Sous ce seuil, la bande ne peut pas porter à la fois les deux étiquettes,
  // la carte et sa légende sans que quelque chose en écrase un autre.
  const showPileLabels = centreBand >= LABELLED_FROM;
  const labelsH = showPileLabels ? LABELS_H : LABELS_H / 2;

  /*
   * La largeur disponible se mesure sur la défausse **étalée**, pas sur une
   * carte seule.
   *
   * `usableW / 2 - 34` ne réservait la place que d'une carte par tas. Or la
   * défausse n'en montre presque jamais une : dès qu'un joueur pose une paire,
   * elle en étale deux, décalées d'un tiers de carte. Tant que la carte
   * plafonnait à 84 px la marge d'erreur absorbait le débordement ; à 132 px la
   * seconde carte sortait de l'écran par la droite, et le navigateur élargissait
   * la page — le tapis entier se retrouvait décalé, le bouton de sortie coupé au
   * bord gauche.
   *
   * Le calcul part donc de la géométrie réelle : la défausse est centrée sur son
   * point, son étalement s'ouvre des deux côtés, et sa moitié droite doit tenir
   * entre ce point et le bord. En développant les positions du centre et de
   * l'écart, la carte ne peut pas dépasser le tiers environ de la demi-largeur.
   *
   * Au-delà de deux cartes — une suite de trois, de cinq — c'est `TableCentre`
   * qui resserre l'éventail : figer ici la pire main possible donnerait des
   * cartes minuscules pendant les neuf dixièmes de la partie où la défausse n'en
   * porte qu'une ou deux.
   */
  const FAN_UNITS_2 = 1.68; // deux cartes chevauchées à 32 %
  const byWidth = (width / 2 - PAD / 2) / (FAN_UNITS_2 / 2 + 0.5 + 0.275);
  const share = seatsBelowCorners ? PILE_SHARE_ARC : PILE_SHARE;
  const byHeight = (centreBand * share - labelsH - STACK_LIFT) / CARD_RATIO;
  const cardW = Math.round(Math.min(CARD_W_MAX, cardCap, Math.max(CARD_W_MIN, Math.min(byWidth, byHeight))));
  const gap = Math.max(24, Math.round(cardW * 0.55));
  const cardH = Math.round(cardW * CARD_RATIO);
  const pileH = cardH + STACK_LIFT + labelsH;

  /*
   * Le tas ne sort ni par le haut ni par le bas, quoi qu'il arrive.
   *
   * `centreY` visait 42 % de la bande — bon équilibre sur un grand écran, mais
   * rien ne l'empêchait de pousser le tas sur les sièges au-dessus ou sur la
   * ligne d'état au-dessous quand la bande devenait étroite. On borne donc la
   * position par la moitié de la hauteur réelle du tas.
   *
   * Quand la bande est plus courte que le tas lui-même — un écran minuscule —
   * les deux bornes se croisent : on centre alors dans la bande, ce qui répartit
   * le débordement des deux côtés au lieu de le concentrer d'un seul.
   */
  const half = pileH / 2;
  /*
   * Un filet d'air sous les sièges.
   *
   * `seatsBottom` s'arrête à la boîte théorique du siège ; le pseudo et le
   * score s'y logent au pixel près, si bien que le tas venait coller dessous et
   * que « Pioche » se lisait par-dessus « 0 pt » sur les écrans courts. Six
   * pixels suffisent à séparer les deux ; quand la bande est trop étroite pour
   * les offrir, le bornage plus bas répartit le manque des deux côtés.
   */
  const lowest = seatsBottom + half + 6;
  const highest = height - STATUS_H - half;
  const centreY = Math.round(
    lowest > highest
      ? (seatsBottom + height - STATUS_H) / 2
      : Math.min(Math.max(seatsBottom + centreBand * 0.42, lowest), highest),
  );

  // La défausse s'ouvre vers la droite : un siège qui se trouve à sa hauteur l'arrête.
  const beside = seats.filter((s) => s.x > width / 2 && s.y + seatH / 2 > centreY - half && !above.includes(s));
  /*
   * Un tapis si court que les tas remontent entre les deux sièges des bouts.
   *
   * La défausse s'étalait jusqu'au bord, par-dessus le nom et le score du dernier
   * joueur : à 88 points, c'est justement lui qu'on surveille. Le talon se range
   * contre le premier siège, et elle prend tout ce qui reste jusqu'au dernier.
   */
  const fanTop = centreY + half - LABELS_H / 2 - Math.max(TOUCH, cardW) * CARD_RATIO - TAKE_LIFT;
  const flanked = seatsBelowCorners && fanTop < lowestSeat;
  const fanRight = flanked
    ? seats[seats.length - 1].x - seatW / 2 - FLANK
    : Math.min(width - EDGE, ...beside.map((s) => s.x - seatW / 2 - PAD));
  const stockHalf = (cardW + stackSlant(cardW)) / 2;
  const stockX = flanked ? seats[0].x + seatW / 2 + FLANK + stockHalf : width / 2 - cardW / 2 - gap / 2;
  const discardX = flanked ? (stockX + stockHalf + STOCK_CLEARANCE + fanRight) / 2 : width / 2 + cardW / 2 + gap / 2;

  return {
    width,
    height,
    insetTop,
    seats,
    seatW,
    seatH,
    seatsBelowCorners,
    fanRight,
    labelRight: tuck ? seats[seats.length - 1].x - seatW / 2 - PAD / 2 : fanRight + PAD / 2,
    avatar,
    showName,
    stock: { x: Math.round(stockX), y: centreY },
    discard: { x: Math.round(discardX), y: centreY },
    cardW,
    cardH,
    pileH,
    showPileLabels,
  };
}

/** Un rectangle, en coordonnées du tapis. */
export interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Le bas des cartes d'un tas. Sous lui, il n'y a plus que la légende. */
function pileFloor(layout: FeltLayout): number {
  return layout.stock.y + layout.pileH / 2 - LABELS_H / 2;
}

/** Ce que le talon occupe quand il est plein, donc au plus large. */
export function stockRect(layout: FeltLayout): Rect {
  const half = (layout.cardW + stackSlant(layout.cardW)) / 2;
  const bottom = pileFloor(layout);
  return {
    left: layout.stock.x - half,
    right: layout.stock.x + half,
    top: bottom - layout.cardH - STACK_LIFT,
    bottom,
  };
}

/** Une carte écrite et l'air qui la suit : « 8♥ », le cœur est le plus large. */
const CHIP_W = 30;
/** Deux cartes de front et le tour de la bulle, « 10♥ » compris. */
const POSE_COLUMN = 66;
/** Une ligne de cartes écrites, tour compris. */
const POSE_H = 18;

export interface PoseRoom {
  left: number;
  right: number;
  /** Deux cartes de front, et non toutes sur une ligne. */
  column: boolean;
}

/**
 * La place d'une pose, sous le siège de son auteur.
 *
 * D'ordinaire une ligne, décalée vers l'intérieur si le bord la couperait. Sur
 * un tapis trop court pour les étiquettes des tas, le siège du bout descend à
 * leur hauteur : la pose se met alors en colonne, entre le bord et le tas.
 */
export function poseRoom(layout: FeltLayout, seat: number): PoseRoom {
  const { width } = layout;
  const { x } = layout.seats[seat];
  if (layout.showPileLabels || Math.min(x, width - x) >= width / 5) return { left: 4, right: width - 4, column: false };
  if (x < width / 2) return { left: 1, right: stockRect(layout).left - 2, column: true };
  return { left: Math.min(layout.fanRight + 2, width - 1 - POSE_COLUMN), right: width - 1, column: true };
}

/** Une pose de `count` cartes sous son siège, sur une ligne. */
export function poseRect(layout: FeltLayout, seat: number, count: number): Rect {
  const { x, y } = layout.seats[seat];
  const room = poseRoom(layout, seat);
  const w = Math.min(room.right - room.left, count * CHIP_W + 10);
  const left = Math.max(room.left, Math.min(x - w / 2, room.right - w));
  const top = y + layout.seatH / 2;
  return { left, right: left + w, top, bottom: top + POSE_H };
}

/** Le haut des lettres d'une étiquette de tas. */
export const labelTop = (layout: FeltLayout): number => layout.stock.y - layout.pileH / 2 + 1;

/** Une carte de la défausse étalée : son centre et son inclinaison. */
export interface FanCard {
  x: number;
  y: number;
  angle: number;
}

export interface DiscardFan extends Rect {
  /** Milieu de l'étalement : l'étiquette et la légende s'y accrochent. */
  x: number;
  cardW: number;
  cardH: number;
  cards: FanCard[];
  /** De combien une carte prenable se soulève au-dessus des autres. */
  lift: number;
  /** Toutes les cartes se prennent, et au moins une n'a pas la place d'un doigt. */
  tight: boolean;
  /** L'étiquette : son milieu, et la place qu'elle a avant de toucher un voisin. */
  labelX: number;
  labelW: number;
}

/** Le minimum recommandé pour le doigt, et l'air qu'on garde autour du talon. */
export const TOUCH = 44;
const STOCK_CLEARANCE = 12;
/** Une étiquette qui porte un avatar et un nom entier. */
const LABEL_W = 105;
/** Part de carte visible qui suffit à lire un rang et l'amorce de son symbole. */
const PEEK = 0.26;
/** Recouvrement naturel d'une pose, tant que rien ne serre. */
const FAN_STEP = 0.68;
/**
 * Dans une suite, la tête et la queue se soulèvent quand on peut les prendre.
 *
 * La place est réservée dès trois cartes, que ce soit à nous ou pas : sinon la
 * pose changerait de taille au moment précis où on la regarde pour choisir.
 */
const TAKE_LIFT = 8;
/** Inclinaison des cartes de bord : la pose se compte, et elle reste une ligne. */
const FAN_ANGLE = 3.5;

/** Boîte occupée par une carte inclinée autour de son centre. */
function tilted(cardW: number, degrees: number): { w: number; h: number } {
  const a = (Math.abs(degrees) * Math.PI) / 180;
  const cardH = cardW * CARD_RATIO;
  return {
    w: cardW * Math.cos(a) + cardH * Math.sin(a),
    h: cardW * Math.sin(a) + cardH * Math.cos(a),
  };
}

/**
 * L'étalement de la défausse, entre le talon et le bord du tapis.
 *
 * Il ne regardait que les bords : au-delà de deux cartes, il s'ouvrait donc
 * par-dessus la pioche, et comme il est dessiné après elle, il lui prenait le
 * doigt. Toucher le talon ramassait la tête de la suite — un coup irréversible,
 * et une carte révélée à toute la table sans l'avoir voulu.
 *
 * Trois règles, dans l'ordre où elles cèdent :
 *
 *  1. le talon garde douze pixels d'air et le bord du tapis sa marge — jamais
 *     négociable ;
 *  2. la tête et la queue sont les seules cartes qu'on puisse prendre dans une
 *     suite : elles gardent chacune la place d'un doigt ;
 *  3. les cartes du milieu se resserrent d'abord, jusqu'à ne montrer que leur
 *     rang ; c'est seulement ensuite que toute la pose rapetisse.
 *
 * `open` : l'hôte a ouvert toute la suite. Aucune carte ne passe avant les
 * autres, elles s'étalent donc régulièrement — d'abord avec la place d'un doigt
 * chacune, quitte à rapetisser. Si le tapis est trop étroit, elles gardent leur
 * taille, se serrent, et la pose le dit (`tight`) : elle se dépliera.
 */
export function discardFan(layout: FeltLayout, count: number, open = false): DiscardFan {
  const n = Math.max(1, count);
  const minX = stockRect(layout).right + STOCK_CLEARANCE;
  const maxX = layout.fanRight;
  const room = maxX - minX;
  const slotH = layout.cardH + STACK_LIFT;
  const edge = n > 1 ? FAN_ANGLE : 0;
  const lift = n > 2 && !open ? TAKE_LIFT : 0;
  // Un cheveu de plus que le doigt : la voisine, inclinée, mord sur la tête.
  const headMin = TOUCH + 2;

  let cardW = Math.max(TOUCH, layout.cardW);
  let head = 0;
  let mid = 0;
  const evenly = open && n > 1 ? evenFan(room, slotH, n, cardW, headMin) : null;
  if (evenly) {
    cardW = evenly.cardW;
    head = mid = evenly.step;
  }
  for (; n > 1 && !evenly; cardW--) {
    const box = tilted(cardW, edge);
    // Ce qu'il reste à répartir une fois la dernière carte posée en entier.
    const steps = room - box.w;
    const natural = cardW * FAN_STEP;
    const even = Math.min(natural, steps / (n - 1));
    head = Math.max(even, headMin);
    mid = even >= headMin ? even : Math.min(natural, Math.max(0, steps - head) / Math.max(1, n - 2));
    const fits = head <= steps && (n === 2 || mid >= Math.min(headMin, cardW * PEEK));
    if (cardW <= TOUCH || (fits && box.h + lift <= slotH)) break;
  }

  const box = tilted(cardW, edge);
  const width = box.w + (n > 1 ? head + mid * (n - 2) : 0);
  // Centré sur sa place tant qu'elle suffit, décalé vers la droite ensuite.
  const left = Math.max(minX, Math.min(layout.discard.x - width / 2, maxX - width));
  const bottom = pileFloor(layout);

  const cards = Array.from({ length: n }, (_, i): FanCard => {
    const angle = n > 1 ? (i / (n - 1) - 0.5) * 2 * edge : 0;
    return {
      x: left + box.w / 2 + (i === 0 ? 0 : head + mid * (i - 1)),
      y: bottom - tilted(cardW, angle).h / 2,
      angle,
    };
  });

  /*
   * Au-dessus du milieu de la pose, tant qu'un nom y tient. Une suite s'ouvre
   * parfois jusque sous le dernier siège : l'étiquette recule alors vers le talon
   * plutôt que de se couper à trois lettres.
   */
  const x = left + width / 2;
  const [labelMin, labelMax] = [minX - STOCK_CLEARANCE / 2, layout.labelRight];
  const labelW = Math.max(2 * Math.min(x - labelMin, labelMax - x), Math.min(LABEL_W, labelMax - labelMin));
  return {
    left,
    right: left + width,
    top: bottom - box.h - lift,
    bottom,
    x,
    cardW,
    cardH: cardW * CARD_RATIO,
    cards,
    lift,
    tight: evenly !== null && evenly.step < headMin,
    labelX: Math.max(labelMin + labelW / 2, Math.min(x, labelMax - labelW / 2)),
    labelW,
  };
}

/** Plus petites que ça à côté du talon, les cartes ne se liraient plus : on préfère les serrer. */
const FAN_SHRINK = 0.55;

/** Des cartes toutes au même pas : la place d'un doigt chacune si possible, leur rang sinon. */
function evenFan(room: number, slotH: number, n: number, largest: number, finger: number) {
  const stepAt = (cardW: number) =>
    Math.min(Math.max(cardW * FAN_STEP, finger), (room - tilted(cardW, FAN_ANGLE).w) / (n - 1));
  const largestWith = (floor: number, enough: (cardW: number) => number) => {
    for (let cardW = largest; cardW >= Math.max(TOUCH, floor); cardW--) {
      const step = stepAt(cardW);
      if (step >= enough(cardW) && tilted(cardW, FAN_ANGLE).h <= slotH) return { cardW, step };
    }
    return null;
  };
  const direct = largestWith(largest * FAN_SHRINK, () => finger);
  const packed = direct ?? largestWith(TOUCH, (cardW) => cardW * PEEK);
  if (packed) return packed;
  return { cardW: TOUCH, step: Math.max(0, stepAt(TOUCH)) };
}

export interface SpreadLayout {
  cardW: number;
  perRow: number;
  /** Air entre deux cartes, dans les deux sens. */
  gap: number;
  /** Place de la phrase au-dessus des cartes. */
  titleH: number;
}

/** Plus grand, les cartes couvriraient le tapis sans se lire mieux. */
const SPREAD_W_MAX = 88;
/** En dessous, mieux vaut deux rangées qu'une ligne de cartes minuscules. */
const SPREAD_W_ONE_ROW = 56;

/** Une suite trop serrée, dépliée sur toute la largeur du tapis. */
export function spreadLayout(layout: FeltLayout, count: number): SpreadLayout {
  const gap = 6;
  const titleH = 32;
  const cardWIn = (rows: number) => {
    const perRow = Math.ceil(count / rows);
    const wide = (layout.width - PAD * 2 - gap * (perRow - 1)) / perRow;
    const high = ((layout.height - PAD - titleH) / rows - gap) / CARD_RATIO;
    return { cardW: Math.floor(Math.min(SPREAD_W_MAX, wide, high)), perRow };
  };
  const line = cardWIn(1);
  return { ...(line.cardW >= SPREAD_W_ONE_ROW ? line : cardWIn(2)), gap, titleH };
}

/* ------------------------------------------------------------------ */
/* L'écran entier : où va le tapis, où va la main                       */
/* ------------------------------------------------------------------ */

export interface TableFrame {
  /**
   * Tapis à gauche, main à droite.
   *
   * La main garde sa hauteur quoi qu'il arrive. Sur un écran couché, elle ne
   * laissait donc que 48 px au tapis : les deux tas passaient sous la barre
   * d'état, et piocher devenait impossible au doigt comme à la souris. Un
   * téléphone tourné n'est pas le seul cas — un ordinateur portable zoomé à
   * 200 % ne dispose que de 640 × 400.
   */
  side: boolean;
  /** Largeur du panneau de la main. */
  panelW: number;
  /** Largeur donnée à l'éventail, au milieu de ce panneau. */
  handW: number;
  /** Largeur de carte au-delà de laquelle la main mangerait le tapis. */
  cardMax: number;
  /** Plus grande carte du centre : sur grand écran, jamais plus que la main. */
  centreMax: number;
}

/** Le tapis ne s'étire pas plus que ça : au-delà, l'écran n'est plus que du feutre. */
export const FELT_MAX_W = 960;
const HAND_MAX_W = 640;
/** Sous cette hauteur, un tapis au-dessus d'une main ne tient plus les deux tas. */
const SIDE_BELOW = 560;
/** Un ordinateur portable a de la largeur à revendre et peu de hauteur : même remède. */
const SIDE_BELOW_WIDE = 780;
/** Tout ce que le panneau porte en plus de l'éventail, dans chaque disposition. */
const PANEL_CHROME = 164;
const PANEL_CHROME_SIDE = 156;
const HAND_W_MIN = 52;
const HAND_W_MAX = 82;
/** Couché, la main a sa colonne pour elle : elle ne prend rien au tapis. */
const HAND_W_MAX_SIDE = 96;
const HAND_W_MAX_WIDE = 116;
/** Sept cartes à 44 px l'une, marges comprises : voir `handLayout`. */
const SEVEN_CARDS_W = 360;
/** Le tapis qu'un téléphone de 320 px offre debout : la table s'y assied déjà. */
const SIDE_FELT_MIN = 300;
/** Hauteur d'éventail par pixel de largeur de carte : ratio, creux et sélection. */
const FAN_H_PER_W = CARD_RATIO * 1.36;

export function tableFrame(width: number, height: number): TableFrame {
  const laptop = width >= FELT_MAX_W && width >= height * 1.3 && height < SIDE_BELOW_WIDE && height >= SIDE_BELOW;
  const side = laptop || (height < SIDE_BELOW && width >= height * 1.15);
  const wide = laptop || (!side && width >= WIDE);
  const fanH = side ? height - PANEL_CHROME_SIDE : height * (wide ? 0.5 : 0.6) - PANEL_CHROME;
  const largest = wide ? HAND_W_MAX_WIDE : side ? HAND_W_MAX_SIDE : HAND_W_MAX;
  const cardMax = Math.round(Math.max(HAND_W_MIN, Math.min(largest, fanH / FAN_H_PER_W)));
  // Jamais plus de la moitié : à 640 px, le tapis doit garder ses deux tas.
  const panelMax = laptop ? 540 : 440;
  // Assez large pour sept cartes et la place d'un doigt sur chacune, tant qu'il
  // reste au tapis de quoi asseoir la table.
  const panelW = side
    ? Math.round(Math.min(Math.max(width / 2, width - SIDE_FELT_MIN), Math.max(SEVEN_CARDS_W, Math.min(panelMax, width * 0.45))))
    : width;
  return {
    side,
    panelW,
    handW: Math.min(panelW, HAND_MAX_W),
    cardMax,
    centreMax: wide ? cardMax : CARD_W_MAX,
  };
}

export interface HandLayout {
  cardW: number;
  cardH: number;
  /** Décalage d'une carte à la suivante : ce qu'il en reste à toucher. */
  step: number;
  /** Inclinaison des cartes de bord, en degrés. */
  angle: number;
  /** Rayon de l'arc que suivent les cartes. */
  radius: number;
  /** De combien une carte choisie sort de l'éventail, dans son propre axe. */
  lift: number;
  /** De la première à la dernière carte, inclinaison non comprise. */
  width: number;
  /** Encombrement réel, coins inclinés et cartes choisies compris. */
  span: number;
  height: number;
}

/** Le liseré d'une carte choisie : il fait partie de ce qu'on voit au bord. */
const SELECTED_RING = 3.5;
/** Air gardé entre l'éventail et chaque bord de son panneau. */
const HAND_MARGIN = EDGE + SELECTED_RING;
/** En dessous, ce ne serait plus un éventail mais une rangée. */
const TILT_MIN = 3.5;
/** Au-dessus, une carte se lit sans peine : autant garder un bel éventail. */
const HAND_ROOMY = 80;
/** L'index d'un dix, le plus large, et jusqu'où il descend : en part de la largeur de carte. */
const INDEX_W = 0.6;
const INDEX_BOTTOM = CARD_RATIO - 0.37;
/** De combien une carte choisie se lève, en part de sa hauteur. */
const LIFT = 0.24;
const HAND_CARDS_MAX = 7;

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Ce qu'une carte inclinée autour de son pied, puis levée, occupe d'un côté de son axe. */
function fanEdge(cardW: number, degrees: number): number {
  const a = radians(degrees);
  return cardW * CARD_RATIO * (1 + LIFT) * Math.sin(a) + (cardW / 2) * Math.cos(a);
}

/**
 * L'éventail de la main, coins compris.
 *
 * Il se calculait sur des cartes droites. Or celles des bords sont inclinées, et
 * leur coin haut sort de la boîte : à sept cartes, l'index de la première était
 * rogné sur un iPhone SE et la page s'élargissait de vingt pixels. Puis il
 * s'arrêtait à six pixels du bord, et semblait encore tomber de l'écran.
 *
 * On cède l'inclinaison d'abord, puis la taille, et l'écart entre deux cartes en
 * tout dernier : c'est lui que vise le doigt. À sept cartes, il garde ses 44 px
 * dès 360 px de large ; sur 320, même des cartes droites n'y tiendraient pas.
 */
export function handLayout(panelW: number, cardMax: number, count: number): HandLayout {
  const n = Math.max(1, count);
  const room = panelW - HAND_MARGIN * 2;
  // 4° par carte, plafonné : au-delà de 26° l'éventail mange trop de hauteur
  // sur un téléphone, et les cartes des extrémités se couchent.
  const open = n > 1 ? Math.min(26, n * 4) / 2 : 0;
  const share = n > 5 ? 0.44 : n > 3 ? 0.58 : 0.72;

  /** Le pas qu'il faut au doigt, à l'œil, et pour lire l'index que la voisine découvre. */
  const stepFor = (w: number, degrees: number) => {
    const spread = INDEX_BOTTOM * Math.sin(radians((2 * degrees) / Math.max(1, n - 1)));
    return Math.ceil(Math.max(TOUCH, w * share, w * (INDEX_W - spread)));
  };

  let cardW = cardMax;
  let angle = open;
  let step = 0;
  for (; ; cardW--) {
    angle = open;
    step = stepFor(cardW, angle);
    const span = () => (n - 1) * step + 2 * fanEdge(cardW, angle);
    const flattest = cardW > HAND_ROOMY ? Math.max(TILT_MIN, open / 2) : TILT_MIN;
    while (span() > room && angle > flattest) {
      angle -= 0.5;
      step = stepFor(cardW, angle);
    }
    if (span() <= room) break;
    if (cardW <= HAND_W_MIN) {
      // Plus rien d'autre à céder : sept cartes sur un écran de 320 px.
      step = Math.max(0, (room - 2 * fanEdge(cardW, angle)) / Math.max(1, n - 1));
      break;
    }
  }

  const cardH = cardW * CARD_RATIO;
  // Loin sous la main, pour une courbure douce plutôt qu'une roue.
  const radius = cardH * 3;
  const lift = cardH * LIFT;
  /*
   * Le creux de l'arc fait descendre les cartes des bords, et leur inclinaison
   * pousse leur coin bas sous leur propre boîte. Sans les compter, elles
   * recouvraient le texte d'aide.
   */
  const dip = radius * (1 - Math.cos(radians(angle)));
  const corner = (cardW / 2) * Math.sin(radians(angle));

  return {
    cardW,
    cardH,
    step,
    angle,
    radius,
    lift,
    width: (n - 1) * step + cardW,
    span: (n - 1) * step + 2 * fanEdge(cardW, angle),
    height: Math.ceil(cardH + lift + dip + corner),
  };
}

/**
 * La hauteur gardée à la main, quel que soit le nombre de cartes.
 *
 * Elle suivait l'éventail du moment, et le tapis prend ce qu'elle laisse : à
 * chaque pose et à chaque pioche, toute la table glissait — de quatre pixels en
 * général, de cinquante quand la septième carte partait sur un petit téléphone.
 */
export function handHeight(panelW: number, cardMax: number): number {
  const counts = Array.from({ length: HAND_CARDS_MAX }, (_, i) => i + 1);
  return Math.max(...counts.map((n) => handLayout(panelW, cardMax, n).height));
}

export interface Size {
  width: number;
  height: number;
}

/**
 * La taille réelle d'un élément, suivie en continu.
 *
 * Une référence **rappelée**, pas une référence muette. L'effet ne dépendait de
 * rien et lisait `ref.current` : au premier rendu, la table affiche « Connexion
 * à la table… » et le feutre n'existe pas encore, donc l'effet trouvait `null`
 * et abandonnait — pour ne plus jamais se relancer, faute de dépendance. La
 * géométrie restait figée sur la taille par défaut de 360 × 420, quel que soit
 * le téléphone.
 *
 * Sur un grand écran, le défaut est assez proche de la réalité pour que personne
 * ne le remarque. Sur un iPhone SE, dont le feutre ne fait que 226 px de haut,
 * les cartes étaient calculées pour 420 : le tas dépassait de quatre-vingt-huit
 * pixels et le bandeau de tour le coupait en deux.
 *
 * Une référence rappelée redéclenche l'effet à l'apparition du nœud, ce qu'une
 * `RefObject` ne peut pas faire.
 */
export function useElementSize(
  initial: Size,
  onMeasure?: () => void,
): [(node: HTMLDivElement | null) => void, Size] {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState(initial);

  useLayoutEffect(() => {
    if (!node) return;
    const measure = () => {
      // Marges de sécurité déduites : ce qui compte est la place utile.
      const box = getComputedStyle(node);
      const width = node.clientWidth - Number.parseFloat(box.paddingLeft) - Number.parseFloat(box.paddingRight);
      const height = node.clientHeight - Number.parseFloat(box.paddingTop) - Number.parseFloat(box.paddingBottom);
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
      onMeasure?.();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, onMeasure]);

  return [setNode, size];
}

/** Mesure le tapis et recalcule la géométrie quand il change de taille. */
export function useFeltLayout(
  opponents: number,
  cardCap: number,
): [(node: HTMLDivElement | null) => void, FeltLayout] {
  const [insetTop, setInsetTop] = useState(0);
  /*
   * L'encoche se lit sur le document, pas sur le feutre.
   *
   * `env()` n'est utilisable qu'en CSS ; on la fait donc calculer par le
   * navigateur dans une variable, qu'on relit ici en pixels. Mesurée à
   * chaque redimensionnement parce qu'elle change à la rotation — le creux
   * passe du haut au côté.
   */
  const readInset = useCallback(() => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--zz-inset-top');
    setInsetTop(Number.parseFloat(raw) || 0);
  }, []);
  const [setNode, size] = useElementSize({ width: 360, height: 420 }, readInset);

  // Mémoïsée : la géométrie ne dépend que de la taille et du nombre de joueurs,
  // alors que le composant se rend à chaque coup joué.
  const layout = useMemo(
    () => computeLayout(size.width, size.height, opponents, insetTop, cardCap),
    [size.width, size.height, opponents, insetTop, cardCap],
  );
  return [setNode, layout];
}
