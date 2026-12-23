# Glossaire des treize langues

Un terme du jeu, un mot par langue. Ce fichier ne part pas dans l'application : il sert à
qui écrit ou relit un texte, dans `locales/*.ts`, `server/src/push/messages.ts` et
`server/src/rooms/gameOverNotice.ts`.

- **Mot** : celui qu'on emploie partout, interface, règles, notifications et lecteur d'écran.
- **(?)** : à confirmer par un natif. L'usage est attesté mais partagé, ou la source manque.
- **À écarter** : ce que `client/test/i18n.test.ts` refuse. `mot` cherche le mot entier, sans
  regarder les majuscules ; `mot*` tout ce qui commence ainsi ; `=Mot` cette casse exacte, et
  avec une majuscule, ailleurs qu'en tête de phrase. N'y mettre qu'un mot qui n'a aucun autre
  emploi juste dans l'application. Deux textes échappent au registre : l'invitation
  (`invite.text`), où c'est le joueur qui parle, et le titre du classement
  (`leaderboard.title`), qui parle au groupe.
- Le nom du jeu, celui de l'annonce (ZapZap) et les lettres V, D, R des cartes ne sont pas du
  ressort de ce fichier.

Ce que les notions veulent dire, là où la confusion s'est déjà produite :

- **manche** : d'une donne à une annonce. **Partie** : toutes les manches, jusqu'à 100 points.
- **ensemble** : cartes de même rang, de deux à quatre. Un mot qui veut dire « brelan » ne convient pas.
- **rang** : ce qui fait la paire (Roi, 7). **Points** : ce que la carte coûte. Jamais le même mot.
- **figure** : Valet, Dame, Roi. Jamais « rang ».
- **hôte** : qui a ouvert la table et la règle. **Donneur** : qui distribue cette manche-ci.

## fr — vous

| Notion | Mot | À écarter |
|---|---|---|
| registre | vous | `tu` `toi` `te` `ton` `tes` |
| pioche | pioche | `talon` |
| défausse | défausse, défausser | |
| donneur | donneur | |
| hôte | hôte | |
| manche | manche | |
| partie | partie | |
| annonce | annoncer, annonce | |
| suite | suite | |
| ensemble | ensemble (paire, brelan, carré) | |
| rang / points | rang / points | |
| figure | figure | |
| table ouverte | ouverte à tous / sur code | |
| en direct | en direct | |
| chacun son heure | chacun son heure | |
| rebond | rebond | |
| nom de carte | Roi de cœur | |

« Talon » nomme la pioche dans l'[article Rami][fr-rami] et la défausse dans la
[règle de Phase 10][mattel] : on ne l'emploie pas.

## en — you

| Notion | Mot | À écarter |
|---|---|---|
| registre | you | |
| pioche | stock | |
| défausse | discard pile, to discard | |
| donneur | dealer | |
| hôte | host | |
| manche | round | |
| partie | game | |
| annonce | to call, a call | |
| suite | run | |
| ensemble | set (pair, three of a kind, four of a kind) | |
| rang / points | rank / points | |
| figure | face card (?) | `court card` `court cards` |
| table ouverte | open to anyone / with a code | `open to all` `open to everyone` |
| en direct | live | |
| chacun son heure | everyone in their own time | |
| rebond | bounce | |
| nom de carte | King of hearts | |

« Deck » reste le jeu entier, jamais la pioche. D'après [Wikipedia][en-face], « court card » se dit
des deux côtés de l'Atlantique et « face card » en Amérique ; on garde le plus connu. L'orthographe
est britannique (« Practise », « colour »). Stock, discard pile, run, set, rank :
[pagat, Rummy][en-pagat] ; « call » : [pagat, Yaniv][en-yaniv], le jeu le plus proche.

## de — du

