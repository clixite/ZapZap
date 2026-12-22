import type { ZapVariants } from '@zapzap/shared';
import { plurals } from '../plural';

const plural = plurals('fr');

/** Ce qui se compte dans le jeu, avec son nombre. */
const count = {
  point: plural({ one: '# point', other: '# points' }),
  card: plural({ one: '# carte', other: '# cartes' }),
  player: plural({ one: '# joueur', other: '# joueurs' }),
  round: plural({ one: '# manche', other: '# manches' }),
  game: plural({ one: '# partie', other: '# parties' }),
};

const SUITS: Record<string, string> = { S: 'pique', H: 'cœur', D: 'carreau', C: 'trèfle' };
const RANKS: Record<number, string> = { 1: 'As', 11: 'Valet', 12: 'Dame', 13: 'Roi' };

/**
 * Le français : la langue de référence.
 *
 * Ce fichier définit le contrat. `Messages = typeof fr` : toute autre langue
 * doit fournir exactement les mêmes clés, avec les mêmes signatures — un
 * paramètre oublié dans une traduction ne compile pas. C'est ce garde-fou qui
 * rend tenable la maintenance de vingt-quatre langues, et il vaut mieux qu'une
 * relecture : personne ne relit vingt-quatre fichiers.
 *
 * Les valeurs sont des chaînes quand le texte est fixe, des fonctions quand il
 * dépend de quelque chose. Une fonction plutôt qu'un gabarit à trous parce que
 * les langues ne placent pas leurs mots dans le même ordre, et que le pluriel
 * ne se décide pas de la même façon partout — le russe et le polonais en ont
 * trois formes. Chaque langue garde la main sur sa phrase entière.
 */