| Notion | Mot | À écarter |
|---|---|---|
| registre | du | `=Sie` `=Ihnen` `=Ihr` `=Ihre` `=Ihren` `=Ihrem` `=Ihrer` |
| pioche | Talon | `Stapel` |
| défausse | Ablagestapel, ablegen | `Ablage` |
| donneur | Geber | |
| hôte | Gastgeber | |
| manche | Runde | |
| partie | Partie | `ZapZap-Runde` `Runde ZapZap` |
| annonce | ansagen, Ansage | `Ansagen ab` `Ansage ab` |
| suite | Folge | |
| ensemble | Satz (Paar, Drilling, Vierling) | |
| rang / points | Wert / Punkte | `Rang` |
| figure | Bild, Bilder | |
| table ouverte | offen für alle / mit Code | |
| en direct | live | |
| chacun son heure | jeder, wann er will (?) | |
| rebond | Rückprall (?) | `Rückfall` |
| nom de carte | Herzbube, Herz 7 | |

Geber, Talon, Ablagestapel, Satz, Folge : [Rommé][de-romme], [pagat en allemand][de-pagat],
[règle ASS Altenburger][de-ass]. Talon : [Duden][de-talon]. La couleur vient en tête et se soude à la
figure : [Duden, Herzbube][de-herzbube]. Seuil de l'annonce : « mit höchstens 5 Punkten »,
jamais « ab 5 Punkten », qui dit « à partir de 5 ».

## nl — je

| Notion | Mot | À écarter |
|---|---|---|
| registre | je, jij | `u` `uw` |
| pioche | trekstapel | `stok` `stapel` |
| défausse | aflegstapel, afleggen | |
| donneur | deler, delen (?) | `gever` |
| hôte | gastheer | |
| manche | ronde | |
| partie | spel | `partij` `partijen` |
| annonce | roepen | `call` `calls` |
| suite | reeks | |
| ensemble | set (paar, drie gelijke, vier gelijke) (?) | `driekaart` `vierkaart` |
| rang / points | waarde / punten | `rang` |
| figure | plaatje | |
| table ouverte | open voor iedereen / met code | |
| en direct | live | |
| chacun son heure | ieder op zijn moment | |
| rebond | terugkaatsen (?) | `terugval` |
| nom de carte | hartenboer, harten 7 | |

Trekstapel, aflegstapel, « waarde » pour le rang : [Pesten][nl-pesten]. Gever et deler sont attestés
tous les deux ([Jokeren][nl-jokeren], [Toepen][nl-toepen]) ; l'interface dit déjà « deler ». Un
« driekaart » est une **suite** de trois cartes au [klaverjassen][nl-klaver] : il ne peut pas nommer un
brelan. Reeks, set : [Phase 10][mattel]. Schoppenvrouw, en un mot : [Hartenjagen][nl-harten].

## da — du

| Notion | Mot | À écarter |
|---|---|---|
| registre | du | `=De` `=Dem` `=Deres` |
| pioche | bunke (?) | |
| défausse | kastebunke, smide af (?) | `afkast*` `afsmid*` |
| donneur | giver | |
| hôte | vært | |
| manche | runde | |
| partie | spil | `parti` `partiet` `partier` |
| annonce | melde, melding | |
| suite | række (?) | `sekvens*` |
| ensemble | sæt (par, tre ens, fire ens) | `firer` |
| rang / points | værdi / point | `rang` `rangen` |
| figure | billedkort | |
| table ouverte | åbent for alle / med kode | |
| en direct | direkte | |
| chacun son heure | hver i sit tempo (?) | |
| rebond | afbøjning (?) | `rebound*` |
| nom de carte | hjerter konge | |

« Bunke » seul est la pioche ([Olsen][da-olsen]) : une carte prise à la défausse vient de la
« kastebunke ». Giver : [Whist][da-whist]. Tre ens, fire ens : [Poker][da-poker]. « Hjerter konge » :
[Rommy][da-rommy].

## sv — du

| Notion | Mot | À écarter |
|---|---|---|
| registre | du | `=Ni` `=Er` `=Ert` `=Era` |
| pioche | talong | |
| défausse | kasthög, kasta (?) | |
| donneur | givare (?) | |
| hôte | värd | |
| manche | omgång | |
| partie | parti | `ZapZap-omgång` `omgång ZapZap` |
| annonce | ropa, rop | `utrop*` |
| suite | stege | |
| ensemble | samling (par, triss, fyrtal) (?) | `uppsättning*` `tretal` `en fyrtal` |
| rang / points | valör / poäng | |
| figure | klätt kort, klädda kort | |
| table ouverte | öppet för alla / med kod | |
| en direct | direkt | |
| chacun son heure | var och en när det passar | |
| rebond | studs | |
| nom de carte | hjärter kung | |

Talong : [Kortspel][sv-kortspel]. Stege, valör, « klädda kort », « spader kung » : [Yaniv][sv-yaniv].
« Giv » désigne à la fois la donne, la manche et le donneur ([Giv][sv-giv]) : d'où « givare » pour la
personne. Triss, fyrtal : [spelregler.org][sv-gin].

## fi — sinä

| Notion | Mot | À écarter |
|---|---|---|
| registre | sinä | `te` `teidän` `teitä` `teille` |
| pioche | pakka (?) | |
| défausse | poistopino (?), poistaa | |
| donneur | jakaja | |
| hôte | isäntä | |
| manche | kierros | |
| partie | peli | |
| annonce | huutaa, huuto (?) | `voit ilmoittaa` `joku ilmoittaa` `vastaanilmoitt*` |
| suite | suora | |
| ensemble | sarja (pari, kolmoset, neloset) (?) | `neloseen` |
| rang / points | arvo / pisteet | `arvoluok*` |
| figure | kuvakortti | |
| table ouverte | avoin kaikille / koodilla | |
| en direct | reaaliajassa (?) | `suorana` |
| chacun son heure | kukin omaan tahtiin | |
| rebond | kimmotus (?) | `kimmahd*` |
| nom de carte | herttakuningas, hertta 7 | |

Jakaja : [Canasta][fi-canasta]. Kuvakortti : [Paskahousu][fi-paska]. Suora, kolmoset, neloset :
[Pokeri][fi-pokeri]. « Patarouva », en un mot : [Musta Maija][fi-maija]. « Ilmoittaa » sert déjà au
signalement et aux notifications : l'annonce est « huuto ». « Jätkä » est
[familier pour « sotamies »][fi-jatka] (?).

## it — tu

| Notion | Mot | À écarter |
|---|---|---|
| registre | tu | `=Lei` `=Suo` `=Sua` `=Suoi` `=Sue` |
| pioche | mazzo | `tallone` |
| défausse | scarti, scartare | |
| donneur | mazziere | |
| hôte | chi ospita (?) | `ospite` `ospiti` |
| manche | mano | |
| partie | partita | |
| annonce | dichiarare, dichiarazione (?) | `annunc*` |
| suite | scala | |
| ensemble | gruppo (coppia, tris, poker) | |
| rang / points | valore / punti | `rango` |
| figure | figura | |
| table ouverte | aperto a tutti / con codice | |
| en direct | in diretta (?) | `dal vivo` |
| chacun son heure | ognuno quando vuole | |
| rebond | rimbalzo | |
| nom de carte | re di cuori | |

« Ospite » a les deux sens, celui qui reçoit et celui qui est reçu ([Treccani][it-ospite]) ; le verbe
« ospitare » n'en a qu'un. « Tris » : exactement trois cartes ([Ramino][it-ramino]) ; gruppo :
[Rummy][it-rummy]. Mazziere : [Treccani][it-mazziere]. « Mano » est la manche : pour les
cartes tenues, écrire « le tue carte » dès que les deux se croisent.

## es — tú