export const fr = {
  language: 'Langue',

  /* Accueil ------------------------------------------------------- */
  home: {
    tagline: 'Défaussez, annoncez, le plus bas gagne.',
    myProfile: (pseudo: string) => `Mon profil — ${pseudo}`,
    ongoing: 'Mes parties en cours',
    yourTurn: 'À vous de jouer',
    waitingFor: (pseudo: string) => `En attente de ${pseudo}`,
    inLobby: 'Au salon',
    roundOver: 'Manche terminée',
    paused: 'En pause — un robot joue',
    expelled: (code: string) => `Table ${code}\u00a0: vous avez été exclu, plus de 24 heures sans jouer.`,
    endedByExpulsion: (code: string, pseudo: string) => `Table ${code}\u00a0: partie terminée, ${pseudo} a été exclu pour absence.`,
    gameLine: (round: number, players: number, score: number) =>
      `Manche ${round} · ${count.player(players)} · ${score}/100 pt`,
    playNow: 'Jouer maintenant',
    playNowDetail: 'On vous place à une table ouverte. S’il n’y en a pas, on ouvre la vôtre\u00a0: attendez du monde, ou commencez avec des robots.',
    withFriends: 'Entre amis',
    createTable: 'Créer une table',
    createTableDetail: 'Vous recevez un code à envoyer par WhatsApp ou SMS — et vous choisissez les règles.',
    gotCode: 'On vous a envoyé un code\u00a0?',
    enter: 'Entrer',
    againstBots: 'S’entraîner contre deux robots',
    openTables: 'Tables ouvertes en ce moment',
    tableOf: (pseudo: string) => `Table de ${pseudo} · ouverte à tous`,
    howToPlay: 'Comment on joue',
    history: 'Historique',
  },

  /* Compte -------------------------------------------------------- */
  signIn: {
    intro: 'Choisissez un nom, on joue tout de suite.',
    invited: (code: string) => `Vous êtes invité à la table ${code}. Choisissez un nom et entrez.`,
    pseudo: 'Votre pseudo',
    avatar: 'Votre avatar',
    avatarNamed: (glyph: string) => `Avatar ${glyph}`,
    go: 'C’est parti',
    failed: 'Impossible de créer le compte. Réessayez.',
  },

  /* Salon --------------------------------------------------------- */
  lobby: {
    connecting: 'Connexion au salon…',
    mainMenu: '← Menu principal',
    profile: 'Profil',
    inviteTitle: 'Invitez vos amis',
    inviteDetail: 'Envoyez-leur ce code\u00a0: ils l’entrent à l’accueil et arrivent ici.',
    hostRuns: (pseudo: string) => `${pseudo} règle la partie et donne le coup d’envoi.`,
    theHost: 'L’hôte',
    players: (count: number, max: number) => `Joueurs ${count}/${max}`,
    host: 'hôte',
    you: 'vous',
    remove: 'retirer',
    removeNamed: (pseudo: string) => `Retirer ${pseudo}`,
    addBot: '+ Ajouter un robot',
    settings: 'Réglages',
    start: 'Commencer',
    needPlayers: (min: number) => `Il faut ${min} joueurs`,
    waitingHost: 'En attente de l’hôte…',
    leave: 'Quitter la partie',
    whoCanEnter: 'Qui peut entrer',
    onCode: 'Sur code',
    everyone: 'Tout le monde',
    pace: 'Rythme',
    live: 'En direct',
    async: 'Chacun son heure',
    asyncRule: 'Chacun a 24 heures pour jouer. Passé ce délai, il est exclu de la partie\u00a0; en pause, un robot joue à sa place.',
    zapAt: 'On annonce avec au plus',
    points: (n: number) => `${n} points`,
    runs: 'Suites',
    sameSuit: 'Même couleur',
    anySuit: 'Toutes couleurs',
    minRun: 'Suite minimale',
    pickMiddle: 'Prendre au milieu',
    cards: (n: number) => `${n} cartes`,
    rebound: 'Rebond à 50 et 100',
    yes: 'Oui',
    no: 'Non',
    jokers: 'Jokers',
    without: 'Sans',
    with: 'Avec',
    endRule: 'La partie s’arrête dès qu’un joueur dépasse 100 points. Le plus bas score l’emporte.',
  },

  invite: {
    whatsapp: 'WhatsApp',
    sms: 'SMS',
    share: 'Partager…',
    copy: 'Copier le lien',
    copied: 'Copié ✓',
    // Le message part chez l'invité : il est dans la langue de celui qui
    // invite, la seule qu'on connaisse — et celle qu'ils parlent entre eux.
    text: (code: string) => `Rejoins ma partie de ZapZap ⚡ Code ${code}`,
  },

  /* Ajouter à l'écran d'accueil ------------------------------------ */
  install: {
    title: 'Mettez ZapZap sur votre écran d’accueil',
    detail:
      'Le jeu s’ouvre alors en plein écran, sans barre d’adresse — et se retrouve d’un seul geste.',
    iosBefore: 'Touchez ',
    iosAfter: ' dans Safari, au besoin sous «\u00a0•••\u00a0», puis «\u00a0Sur l’écran d’accueil\u00a0». Le jeu s’ouvrira en plein écran.',
    action: 'Ajouter',
    dismiss: 'Masquer cette suggestion',
  },

  /* Table --------------------------------------------------------- */
  table: {
    connecting: 'Connexion à la table…',
    backHome: 'Retour à l’accueil',
    menu: 'Menu de la partie',
    yourHand: 'Votre main',
    stock: 'Pioche',
    discard: 'Défausse',
    turnedUp: 'Carte retournée',
    youPlayed: 'Vous avez posé',
    cardsLeft: count.card,
    headOrTail: 'Tête ou queue',
    takeable: 'À prendre',
    drawBlind: (n: number) =>
      `Piocher à l’aveugle, ${plural({ one: '# carte restante', other: '# cartes restantes' })(n)}`,
    yourDeal: 'À vous de donner',
    theirDeal: (pseudo: string) => `${pseudo} choisit la donne`,
    roundOver: 'Manche terminée',
    yourTurnDiscard: 'À vous',
    yourTurnDraw: 'À vous — piochez une carte',
    theirTurn: (pseudo: string) => `Au tour de ${pseudo}`,
    heDiscards: 'défausse',
    heDraws: 'pioche',
    youPlayedShort: 'vous avez posé',
    pausedBanner: 'En pause — un robot joue pour vous',
    resume: 'reprendre',
    discardAction: 'Défausser',
    chooseCards: 'Choisissez une carte, un ensemble ou une suite.',
    handWorth: (n: number) => `Votre main vaut ${count.point(n)}.`,
    zap: (n: number) => `ZapZap\u00a0! (${n} pt)`,
    seenCards: 'Voir les cartes déjà passées',
    react: 'Envoyer une réaction',
    reactions: 'Réactions',
    reactionNamed: (glyph: string) => `Réaction ${glyph}`,
    mute: 'Couper le son',
    unmute: 'Réactiver le son',
    secondsLeft: (n: number) => `${n} s avant que le tour ne se joue tout seul`,
    playBefore: (when: string) => `Jouez avant ${when}, sinon vous êtes exclu`,
    hasUntil: (pseudo: string, when: string) => `${pseudo} a jusqu’à ${when} pour jouer`,
    dealer: 'Donneur',
    paused: 'PAUSE',
    eliminated: 'éliminé',
    left: 'parti',
    expelled: 'exclu',
    deletedPlayer: 'Compte supprimé',
    pt: (n: number) => `${n} pt`,
    seatSummary: (pseudo: string, cards: number, score: number) =>
      `${pseudo}, ${count.card(cards)} en main, ${count.point(score)}`,
    myScore: (n: number, max: number) => `${n}/${max}`,
    myScoreSpoken: (n: number, left: number) => `Votre score\u00a0: ${count.point(n)}, ${left} avant l’élimination`,
    nearOut: (n: number) => `, à ${count.point(n)} de l’élimination`,
    canZap: ' — peut annoncer',
    itsTheirTurn: ', c’est son tour',
    isPaused: ', en pause, un robot joue à sa place',
    hasLeft: ', a quitté la partie',
    wasExpelled: ', exclu pour absence',
    isEliminated: ', éliminé',
  },

  /* Le tapis --------------------------------------------------------- */
  felt: {
    // Pourquoi la carte du milieu ne se prend pas : dit au moment où on la touche.
    onlyEnds: 'Dans une suite, on ne prend que la première ou la dernière carte.',
    // La même règle quand l’hôte a ouvert toute la suite, puis la question posée devant une suite dépliée.
    anyCard: 'Dans une suite, on prend la carte qu’on veut.',
    pickOne: 'Quelle carte prenez-vous\u00a0?',
    // ZapZap armé : ce qu'on demande, et ce qu'on risque. Deux lignes courtes,
    // dans un bouton qui ne doit pas grandir sous le doigt.
    confirm: 'Confirmer\u00a0?',
    atStake: (n: number) => `${n} pt — raté = +30`,
  },

  /* La main et ses combinaisons ------------------------------------ */
  hand: {
    bySuit: 'Couleurs',
    byRank: 'Rangs',
    sortToRank: 'Trier ma main par rang, pour voir les ensembles',
    sortToSuit: 'Trier ma main par couleur, pour voir les suites',
    dealing: 'La donne arrive…',
    yourHand: 'Votre main',
    single: 'Carte seule',
    set: 'Ensemble',
    run: 'Suite',
    dropped: (kind: string, value: number) =>
      `${kind} — ${plural({ one: '# point lâché', other: '# points lâchés' })(value)}`,
    choose: 'Choisissez une carte, un ensemble ou une suite.',
    worth: (n: number) => `Votre main vaut ${count.point(n)}.`,
    whyJoker: 'Un joker se pose seul, ou par paire de jokers.',
    whyFour: 'Quatre cartes au maximum pour un carré.',
    whyPair: 'Deux cartes ne font une paire que si elles ont le même rang.',
    whySuit: 'Une suite doit être d’une seule couleur.',
    whyAce: 'L’As est bas\u00a0: A-2-3 oui, Dame-Roi-As non.',
    whyGap: 'Il manque une carte pour que la suite se tienne.',
  },

  theme: {
    cardBack: 'Dos de carte',
    cardBackDetail: 'C’est ce que vous regardez le plus longtemps. Chacun choisit le sien.',
    fourColours: 'Couleurs distinctes',
    fourColoursDetail:
      'Pique et trèfle en noir et vert, cœur en rouge, carreau en bleu — le paquet à quatre couleurs des jeux de cartes, pour qui ne distingue pas le rouge du noir.',
    names: {
      storm: 'Orage',
      volt: 'Éclair',
      flash: 'Foudre',
      ink: 'Encre',
      paper: 'Papier',
    },
  },

  tutorial: {
    title: 'Comment on joue',
    stepOf: (a: number, b: number) => `Étape ${a} sur ${b}`,
    skip: 'Passer',
    next: 'Suivant',
    play: 'Jouer',
    goal: 'Le but\u00a0: la main la plus faible',
    goalBody: 'Chaque carte vaut ses points — l’As 1, les figures 10. On ne cherche pas à gagner des cartes, on cherche à s’en débarrasser.',
    turn: 'Votre tour\u00a0: posez, puis piochez',
    turnBody: (min: number, same: boolean) =>
      `Vous posez une carte seule, un ensemble de même rang, ou une suite d’au moins ${min} cartes ${same ? 'de même couleur' : 'de toutes couleurs'}. Une seule combinaison par tour.`,
    draw: 'On repioche toujours une carte',
    drawBody: (open: boolean) =>
      `À la pioche, à l’aveugle, ou dans la défausse du tour précédent — ${open ? 'n’importe quelle carte d’une suite' : 'la tête ou la queue d’une suite'}. Jamais votre propre défausse.`,
    call: 'ZapZap\u00a0: le pari',
    callBody: (n: number) =>
      `Main à ${n} points ou moins, en début de tour\u00a0: vous annoncez. Personne en dessous, vous marquez 0. Quelqu’un vous égale ou vous bat, vous prenez 30.`,
  },

  push: {
    title: 'Notifications',
    detail: 'Un mot quand c’est à vous, quand vous allez être exclu ou que la partie se termine, uniquement dans les parties «\u00a0chacun son heure\u00a0». Jamais pendant une partie en direct.',
    on: 'Activer les notifications',
    off: 'Désactiver',
    blocked: 'Votre navigateur les a bloquées pour ce site. Réactivez-les dans ses réglages.',
  },

  leaderboard: {
    title: 'Classement entre vous',
    detail: 'Les gens avec qui vous avez fini des parties. Le score moyen le plus bas est le meilleur.',
    you: 'vous',
    wins: plural({ one: 'victoire', other: 'victoires' }),
    line: (g: number, s: number) => `${count.game(g)} · ${s} pt en moyenne`,
  },

  /* Menu de la table ---------------------------------------------- */
  menu: {
    resume: 'Reprendre la partie',
    pause: 'Faire une pause',
    pauseDetail: 'Un robot joue vos tours jusqu’à votre retour. Il n’annoncera jamais à votre place.',
    unpause: 'Reprendre ma place',
    unpauseDetail: 'Un robot joue vos tours en ce moment.',
    mainMenu: 'Retour au menu principal',
    mainMenuInGame: 'Votre place vous attend. Vous la retrouverez dans «\u00a0Mes parties en cours\u00a0».',
    mainMenuLobby: 'Vous gardez votre place à cette table.',
    rules: 'Les règles',
    profile: 'Mon profil',
    quit: 'Quitter définitivement la partie',
    quitConfirm: 'Quitter définitivement',
    quitInGame: 'Vous sortez de cette partie. Elle continue sans vous, et votre score reste au tableau.',
    quitLobby: 'Vous quittez cette table.',
    cancel: 'Annuler',
    close: 'Fermer le menu',
  },

  /* La donne ------------------------------------------------------ */
  deal: {
    question: 'Combien de cartes pour tout le monde\u00a0? Vous vous servez pareil.',
    you: ' (vous)',
    yourChoice: 'À vous de donner',
    explain: 'Court, c’est une course. Long, c’est de quoi construire.',
    waiting: (pseudo: string) => `${pseudo} choisit combien de cartes distribuer…`,
  },

  /* Décompte de manche -------------------------------------------- */
  recap: {
    seeResult: 'Voir le résultat de la partie',
    callWon: 'Réussi\u00a0!',
    callLost: 'Contré\u00a0!',
    youSucceeded: 'Annonce réussie\u00a0!',
    youFailed: 'Annonce ratée',
    beatenBy: (n: number, pseudo: string) =>
      `${plural({ one: 'Un joueur fait', other: '# joueurs font' })(n)} aussi bien ou mieux. ${pseudo} prend 30.`,
    stuck: 'Manche bloquée',
    stuckDetail: 'Personne n’a annoncé\u00a0: chacun compte sa main.',
    success: (pseudo: string) => `${pseudo} réussit son annonce`,
    successDetail: (n: number) => `${count.point(n)} en main, personne en dessous.`,
    failed: (pseudo: string) => `${pseudo} est contré`,
    announces: 'annonce',
    counters: 'contre',
    inHand: (n: number) => `${n} en main →`,
    emptyHand: 'Main vide',
    next: 'Manche suivante',
    waitingHost: 'En attente de l’hôte…',
  },

  /* Fin de partie -------------------------------------------------- */
  gameOver: {
    title: 'Partie terminée',
    winner: (pseudo: string) => `${pseudo} l’emporte`,
    youWin: 'Vous gagnez\u00a0!',
    // À égalité. `names` est déjà une liste dans la langue : « Bob, Chloé et Volt ».
    sharedWin: 'Victoire partagée',
    tiedWith: (names: string) => `Vous gagnez à égalité avec ${names}`,
    tiedWinners: (names: string) => `${names} l’emportent`,
    rank: (n: number) => `${n}e`,
    first: '1er',
    rematch: 'Revanche — même table',
    home: 'Retour à l’accueil',
    share: 'Partager le résultat',
    shared: 'Partagé',
    // La carte partagée part sur WhatsApp : elle est dans la langue de celui
    // qui partage, la seule que l'on connaisse au moment de la dessiner.
    cardTitle: (rounds: number) => `Partie terminée — ${count.round(rounds)}`,
    cardText: (url: string) => `On vient de finir une partie de ZapZap ⚡ ${url}`,
    roundsPlayed: plural({ one: '# manche jouée', other: '# manches jouées' }),
    you: 'vous',
    points: (n: number) => `${n} pt`,
    outSuffix: ' · éliminé',
    expelledSuffix: ' · exclu pour absence',
  },

  /* Cartes passées -------------------------------------------------- */
  passed: {
    title: 'Cartes déjà passées',
    detail: 'Ce que la table a vu passer depuis le début de la manche.',
    none: 'Rien n’est encore passé.',
    close: 'Fermer',
    loading: 'Lecture du journal…',
    reshuffled:
      'La pioche a été remélangée\u00a0: les cartes tombées avant y sont revenues, les comptes repartent.',
    remaining: 'Ce qui court encore',
    remainingDetail:
      'Par rang, ce qui n’est pas enterré\u00a0: en main, à la pioche, ou encore ramassable.',
    rankLeft: (left: number, total: number) => `${left} sur ${total} encore en jeu`,
    known: 'Ce qu’on sait des mains',
    knownDetail:
      'Cartes ramassées dans la défausse, sous les yeux de tous, et pas encore reposées.',
    buried: (n: number) => `Enterré — ${count.card(n)}`,
  },

  /* Journal en direct ---------------------------------------------- */
  feed: {
    joined: (pseudo: string) => `${pseudo} rejoint la table`,
    leftTable: (pseudo: string) => `${pseudo} quitte la table`,
    expelled: (pseudo: string) => `${pseudo} est exclu pour absence`,
    youDeal: (n: number) => `Vous donnez ${n} cartes`,
    deals: (pseudo: string, n: number) => `${pseudo} donne ${n} cartes`,
    plays: (pseudo: string, cards: string) => `${pseudo} pose ${cards}`,
    drawsBlind: (pseudo: string) => `${pseudo} pioche à l’aveugle`,
    youTake: (card: string) => `Vous ramassez le ${card}`,
    takes: (pseudo: string, card: string) => `${pseudo} ramasse le ${card}`,
    zapWon: (pseudo: string) => `${pseudo} annonce ZapZap — réussi\u00a0!`,
    zapLost: (pseudo: string) => `${pseudo} annonce ZapZap — contré\u00a0!`,
    eliminated: (pseudo: string) => `${pseudo} est éliminé`,
    disconnected: (pseudo: string) => `${pseudo} a perdu la connexion`,
    reconnected: (pseudo: string) => `${pseudo} est de retour`,
    away: (pseudo: string) => `${pseudo} fait une pause — un robot joue à sa place`,
    back: (pseudo: string) => `${pseudo} reprend sa place`,
    newHost: (pseudo: string) => `${pseudo} devient l’hôte`,
    reacts: (pseudo: string) => `${pseudo} réagit`,
  },

  /* Profil --------------------------------------------------------- */
  profile: {
    title: 'Mon profil',
    back: '← Menu principal',
    identity: 'Identité',
    pseudo: 'Pseudo',
    avatar: 'Avatar',
    photo: 'Choisir une photo',
    save: 'Enregistrer',
    saved: 'Enregistré ✓',
    email: 'Votre e-mail',
    sendLink: 'M’envoyer un lien',
    sending: 'Envoi…',
    sent: 'Lien envoyé — regardez vos e-mails.',
    stats: 'Mes statistiques',
    gamesPlayed: 'Parties jouées',
    wins: 'Victoires',
    zapsWon: 'Annonces réussies',
    zapsLost: 'Annonces contrées',
    danger: 'Supprimer mon compte',
    dangerDetail: 'Efface le compte, les statistiques et l’historique. Sans retour.',
    confirmDelete: 'Confirmer la suppression',
    cancel: 'Annuler',
    photoLabel: 'Changer la photo de profil',
    photoBadge: 'photo',
    pseudoLabel: 'Votre pseudo',
    removePhoto: 'Retirer la photo, garder l’avatar dessiné',
    avatarGroup: 'Votre avatar',
    avatarNamed: (emoji: string) => `Avatar ${emoji}`,
    saveAccount: 'Sauvegarder mon compte',
    linkedTo: 'Compte rattaché à',
    linkedDetail: 'Vos parties vous suivent sur tous vos appareils.',
    noEmail:
      'Sans e-mail, ce compte ne s’ouvre que depuis un appareil où il est déjà ouvert. Un lien magique — pas de mot de passe — le rend récupérable partout.',
    emailPlaceholder: 'vous@exemple.be',
    emailLabel: 'Votre adresse e-mail',
    send: 'Envoyer',
    linkSent: 'Lien envoyé\u00a0! Ouvrez votre boîte mail sur cet appareil.',
    redZone: 'Zone rouge',
    deleteWarning:
      'Nous effaçons votre photo, votre e-mail, vos notifications, vos statistiques et votre historique. Vos parties en cours sont abandonnées, et votre nom disparaît chez vos adversaires. C’est définitif. Nos copies de secours peuvent encore contenir ces données.',
    confirmDeleteFinal: 'Confirmer la suppression définitive',
    keepMyAccount: 'Non, je garde mon compte',
  },

  /*
   * Le nom parlé des cartes ------------------------------------------
   *
   * Un lecteur d'écran ne lit pas « ♠ ». C'est le seul texte que le joueur
   * aveugle reçoit pour chaque carte de sa main, de la défausse et de
   * l'abattage : le laisser en français revenait à rendre le jeu injouable
   * dans toute autre langue pour ceux qui en dépendent le plus.
   */
  card: {
    ranks: RANKS,
    joker: 'Joker, 0 point',
    name: (rank: number, suit: string) => `${RANKS[rank] ?? rank} de ${SUITS[suit] ?? suit}`,
    named: (name: string, value: number) => `${name}, ${value} point${value > 1 ? 's' : ''}`,
  },

  // Ce que dit le lecteur d’écran pendant une partie, et que l’écran montre autrement.
  // Des phrases courtes : elles s’enchaînent, et le joueur attend la fin pour jouer.
  spoken: {
    table: (code: string) => `Table ${code}`,
    lobby: (code: string) => `Salon ${code}`,
    joker: 'Joker',
    yourDiscard: 'À vous de défausser.',
    canZap: (n: number) => `Votre main vaut ${n} point${n > 1 ? 's' : ''}, vous pouvez annoncer ZapZap.`,
    yourDraw: 'À vous de piocher.',
    takeable: (cards: string) => `À prendre\u00a0: ${cards}.`,
    drew: (card: string) => `Vous piochez ${card}.`,
    took: (card: string) => `Vous prenez ${card}.`,
    playsTakes: (pseudo: string, cards: string, card: string) => `${pseudo} pose ${cards} et prend ${card}.`,
    takes: (pseudo: string, card: string) => `${pseudo} prend ${card}.`,
    playedForYou: (cards: string) => `Posé à votre place\u00a0: ${cards}.`,
    announces: (pseudo: string) => `${pseudo} annonce ZapZap.`,
    youAnnounce: 'Vous annoncez ZapZap.',
    confirmZap: 'Appuyez encore une fois pour annoncer ZapZap. Raté, c’est 30 points de plus.',
    score: (n: number) =>
      n === 0 ? 'Vous ne prenez aucun point.' : `Vous prenez ${n} point${n > 1 ? 's' : ''}.`,
    total: (n: number) => `Votre total\u00a0: ${n} point${n > 1 ? 's' : ''}.`,
    hurry: (n: number) => `Plus que ${n} secondes pour jouer.`,
    take: (card: string) => `Prendre\u00a0: ${card}`,
  },

  /*
   * Les règles ------------------------------------------------------
   *
   * En données plutôt qu'en JSX : c'est le seul écran entièrement fait de
   * prose, et le laisser dans le composant revenait à ne jamais le traduire.
   * Trois marques suffisent à porter la mise en forme sans balise :
   * `**gras**`, un `~` en tête pour une remarque en retrait, un `!` pour le
   * point à retenir, un `-` pour une puce. Le traducteur écrit des phrases,
   * pas du balisage.
   */
  rules: {
    back: '← Retour',
    title: 'Comment on joue',
    subtitle: 'De 2 à 6 joueurs, 20 à 40 minutes.',
    sections: (v: ZapVariants) => [
      {
        title: 'Le but',
        body: [
          'Contrairement à la belote ou au whist, on ne cherche pas à faire des levées. On cherche à avoir la main la plus faible, pour pouvoir annoncer **ZapZap** avant les autres.',
          'La partie s’arrête dès qu’un joueur dépasse 100 points — pour tout le monde en même temps. Le plus bas score l’emporte, et on en relance une. À égalité, la victoire est partagée.',
        ],
      },
      {
        title: 'Ce que valent les cartes',
        body: [
          'As\u00a0: 1 point. De 2 à 10\u00a0: leur valeur. Valet, Dame, Roi\u00a0: 10 points. Joker\u00a0: 0.',
          '~Cette valeur ne sert qu’au décompte. Elle n’a aucune influence sur ce que vous pouvez poser — c’est le rang qui compte. Un Roi et une Dame valent 10 tous les deux, ils ne font pas une paire pour autant.',
        ],
      },
      {
        title: 'La donne',
        body: [
          'À chaque manche, le donneur choisit combien de cartes distribuer, entre 3 et 7 — **le même nombre pour tout le monde, lui compris**. La donne tourne vers la gauche, chacun exerce ce pouvoir à son tour.',
          '~Court, la manche est une course à qui descend le premier. Long, il y a de quoi construire des suites et lâcher gros d’un coup — mais beaucoup à encaisser si quelqu’un annonce.',
        ],
      },
      {
        title: 'Votre tour\u00a0: deux actions',
        body: [
          `**1. Défaussez.** Une carte seule, un ensemble (paire, brelan, carré), ou une suite d’au moins ${v.minRun} cartes ${v.sameSuitRuns ? 'de même couleur' : 'de toutes couleurs'}. L’As est bas\u00a0: A-2-3 est une suite, Dame-Roi-As non. Une seule combinaison par tour.`,
          `**2. Repiochez exactement une carte.** À la pioche, à l’aveugle, ou dans la défausse du tour précédent. ${v.pickMiddle ? 'Sur une suite ou un ensemble, n’importe laquelle.' : 'Sur une suite, seulement la carte de tête ou de queue. Sur un ensemble, n’importe laquelle.'}`,
          '~Vous repiochez toujours, même si vous venez de vider votre main. Il est donc impossible de finir un tour sans carte — et une main sans combinaison ne raccourcit jamais.',
        ],
      },
      {
        title: 'L’annonce',
        body: [
          `En début de tour, avant de défausser, si votre main vaut ${v.zapThreshold} points ou moins\u00a0: vous pouvez annoncer. Tout le monde abat son jeu.`,
          '**Personne en dessous\u00a0?** Vous marquez 0, chacun marque le total de sa main.',
          '**Quelqu’un fait aussi bien ou mieux\u00a0?** Vous prenez 30 points. Ceux qui vous battent marquent 0, les autres leur main.',
          `!L’égalité profite toujours au contre-attaquant, jamais à l’annonceur. Annoncer à ${v.zapThreshold} pile est un vrai pari.`,
        ],
      },
      ...(v.rebound
        ? [
          {
            title: 'Le rebond',
            body: [
              'Si votre score tombe **exactement** sur 50, il redescend à 25. S’il tombe exactement sur 100, il redescend à 50 et vous n’êtes pas éliminé.',
              '~C’est ce qui relance les parties qui s’enlisent — et il arrive qu’on cherche à prendre exactement le nombre de points qui sauve.',
            ],
          },
          ]
        : []),
      {
        title: 'Quelques réflexes',
        body: [
          '-Purgez les figures en priorité. Trois figures, c’est 30 points si quelqu’un annonce.',
          '-Piochez à l’aveugle par défaut. Prendre dans la défausse renseigne toute la table sur ce que vous construisez.',
          `-Comptez les cartes des autres. Un joueur qui pose trois cartes par tour et n’en remonte qu’une descend vite\u00a0: n’annoncez pas à ${v.zapThreshold} contre lui.`,
          '-Ne gardez jamais une combinaison pour plus tard. Une paire de Rois, c’est 20 points qui dorment.',
          '-Quand vous donnez, servez court si vous menez au score.',
        ],
      },
      {
        title: 'Bon à savoir',
        body: [
          '~L’application ne vous laisse jamais jouer un coup illégal\u00a0: pas d’annonce hors tour, pas de combinaison invalide, donc aucune des pénalités de maladresse du jeu sur table. Si une manche se bloque — cela arrive quand plus personne ne peut apparier ses cartes — elle se termine d’elle-même au bout d’un long moment\u00a0: chacun compte sa main, sans pénalité.',
        ],
      },
    ],
  },

  /* Historique ----------------------------------------------------- */
  history: {
    title: 'Historique',
    back: '← Menu principal',
    empty: 'Aucune partie terminée pour l’instant.',
    emptyDetail: 'Vos parties apparaîtront ici dès la première fin de partie.',
    players: (n: number) => `${n} joueurs`,
    youRanked: (rank: number) => (rank === 1 ? 'Victoire' : `${rank}e place`),
    backShort: '← Retour',
    yourGames: 'Vos parties',
    tileGames: plural({ one: 'partie', other: 'parties' }),
    tileWins: plural({ one: 'victoire', other: 'victoires' }),
    tileZaps: (won: number, called: number) => `annonces réussies (${won}/${called})`,
    loading: 'Chargement…',
    none: 'Aucune partie terminée pour l’instant. La première victoire n’attend que vous.',
    won: 'Victoire',
    ranked: (rank: number, total: number) => `${rank}ᵉ sur ${total}`,
    home: 'Retour à l’accueil',
  },

  /*
   * Session -----------------------------------------------------------
   *
   * Ce que l'application dit d'elle-même quand le serveur se tait. L'écran
   * d'attente rassure avant d'expliquer : le compte est là, rien à refaire.
   */
  session: {
    recovering: 'On retrouve votre compte',
    recoveringDetail:
      'Le serveur ne répond pas pour l’instant, ou vous êtes hors connexion. Votre compte n’est pas perdu, et on réessaie tout seul.',
    notKept:
      'Ce navigateur n’enregistre rien. Vous pouvez jouer, mais votre compte sera perdu dès que vous fermerez ou rechargerez cette page.',
    leftInSafari:
      'Vous jouiez déjà dans Safari\u00a0? Votre compte y est resté. Touchez «\u00a0J’ai déjà un compte\u00a0» pour l’ouvrir ici.',
    retry: 'Réessayer maintenant',
    linkWaiting: 'Le lien ne peut pas encore être vérifié',
    linkWaitingDetail:
      'Le serveur ne répond pas pour l’instant, ou vous êtes hors connexion. Gardez cette page ouverte, on réessaie tout seul.',
    removed: 'Vous avez été retiré de la table.',
    closed: 'Cette table a été fermée.',
    // Écarté pour un temps des tables ouvertes à tous : jusqu’à quand, et ce qui reste possible.
    openTablesPaused: (date: string) =>
      `Par décision de ZapZap, les tables ouvertes à tous vous sont fermées jusqu’au ${date}. Vous pouvez toujours jouer avec vos amis, à une table sur code.`,
    unknownError: 'Quelque chose n’a pas marché. Réessayez.',
    invalidEmail: 'Cette adresse e-mail n’est pas valide.',
    mailDisabled: 'L’envoi d’e-mails n’est pas disponible pour le moment.',
    mailBusy: 'Trop de demandes. Réessayez dans quelques minutes.',
    crashed: 'Cet écran s’est arrêté',
    crashedDetail:
      'Rechargez la page. Si une partie est en cours, elle continue sur le serveur et vous y revenez aussitôt.',
    reload: 'Recharger',
  },

  /* Le même compte sur un autre appareil ------------------------- */
  accountCode: {
    title: 'Retrouver ce compte ailleurs',
    intro:
      'Application installée ou autre téléphone\u00a0: touchez-y «\u00a0J’ai déjà un compte\u00a0», puis recopiez ce code.',
    show: 'Afficher un code',
    warning: 'Il sert une seule fois, pendant dix minutes. Ne le donnez à personne\u00a0: il ouvre votre compte.',
    used:
      'Un code a servi\u00a0: ce compte est maintenant ouvert sur un autre appareil. Si cet appareil n’est pas le vôtre, quelqu’un d’autre peut jouer avec votre compte.',
    haveCode: 'J’ai un code d’un autre appareil',
    haveAccount: 'J’ai déjà un compte',
    where:
      'Là où vous jouez déjà, ouvrez votre profil et touchez «\u00a0Afficher un code\u00a0». Recopiez-le ici.',
    field: 'Code de l’autre appareil',
    open: 'Retrouver mon compte',
    createInstead: 'Créer plutôt un nouveau compte',
    same: 'Ce code ouvre le compte que vous utilisez déjà ici.',
    opens: (name: string, games: number) => `Ce code ouvre un autre compte\u00a0: ${name}, ${count.game(games)}.`,
    here: (name: string, games: number) => `Le compte de cet appareil\u00a0: ${name}, ${count.game(games)}.`,
    playing:
      'Une partie est en cours avec le compte de cet appareil. Si vous le remplacez, vous ne pourrez plus la jouer ici.',
    lost:
      'Remplacer le compte de cet appareil ne le supprime pas, mais vous n’aurez plus aucun moyen de le rouvrir, sauf depuis un autre appareil où il est déjà ouvert.',
    kept: (email: string) => `Le compte de cet appareil est rattaché à ${email}\u00a0: un lien envoyé à cette adresse peut le rouvrir.`,
    keep: (name: string) => `Garder ${name}`,
    replace: (name: string) => `Remplacer par ${name}`,
    erase: (name: string) => `Supprimer aussi le compte ${name}`,
    eraseAndOpen: (mine: string, theirs: string) => `Supprimer ${mine} et ouvrir ${theirs}`,
  },

  devices: {
    explain:
      'Votre compte restera ouvert ici et se fermera partout ailleurs. Pour le rouvrir sur un autre appareil ou dans l’application installée, il faudra un nouveau code.',
    signOut: 'Déconnecter les autres appareils',
    done: 'C’est fait\u00a0: votre compte n’est plus ouvert qu’ici.',
    away:
      'Votre compte a été déconnecté de cet appareil, à partir d’un autre. Pour le retrouver, affichez un code là où il est resté ouvert, puis touchez «\u00a0J’ai déjà un compte\u00a0».',
    awayMail: 'Ou choisissez un nom, puis demandez dans votre profil un lien à votre adresse e-mail.',
    notYet: (date: string) =>
      `Ce compte a été ouvert ici avec un code. Par sécurité, certains gestes ne seront possibles ici qu’à partir du ${date}. Là où ce code a été affiché, ils le sont dès maintenant.`,
    from: (date: string) => `Possible ici à partir du ${date}.`,
  },

  myData: {
    download: 'Télécharger mes données',
    what:
      'Ce que le serveur garde sur vous. Ce fichier ne nomme aucun autre joueur et ne dit pas si l’on vous a signalé.',
    save: 'Enregistrer le fichier',
    look: (name: string) =>
      `Cherchez ${name} dans vos téléchargements. S’il n’y est pas, ce navigateur ne sait pas l’enregistrer\u00a0: essayez sur un autre appareil.`,
  },

  /* Vérification du lien magique ------------------------------------ */
  verify: {
    checking: 'Vérification du lien…',
    another: 'Changer de compte\u00a0?',
    opens: (name: string, games: number) => `Ce lien ouvre un autre compte\u00a0: ${name}, ${count.game(games)}.`,
    invalid: 'Lien invalide ou expiré',
    invalidDetail: 'Un lien magique ne vit que quinze minutes. Redemandez-en un depuis votre profil.',
    home: 'Retour à l’accueil',
  },

  /* Mise à jour et connexion ---------------------------------------- */
  app: {
    reconnecting: 'Reconnexion…',
    updateReady: 'Nouvelle version prête — elle s’installera après la partie',
    loading: 'Un instant…',
  },

  /* Erreurs, par code : le serveur envoie le code, la langue vient d'ici */
  errors: {
    BAD_PHASE: 'Ce n’est pas le moment de faire ça.',
    BAD_STEP: 'Il faut défausser avant de piocher.',
    NOT_HOST: 'Seul l’hôte de la partie peut faire ça.',
    NOT_DEALER: 'C’est au donneur de choisir.',
    NOT_YOUR_TURN: 'Ce n’est pas votre tour.',
    NOT_ENOUGH_PLAYERS: 'Il faut au moins deux joueurs.',
    ROOM_FULL: 'La table est complète.',
    PLAYER_NOT_FOUND: 'Joueur introuvable.',
    ILLEGAL_DEAL_COUNT: 'Il faut distribuer entre 3 et 7 cartes.',
    ILLEGAL_COMBO: 'Cette combinaison n’est pas posable.',
    ILLEGAL_DRAW: 'Cette carte n’est pas disponible.',
    ZAP_TOO_HIGH: 'Votre main est trop forte pour annoncer.',
    ILLEGAL_VARIANT: 'Réglage invalide.',
    ROOM_NOT_FOUND: 'Cette partie n’existe pas ou est terminée.',
    GAME_ALREADY_STARTED: 'La partie a déjà commencé.',
    EXPELLED: 'Vous avez été exclu de cette partie\u00a0: plus de 24 heures sans jouer.',
    ALREADY_IN_ROOM: 'Vous êtes déjà à une table.',
    NOT_IN_ROOM: 'Vous n’êtes à aucune table.',
    NO_OPEN_TABLE: 'Aucune table ouverte pour le moment.',
    TOO_MANY_ROOMS: 'Vous avez déjà plusieurs parties en cours. Finissez-en une d’abord.',
    SERVER_FULL: 'Toutes les tables sont prises. Réessayez dans quelques minutes.',
    RATE_LIMITED: 'Doucement\u00a0! Réessayez dans un instant.',
    INVALID_TOKEN: 'Session expirée, rechargez la page.',
    INVALID_PAYLOAD: 'Requête invalide.',
    INTERNAL: 'Un souci de notre côté. Réessayez.',
    OFFLINE: 'Pas de connexion au serveur.',
    TIMEOUT: 'Le serveur ne répond pas.',
    TOO_MANY_ACCOUNTS:
      'Beaucoup de comptes viennent d’être créés depuis votre connexion. Réessayez dans une minute.',
    ACCOUNT_FAILED: 'Impossible de créer le compte.',
    MAIL_FAILED: 'L’envoi a échoué. Réessayez plus tard.',
    CODE_REFUSED: 'Ce code est faux ou périmé. Vérifiez-le, ou affichez-en un nouveau.',
    CODE_DEVICE:
      'Ce compte a été ouvert ici avec un code il y a moins de trois jours. Faites-le là où ce code a été affiché, ou réessayez plus tard.',
  },

  /* Parcours : du lien reçu à la table, et autour de la manche ---- */
  parcours: {
    // Salon né de « Jouer maintenant » : personne n’attendait, on le dit et on propose de commencer.
    searching: 'On cherche des joueurs…',
    searchingDetail: 'Votre table est ouverte à tous. Attendez du monde, ou commencez avec des robots.',
    startWithBots: 'Commencer avec deux robots',
    orInvite: 'Ou invitez quelqu’un avec ce code',
    // Les règles de la table en une ligne, au salon.
    ruleZap: (n: number) => `Annonce à ${n} points ou moins`,
    ruleRuns: (min: number, same: boolean) => `Suites dès ${min} cartes, ${same ? 'même couleur' : 'toutes couleurs'}`,
    ruleAnyCard: 'Toute carte d’une suite se prend',
    ruleJokers: 'Avec jokers',
    ruleNoRebound: 'Sans rebond',
    editRules: 'Modifier',
    closeRules: 'Replier',
    // Dite seulement aux tables qui jouent avec : voir `classify` dans le moteur.
    jokerRule: 'Deux jokers sont dans le paquet. Ils valent 0, se posent seuls ou tous les deux ensemble, et ne remplacent jamais une autre carte.',
    // En tête des règles, ouvertes depuis une table ; depuis l’accueil, ce sont celles de référence.
    tableRules: 'À cette table',
    defaultRules: 'Ce sont les règles de référence. L’hôte d’une table peut changer le seuil d’annonce, les suites, le rebond et les jokers.',
    // Au salon, pour qui n’a jamais joué : apprendre en attendant, plutôt que pendant son tour.
    newHere: 'Première partie\u00a0?',
    gotIt: 'Compris',
    // Le décompte : deux colonnes étroites, d’où des mots courts.
    recapRound: 'Manche',
    recapTotal: 'Total',
    recapLeft: (n: number) => `reste ${n}`,
    // Règles et profil s’ouvrent par-dessus la table ou le salon : le retour dit où l’on va.
    backToTable: '← Retour à la table',
    backToLobby: '← Retour au salon',
    // Un lien ou un code qui ne mène pas à une chaise : la raison, puis de quoi jouer quand même.
    inviteUnknown: (code: string) => `La table ${code} n’existe plus`,
    inviteUnknownDetail: 'La partie est finie, ou le code comporte une erreur. Demandez-en un nouveau, ou jouez tout de suite.',
    inviteFull: (code: string) => `La table ${code} est complète`,
    inviteFullDetail: 'Une place peut encore se libérer. Réessayez dans un instant, ou jouez à une autre table.',
    inviteStarted: (code: string) => `À la table ${code}, la partie a commencé`,
    inviteStartedDetail: 'On ne s’assoit pas en cours de partie. Demandez le code de la prochaine, ou jouez à une autre table.',
    retry: 'Réessayer',
    // Notifications sur iPhone. Les noms entre guillemets sont ceux qu’affiche iOS, tels que les
    // cite le guide d’Apple dans chaque langue ; `◻` est remplacé par le pictogramme de partage.
    iosWhy: 'Sur iPhone, Safari ne prévient que si ZapZap est sur l’écran d’accueil. Voici comment\u00a0:',
    iosShare: 'Touchez ◻ «\u00a0Partager\u00a0», dans la barre de Safari ou sous «\u00a0•••\u00a0».',
    iosAdd: 'Choisissez «\u00a0Sur l’écran d’accueil\u00a0», puis «\u00a0Ajouter\u00a0».',
    iosOpen: 'Ouvrez ZapZap par sa nouvelle icône\u00a0: ce même bouton, dans votre profil, activera les notifications.',
    // Sous le bouton photo du profil : qui la verra, avant de la choisir.
    photoSeen: 'Votre photo se voit aux tables sur code, par ceux qui y jouent avec vous, puis dans leur classement. À une table ouverte à tout le monde, c’est votre avatar dessiné qui s’affiche.',
    // Celui qu’on a masqué, partout où son nom s’afficherait ; à deux, le second est « Masqué 2 ».
    hiddenPlayer: 'Masqué',
    // Masquer ou signaler quelqu’un : depuis le salon, la table, son menu ou la fin de partie.
    aboutPlayer: (pseudo: string) => `Masquer ou signaler ${pseudo}`,
    aboutPlayers: 'Masquer ou signaler',
    problem: 'Un problème avec un joueur\u00a0?',
    hide: 'Masquer',
    hideDetail: 'Pour vous seul, ici et dans vos prochaines parties\u00a0: un nom et un avatar neutres, sans ses réactions.',
    unhide: 'Ne plus masquer',
    unhideDetail: 'Vous reverrez son nom et son avatar.',
    unhideNamed: (pseudo: string) => `Ne plus masquer ${pseudo}`,
    report: 'Signaler',
    reportWhy: (pseudo: string) => `Pour quelle raison\u00a0? ${pseudo} n’en saura rien.`,
    reasons: { name: 'Nom choquant', photo: 'Photo choquante', behaviour: 'Comportement gênant' },
    // Rien de plus : personne ne regarde encore à cet instant, et l’on ne promet pas de suite.
    reported: 'C’est signalé, merci.',
    // Au profil, pour démasquer quelqu’un qu’on ne croise plus.
    hiddenPlayers: 'Joueurs masqués',
    nobodyHidden: 'Vous ne masquez personne.',
  },
};

export default fr;