| Notion | Mot | À écarter |
|---|---|---|
| registre | tú | `usted` `ustedes` |
| pioche | mazo ; robar du mazo, llevarse de la défausse | `coger` `cogid*` `cogible` |
| défausse | descarte, descartarse | |
| donneur | repartidor | |
| hôte | anfitrión | |
| manche | ronda | |
| partie | partida | |
| annonce | cantar, cante (?) | `canto` |
| suite | escalera | |
| ensemble | grupo (pareja, trío, póquer) | `póker` `poker` |
| rang / points | valor / puntos | `rango` |
| figure | figura | |
| table ouverte | abierta a todos / con código | |
| en direct | en directo | |
| chacun son heure | cada uno a su ritmo | |
| rebond | rebote | |
| nom de carte | rey de corazones ; la Q se dit « reina » | `dama` |

Robar, cantar, descartarse, escalera, póquer : DLE, [robar][es-robar], [cantar][es-cantar],
[descartar][es-descartar], [escalera][es-escalera], [póquer][es-poquer]. « Coger » est
[grossier][es-coger] dans une grande partie de l'Amérique. Repartidor : [Mus][es-mus].

## pt — você, sans l'écrire

| Notion | Mot | À écarter |
|---|---|---|
| registre | o seu, a sua ; « si », « consigo » | `tu` `te` `ti` `teu` `teus` `tua` `tuas` `contigo` |
| pioche | baralho (?) | |
| défausse | descarte, descartar | |
| donneur | quem dá (?) | |
| hôte | anfitrião | |
| manche | ronda | |
| partie | jogo | `partida` `partidas` |
| annonce | anunciar, anúncio | |
| suite | sequência | |
| ensemble | conjunto (par, trio, quadra) | `um quadra` |
| rang / points | valor / pontos | |
| figure | figura | |
| table ouverte | aberta a todos / com código | `aberta a toda a gente` |
| en direct | ao vivo | |
| chacun son heure | cada um a seu tempo | |
| rebond | ressalto | |
| nom de carte | rei de copas | |

Portugais du Portugal. Baralho, descarte, sequência, ronda, jogo : [Rummy][pt-rummy].
« Monte » pour la pioche est surtout attesté au Brésil ([Pife][pt-pife]).

## ro — tu

| Notion | Mot | À écarter |
|---|---|---|
| registre | tu | `dumneavoastră` `dvs` |
| pioche | pachet (?) | `talon*` |
| défausse | cărți aruncate, a arunca (?) | `groap*` `descart*` |
| donneur | cel care împarte | |
| hôte | gazdă | |
| manche | rundă | |
| partie | partidă | |
| annonce | a anunța, anunț | |
| suite | suită (?) | `chint*` `scar*` `scăr*` |
| ensemble | set (pereche, trei la fel, patru la fel) | `careu` |
| rang / points | valoare / puncte | `rang` `rangul` |
| figure | figură | |
| table ouverte | deschisă tuturor / cu cod | |
| en direct | în direct | |
| chacun son heure | fiecare când poate | |
| rebond | ricoșeu | |
| nom de carte | rege de inimă roșie | |

« Chintă » est une suite d'exactement cinq cartes ([dexonline][ro-chinta]) : la nôtre commence à trois.
« Suită » : [Rummikub][ro-rummikub], [remi][ro-remi]. « Groapă » (fosse) n'a pas de
sens aux cartes dans [dexonline][ro-groapa].

## cs — ty

| Notion | Mot | À écarter |
|---|---|---|
| registre | ty | `vy` `vás` `vám` `váš` `vaše` `vaši` |
| pioche | balíček, líznout | |
| défausse | odhazovací hromádka, odhodit | `*stoh*` `vylož*` `vyklád*` |
| donneur | rozdávající | |
| hôte | hostitel | |
| manche | kolo | |
| partie | partie ; « hra » est le jeu lui-même | `hra skončila` `hra běží` `dohraná hra` `tvoje hry` `první hra` `do hry` |
| annonce | hlásit, hlášení | `hlášk*` |
| suite | postupka | |
| ensemble | skupina (pár, trojice, čtveřice) | `kareta` |
| rang / points | hodnota / body | |
| figure | figura (?) | `obrázků` `obrázky` |
| table ouverte | otevřený všem / s kódem | |
| en direct | živě | |
| chacun son heure | každý po svém | |
| rebond | odraz | |
| nom de carte | srdcový král, piková dáma, pikové eso | |

Líznout, balíček : [Prší][cs-prsi]. Odhazovací hromádka, postupka, skupina : [Rummy][cs-rummy].
Une « hláška » est au [mariáš][cs-marias] le couple roi et dame : ce n'est pas notre annonce. La
couleur est un adjectif accordé au rang : [Piková dáma][cs-pikova]. Un nom de carte vient après deux-points,
jamais derrière un verbe, qui le ferait changer de forme.

## pl — Ty, toujours avec la majuscule

| Notion | Mot | À écarter |
|---|---|---|
| registre | Ty, Twój | `=ty` `=ciebie` `=cię` `=ci` `=tobie` `=tobą` `=twój` `=twoja` `=twoje` `=twojej` `=twoją` `=twoich` `=twoim` |
| pioche | talia (?) | `stos przetasowano` `w stosie` `ze stosu, w ciemno` |
| défausse | stos zrzutów, zrzucić (?) | |
| donneur | rozdający | |
| hôte | gospodarz | |
| manche | runda | `kolejk*` |
| partie | partia ; « gra » est le jeu lui-même | `gier` `grach` `koniec gry` `z gry;` `z tej gry` `ta gra` `tę grę` `opuścił grę` `w trakcie gry` `gra się skończyła` `gra już się` `gra kończy się` `gra skończona` `gra trwa` `pierwsza gra` `skończonej gry` `rozegrane gry` `trwające gry` `twoje gry` |
| annonce | ogłosić, ogłoszenie (?) | `zapowie*` `zapowiad*` |
| suite | sekwens | |
| ensemble | komplet (para, trójka, kareta) | `zestaw*` |
| rang / points | wartość / punkty | |
| figure | figura | |
| table ouverte | otwarty dla wszystkich / z kodem | |
| en direct | na żywo | |
| chacun son heure | każdy w swoim czasie | |
| rebond | odbicie | |
| nom de carte | król kier | |

Sekwens, komplet, « karty tej samej wartości », rozdający : [Remik][pl-remik], [Kurnik][pl-kurnik].
« Partia » est une partie entière, « część gry […] stanowiąca pewną całość » ([SJP PWN][pl-partia]),
qu'on gagne ou qu'on perd ([Wiktionnaire][pl-partia-karty], sens « szach. karc. ») ; « gra », le jeu.
Le tour de jeu : « kolej » dit à qui de jouer ([SJP PWN][pl-kolej]), « tura » le tour lui-même
([SJP PWN][pl-tura]) ; une « kolejka » est une file.
Une « figura » est une tête, jamais un rang ([SJP PWN][pl-figura]) ; kareta : [SJP PWN][pl-kareta].

[mattel]: https://service.mattel.com/instruction-sheets/files/FFY05%20Phase%2010%20%5BEnglish_French_German_Italian_Dutch%5D%20%5B5LD%5D.PDF
[fr-rami]: https://fr.wikipedia.org/wiki/Rami
[en-face]: https://en.wikipedia.org/wiki/Face_card
[en-pagat]: https://www.pagat.com/rummy/rummy.html
[en-yaniv]: https://www.pagat.com/draw/yaniv.html
[de-romme]: https://de.wikipedia.org/wiki/Romm%C3%A9
[de-pagat]: https://www.pagat.com/de/rummy/rummy.html
[de-ass]: https://www.spielkarten.com/wp-content/uploads/2019/07/0_Romm%C3%A9.pdf
[de-talon]: https://www.duden.de/rechtschreibung/Talon
[de-herzbube]: https://www.duden.de/rechtschreibung/Herzbube
[nl-pesten]: https://nl.wikipedia.org/wiki/Pesten_(kaartspel)
[nl-jokeren]: https://nl.wikipedia.org/wiki/Jokeren
[nl-toepen]: https://nl.wikipedia.org/wiki/Toepen
[nl-klaver]: https://nl.wikipedia.org/wiki/Klaverjassen
[nl-harten]: https://nl.wikipedia.org/wiki/Hartenjagen
[da-olsen]: https://da.wikipedia.org/wiki/Olsen_(kortspil)
[da-whist]: https://da.wikipedia.org/wiki/Whist
[da-poker]: https://da.wikipedia.org/wiki/Poker
[da-rommy]: https://da.wikipedia.org/wiki/Rommy
[sv-kortspel]: https://sv.wikipedia.org/wiki/Kortspel
[sv-yaniv]: https://sv.wikipedia.org/wiki/Yaniv
[sv-giv]: https://sv.wikipedia.org/wiki/Giv
[sv-gin]: https://www.spelregler.org/gin-rummy/
[fi-canasta]: https://fi.wikipedia.org/wiki/Canasta
[fi-paska]: https://fi.wikipedia.org/wiki/Paskahousu
[fi-pokeri]: https://fi.wikipedia.org/wiki/Pokeri
[fi-maija]: https://fi.wikipedia.org/wiki/Musta_Maija
[fi-jatka]: https://fi.wikipedia.org/wiki/J%C3%A4tk%C3%A4
[it-ospite]: https://www.treccani.it/vocabolario/ospite/
[it-ramino]: https://it.wikipedia.org/wiki/Ramino
[it-rummy]: https://playjoy.com/it/ramino-tedesco/regole/
[it-mazziere]: https://www.treccani.it/vocabolario/mazziere2/
[es-robar]: https://dle.rae.es/robar
[es-cantar]: https://dle.rae.es/cantar
[es-descartar]: https://dle.rae.es/descartar
[es-escalera]: https://dle.rae.es/escalera
[es-poquer]: https://dle.rae.es/p%C3%B3quer
[es-coger]: https://dle.rae.es/coger
[es-mus]: https://es.wikipedia.org/wiki/Mus
[pt-rummy]: https://playjoy.com/pt/rummy-alemao/regras/
[pt-pife]: https://pt.wikipedia.org/wiki/Pife_(jogo_de_cartas)
[ro-chinta]: https://dexonline.ro/definitie/chint%C4%83
[ro-groapa]: https://dexonline.ro/definitie/groap%C4%83
[ro-rummikub]: https://ro.wikipedia.org/wiki/Rummikub
[ro-remi]: https://www.bzi.ro/cum-se-joaca-remi-ce-reguli-trebuie-respectate-pentru-a-castiga-4812138
[cs-prsi]: https://cs.wikipedia.org/wiki/Pr%C5%A1%C3%AD
[cs-rummy]: https://playjoy.com/cs/nemecke-rummy/pravidla/
[cs-marias]: https://cs.wikipedia.org/wiki/Mari%C3%A1%C5%A1
[cs-pikova]: https://cs.wikipedia.org/wiki/Pikov%C3%A1_d%C3%A1ma
[pl-remik]: https://pl.wikipedia.org/wiki/Remik
[pl-kurnik]: https://www.kurnik.pl/remik/zasady.phtml
[pl-partia]: https://sjp.pwn.pl/slowniki/partia.html
[pl-partia-karty]: https://pl.wiktionary.org/wiki/partia
[pl-kolej]: https://sjp.pwn.pl/slowniki/kolej.html
[pl-tura]: https://sjp.pwn.pl/slowniki/tura.html
[pl-figura]: https://sjp.pwn.pl/slowniki/figura.html
[pl-kareta]: https://sjp.pwn.pl/slowniki/kareta.html
