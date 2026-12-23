# Mettre ZapZap en ligne

Le service tourne sur un VPS partagé avec d'autres applications, dont Rikiki,
derrière Traefik. Tout ce qui suit est conçu pour **cohabiter sans rien
toucher** : port interne dédié, conteneur et volume nommés à part, et un seul
fichier de routeur ajouté à la configuration du proxy.

Quelque chose est cassé maintenant ? → [INCIDENT.md](INCIDENT.md)

## Le prochain déploiement, une fois

La chaîne change : l'image, son démarrage, ses limites, et le déployeur. Rien ici
ne demande d'accès à la machine.

1. **Gardez une copie** de la définition actuelle du projet `zapzap-deployer`,
   lue par l'API. Et, hors du serveur, le `JWT_SECRET` de production.
2. **Poussez la branche** avec `deploy/deployer.sh` dedans, puis attendez que
   `npm run deploy -- --check` dise oui. Le déployeur cherche ce fichier sur la
   branche : l'installer avant de pousser le ferait échouer, sans rien toucher.
3. **Remplacez le contenu du projet `zapzap-deployer`** par
   [`deployer.yml`](deployer.yml). Le créer le lance : **c'est le déploiement**.
   Regardez d'abord le nom du service dans l'ancienne définition. Si ce n'est pas
   `deployer`, supprimez l'ancien projet avant : son conteneur resterait, et une
   relance du projet pourrait faire travailler les deux à la fois. Ce projet n'a
   aucun volume, rien ne se perd ; ne supprimez **jamais** le projet `deploy`.
4. **Lisez son journal.** Il doit montrer, dans l'ordre : `Volume :
   deploy_zapzap-data`, un nombre de comptes plausible, `intégrité vérifiée`,
   `Mise en service`, `En service : …`, `ZAPZAP_DEPLOY_OK`. Un nombre de comptes
   qui surprend se prend au sérieux avant d'aller plus loin.
5. **Vérifiez** : `/api/health` donne le bon commit et `"concerns":[]`, puis
   `node scripts/smoke-prod.mjs`.

L'ancien déployeur mènerait au même résultat, mais sans filet : il annonce
`ZAPZAP_DEPLOY_OK` même quand la nouvelle version redémarre en boucle, et ne garde
rien vers quoi revenir.

## Pousser une nouvelle version

Le déploiement prend la branche **telle qu'elle est sur GitHub** : on pousse
d'abord, on attend que les contrôles soient verts, on déploie ensuite.

```bash
git push                                        # 1. publier
npm run deploy -- --check                       # 2. les contrôles sont-ils verts ?
HOSTINGER_API_TOKEN=… npm run deploy            # 3. mettre en ligne
BASE_URL=https://zapzap.clixite-prod.cloud node scripts/smoke-prod.mjs   # 4. essayer
```

`npm run deploy` **refuse un commit dont un contrôle GitHub est rouge, en cours
ou absent**. Pour réparer dans l'urgence malgré tout : `npm run deploy --
--ignore-ci`. Il relance ensuite le déployeur du VPS (voir plus bas), attend la
nouvelle version, puis vérifie que la base répond, qu'elle n'est pas neuve, et que
le commit servi est bien celui demandé. Derrière un proxy, ajoutez
`NODE_USE_ENV_PROXY=1` : sans lui, Node ignore `HTTPS_PROXY`. N'interrogez pas
l'API de l'hébergeur pendant ce temps : deux requêtes qui se croisent rendent des
erreurs 500. Le script les supporte, mais y perd du temps.

**Depuis le VPS**, si l'on y est déjà connecté :

```bash
cd /opt/zapzap && git pull && bash deploy/install.sh
```

Les deux voies s'arrêtent si la mise à jour devait monter un autre volume que
celui des joueurs ou changer leur secret, sauvegardent la base, et gardent
l'image en place sous un second nom. Seul le déployeur remet de lui-même
l'ancienne version quand la nouvelle ne démarre pas.

**Ce que le déploiement préserve** : le `.env`, donc les comptes des joueurs, et
le volume de données. La seule interruption est la bascule du conteneur,
quelques secondes. Si la construction échoue, ou si l'image construite ne
démarre pas, l'ancienne version continue de servir.

**Savoir ce qui tourne** : le bas de l'écran d'accueil et `/api/health` donnent
la même estampille, par exemple `0.8.0 · 11/08 08:06 · 8ec7252`. Le dernier
morceau est le commit.

## Installation, en une commande

En root sur le VPS :

```bash
git clone https://github.com/clixite/ZapZap.git /opt/zapzap
cd /opt/zapzap
git checkout claude/zapzap-card-game-rikiki-qs9gn5
bash deploy/install.sh
```

En production, **le serveur refuse de démarrer si sa base n'existe pas** : un
volume mal nommé ferait sinon oublier leur compte à tous ceux qui ouvrent le jeu.
`install.sh` donne l'autorisation lui-même quand la machine n'a ni conteneur ni
volume ZapZap, et la retire dès que la base existe.

Le script installe Docker s'il manque, s'arrête si le port 3210 sert à un autre
service, écrit un `JWT_SECRET` dans `/opt/zapzap/.env` s'il n'y en a pas,
construit et démarre le conteneur, attend `/api/health`, puis publie le site :
un routeur déposé dans la configuration de Traefik, ou un site nginx et son
certificat si c'est nginx qui tient les ports. Il ne modifie aucun fichier
existant. Autre port : `PORT=3211 bash deploy/install.sh`.

**Machine de remplacement, avec des joueurs à retrouver.** L'ordre compte :
remettez d'abord l'ancien `JWT_SECRET` dans le `.env`, installez, restaurez la
base, et ne dirigez le nom de domaine vers la machine qu'**ensuite**. Un
téléphone qui se connecte à une base vide y apprend que son compte n'existe
plus, et l'oublie : le restaurer après coup ne le lui rend pas.

## Variables d'environnement

Elles s'écrivent dans `/opt/zapzap/.env`, puis `bash deploy/install.sh`. Seules
celles que `docker-compose.yml` énumère arrivent au serveur ; une variable
absente du `.env` garde son défaut.

| Variable | Rôle | Défaut |
| --- | --- | --- |
| `JWT_SECRET` | signature des jetons. **Obligatoire en production** | — |
| `PUBLIC_URL` | base des liens d'invitation et de connexion | le site |
| `BOT_DELAY_MS` | délai avant qu'un robot ne joue | `800` |
| `TURN_TIMEOUT_MS` | avant qu'un tour ne se joue tout seul (temps réel) | `45000` |
| `DISCONNECT_GRACE_MS` | avant de considérer un joueur comme parti | `60000` |
| `SCORING_AUTO_ADVANCE_MS` | lecture du décompte quand personne ne relance | `6000` |
| `ROOM_IDLE_MS`, `ASYNC_ROOM_IDLE_MS` | fermeture d'une table vide | 30 min, 7 jours |
| `CONTACT_EMAIL` | adresse déclarée aux services de notification | `support@clixite.be` |
| `MAIL_PROVIDER`, `MAIL_FROM`, `RESEND_API_KEY`, `BREVO_API_KEY`, `SMTP_*` | envoi des e-mails, voir plus bas | désactivé |
| `BACKUP_DAILY` | sauvegarde quotidienne par le serveur (`0` pour l'éteindre) | active |
| `BACKUP_MAX_MB` | place maximale de ces sauvegardes | `2048` |
| `NEW_DATABASE` | `1` autorise à créer une base. **À passer à la commande, jamais dans le `.env`** | refusé |
| `METRICS_TOKEN` | ouvre `/api/metrics` à distance | fermé |
| `MEM_LIMIT` | mémoire maximale du conteneur | `2g` |
| `ZAPZAP_NON_ROOT` | abandonner les droits de root, voir plus bas | éteint |

### Les e-mails

Sans eux, aucun joueur ne peut rattacher une adresse à son compte, ni le
retrouver en changeant de téléphone. Il faut choisir un fournisseur, signer son
contrat de sous-traitance — il verra passer les adresses des joueurs — et faire
valider le domaine d'envoi. Puis, au choix :

```bash
RESEND_API_KEY=…            # ou BREVO_API_KEY=…, ou SMTP_HOST, SMTP_USER et SMTP_PASS
MAIL_FROM="ZapZap <no-reply@votre-domaine>"
```

Vérifier : `curl https://zapzap.clixite-prod.cloud/api/auth/mail-status` répond
`"enabled":true`, puis demander un lien depuis le profil et l'ouvrir.

## Sauvegarde

Trois choses font un compte : la base, le `JWT_SECRET`, et le jeton dans le
téléphone du joueur. **Une base restaurée sans son `JWT_SECRET` ne reconnaît
plus personne** : les invités n'ont aucun autre moyen de revenir. Le secret ne
change pas ; une copie suffit, dans un coffre, ailleurs que les sauvegardes.

**Chaque nuit, le serveur s'en charge.** Il copie sa base vers 3 h (UTC) dans
`sauvegardes/`, sur le volume de données, contrôle la copie, et garde les sept
dernières puis une par semaine pendant quatre semaines. Cela protège d'une erreur
ou d'un fichier abîmé, **pas de la perte du disque**.

**Un compte supprimé subsiste dans les copies déjà faites**, et l'écran de
suppression le dit. En remettre une ne le ramène pas : au démarrage, le serveur
refait les suppressions notées dans `comptes-supprimes.txt`, à côté de la base (un
jour et une empreinte par ligne, effacée au bout d'un an).

**Avant chaque nouvelle version aussi.** La première fois qu'une version ouvre la
base, le serveur en fait une copie, `sauvegardes/avant-mise-a-jour-<date>.db`,
avant de transformer quoi que ce soit, quel que soit l'outil qui l'a déployé. Les
trois dernières sont gardées. S'il n'y arrive pas, faute de place par exemple, il
refuse de démarrer et la base reste intacte : c'est `upgrade.backup_failed`.

**À la demande, sans arrêter le jeu :**

```bash
bash deploy/backup.sh       # → /var/backups/zapzap/zapzap-<date>.db, 14 gardées
```

Le script passe par le conteneur en service et ne nomme jamais le volume. Il
échoue si la copie est vide, abîmée ou sans aucun compte. N'archivez jamais le
volume avec `tar` : la base est écrite pendant la copie, et un nom de volume
inexact en crée un vide sans prévenir.

### Hors de la machine — à décider

Rien n'est en place : il faut une destination et une clé, et c'est au
propriétaire de les choisir. La base contient des adresses e-mail : elle part
chiffrée, vers un hébergeur situé dans l'Union européenne de préférence. La
marche à suivre, quel que soit le fournisseur :

1. Sur un poste de confiance, `age-keygen -o zapzap.key`. La clé privée reste
   là, dans le même coffre que le `JWT_SECRET`. Seule la clé publique (`age1…`)
   va sur le serveur : qui le vole ne peut pas lire les sauvegardes.
2. Sur le VPS, installer `age` et `rclone`, puis `rclone config` pour décrire la
   destination sous le nom `distant`. Donner à cette clé le droit d'écrire, pas
   celui d'effacer.
3. Dans `/etc/cron.d/zapzap-sauvegarde`, une ligne :

   ```
   30 4 * * * root cd /opt/zapzap && f=$(bash deploy/backup.sh) && age -r age1… -o "$f.age" "$f" && rclone copy "$f.age" distant:zapzap && rm "$f.age"
   ```
4. **Rejouer une restauration depuis la copie distante**, tout de suite, puis
   une fois par trimestre. Une sauvegarde jamais relue n'est qu'un espoir.

### Restaurer

```bash
bash deploy/restore.sh                                  # ce qui est disponible
bash deploy/restore.sh /var/backups/zapzap/zapzap-….db  # celle-ci
```

Le script contrôle le fichier, montre ce qu'il contient et ce qu'il remplace,
demande confirmation, coupe le site quelques secondes, et range l'ancienne base
à côté. Si le serveur ne repart pas, il la remet de lui-même.

## Surveiller

| Adresse | Pour qui | Ce qu'elle dit |
| --- | --- | --- |
| `/api/health` | la surveillance externe | `503` si la base ne peut plus être lue **ou écrite** ; sinon `200`, la version, les tables, les connexions, et `concerns` |
| `/api/health/live` | Docker | le processus répond, rien de plus |
| `/api/metrics` | vous | parties, coups et leur durée, refus, erreurs, mémoire |

`concerns` est vide quand tout va bien. Il peut contenir `backup-late` (pas de
sauvegarde depuis 26 heures), l'un des trois seuils de capacité
(`event-loop-busy`, `event-loop-lag`, `many-connections`), ou `new-database` et
`secret-changed`, à traiter tout de suite. Tout est dans INCIDENT.md.

**De l'extérieur, l'alarme est un service dédié**, à ouvrir au nom du
propriétaire. Avec [UptimeRobot](https://uptimerobot.com), gratuit, un contrôle
toutes les cinq minutes et un e-mail : *New monitor*, type *HTTP(s)*, adresse
`https://zapzap.clixite-prod.cloud/api/health`. Il prévient quand le jeu ne répond
plus, et quand il répond de nouveau. Pour être aussi prévenu d'un `concerns`,
prendre le type *Keyword* et alerter quand `"concerns":[]` est absent.

**En second filet**, un workflow GitHub
([`surveillance.yml`](../.github/workflows/surveillance.yml)) lit la même adresse.
Son horaire dit tous les quarts d'heure, mais GitHub ne le garantit pas : les 22 et
23 décembre 2026, il n'était pas passé une seule fois en trois heures, alors que le
même contrôle lancé à la main réussissait. Il échoue si le code n'est pas `200`, si `concerns` n'est
pas vide ou si le certificat expire dans moins de quatorze jours, et seulement
après cinq essais en trois minutes : une mise en ligne ne le réveille pas. Son
échec s'accroche au dernier commit, mais n'empêche pas de déployer : `npm run
deploy` ne compte que les contrôles lancés par la publication.

**À refaire si son horaire change, sinon l'alerte peut partir à quelqu'un d'autre.** GitHub écrit
à la dernière personne qui a modifié l'horaire du workflow, ou qui l'a réactivé
([source](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs)),
et les commits de ce dépôt ne sont pas au nom de son propriétaire. Avec le compte
à prévenir : onglet *Actions* → *Surveillance* → menu « … » → *Disable workflow*,
puis *Enable workflow*. C'est fait depuis le 23 décembre 2026. Et dans [ses réglages](https://github.com/settings/notifications),
sous *Actions*, l'e-mail doit être coché.

Ce que cela ne couvre pas
([source](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)) :

- **Les retards.** Quand GitHub est chargé, un passage est décalé, ou sauté. Une
  panne peut donc rester invisible des heures, et une panne de quelques minutes ne
  se voit pas du tout.
- **Le silence.** Sans activité dans le dépôt pendant 60 jours, GitHub éteint le
  workflow. Rien ici ne surveille la surveillance : un coup d'œil à l'onglet
  *Actions* de temps en temps, et *Enable workflow* pour la rallumer.
- **Le jeu lui-même.** Une page blanche ou une table qui ne démarre pas n'y
  paraissent pas : c'est l'affaire de `smoke-prod.mjs`, après chaque mise en ligne.
- **L'insistance.** Un e-mail par passage en échec, et rien quand tout revient.

```bash
docker exec zapzap node -e "fetch('http://127.0.0.1:3000/api/metrics').then(r=>r.json()).then(console.log)"
docker logs zapzap --since 1h 2>&1 | grep '"level":"error"'     # ce qui a cassé
docker logs zapzap 2>&1 | grep '"event":"metrics"'              # une ligne toutes les 5 min
```

`stalledTables` compte les tables que le chien de garde a trouvées figées et
relancées : zéro est la seule bonne valeur. Les compteurs repartent de zéro à
chaque démarrage. Les journaux ne dépassent pas 50 Mo et ne contiennent ni
pseudo, ni identifiant de joueur, ni adresse, ni jeton.

## Les signalements des joueurs

Un joueur peut en signaler un autre depuis la table ou le salon, pour l'un de
trois motifs : nom, photo, comportement.

**Être prévenu.** Désignez votre propre compte de joueur, une fois :

```bash
docker exec zapzap node deploy/moderation.mjs prevenir vous@exemple.fr      # ou son identifiant, ou son pseudo
docker exec zapzap node deploy/moderation.mjs prevenir --personne           # plus personne
```

Ses appareils reçoivent « Un signalement à traiter », sans nom ni détail, dans la
minute qui suit et au plus une fois par heure ; aucun autre joueur ne reçoit rien.
Il faut que les notifications soient activées dans le jeu, depuis le profil de ce
compte : la commande dit sur-le-champ si aucun appareil n'est abonné, et
`signalements` rappelle à chaque fois qui est prévenu. Si ce compte est supprimé,
le réglage tombe avec lui. `openReports`, dans les mesures, dit toujours combien
attendent, et chaque signalement écrit une ligne `report.received` au journal,
sans nom ni motif.

**Les traiter.**

```bash
docker exec zapzap node deploy/moderation.mjs signalements
docker exec zapzap node deploy/moderation.mjs photo   u_5d0e…               # retire sa photo
docker exec zapzap node deploy/moderation.mjs pseudo  u_5d0e… Joueur 12     # remplace son pseudo
docker exec zapzap node deploy/moderation.mjs classer u_5d0e…               # rien à changer, dossier clos
docker exec zapzap node deploy/moderation.mjs ecarter u_5d0e… 14            # plus de table ouverte à tous, 14 jours
docker exec zapzap node deploy/moderation.mjs reintegrer u_5d0e…            # y met fin tout de suite
```

La première donne l'identifiant de chaque joueur signalé, ce qu'il affichait et
ce qu'il affiche aujourd'hui. L'effet des deux suivantes est immédiat, tables
ouvertes comprises. `photo` retire aussi la même image des autres comptes ;
`pseudo` change aussi le nom dans les parties passées de ses adversaires.
Chacune classe les signalements de son motif : `classer` sert au reste.

**Écarter quelqu'un qui recommence.** La liste dit combien de signalements ont
déjà été traités à son sujet. `ecarter` lui ferme les tables ouvertes à tous
pendant le nombre de jours donné, 7 sinon, 365 au plus : il ne peut plus en
ouvrir, en rejoindre, ni y prendre une revanche. Il joue toujours sur code, avec
ses amis, et finit ses parties commencées ; s'il attendait dans un salon ouvert, ou
chez un ami qui ouvre le sien à tous, il en sort. À chaque essai il lit que c'est
une décision de ZapZap, jusqu'à quand, et ce qui lui reste possible, sans un mot
des signalements. La commande classe ceux du motif « comportement » ; la refaire
remplace la date.

**Sa limite, à connaître avant de s'y fier.** C'est un compte qui est écarté, pas
une personne. Un compte invité se recrée en cinq secondes, et le nouveau n'est
écarté de rien. La mesure ne tient donc que pour qui tient à son compte, à son
historique et à son classement. Pour les autres, elle ne fait que ralentir. Le
jeu ne cherche ni l'appareil ni l'adresse IP pour y remédier, et c'est voulu : ce
serait pister tous les joueurs pour en gêner quelques-uns, et fermer la porte à
toute une famille ou une école derrière la même adresse. Contre un nouveau venu,
ce qui protège reste ce que chacun a sous la main : masquer, signaler, jouer sur
code.

Il n'existe **aucune adresse web** pour cela. La commande parle au serveur en
marche par `admin.sock`, un fichier posé à côté de la base et réservé au compte
du serveur. Si elle répond que le jeu ne répond pas, cherchez
`admin.unavailable` au journal ; le jeu, lui, tourne sans.

**Ce qui est gardé.** Le pseudo et l'empreinte de la photo au moment des faits,
le code de la table, le motif et la date, pendant 90 jours, traité ou non. Tout
part avec le compte signalé. Si c'est l'auteur du signalement qui supprime le
sien, la trace reste, mais plus rien ne dit de qui elle vient. De qui est écarté,
la base ne garde que la date de fin, effacée dès qu'elle est passée.

**Ce que cela ne fait pas.** Aucun compte n'est bloqué : le joueur peut remettre
un nom ou une autre photo, écarté ou non. Les sauvegardes déjà faites gardent les
anciens jusqu'à leur remplacement. Ne copiez pas la liste dans un ticket : elle
contient des pseudos.

## Répondre à un joueur

« Que savez-vous de moi ? », « effacez mon compte » : **s'il peut encore ouvrir le
jeu, il n'a pas besoin de vous.** « Supprimer mon compte » est au bas de son profil,
et c'est la voie la plus sûre : le jeu n'efface que le compte ouvert devant lui.
Pour les autres :

```bash
docker exec zapzap node deploy/moderation.mjs compte    zoe@exemple.fr                  # ou son identifiant, ou son pseudo
docker exec zapzap node deploy/moderation.mjs supprimer zoe@exemple.fr                  # montre le compte, n'efface rien
docker exec zapzap node deploy/moderation.mjs supprimer zoe@exemple.fr --confirmer u_5d0e…   # l'efface
```

**D'abord, savoir qui demande.** Un surnom ne prouve rien. Deux joueurs peuvent
porter le même, et ceux qui ont joué avec quelqu'un connaissent son surnom, son
avatar, sa photo, ses scores, le code et l'heure de leurs parties : un adversaire
fâché a de quoi écrire une demande très convaincante. C'est ainsi qu'on supprime
le compte d'un autre.

1. **Le compte a une adresse** (`compte` l'affiche). Écrivez à cette adresse-là, et
   non à celle qui vous écrit, puis attendez la réponse. L'expéditeur d'un e-mail
   se falsifie ; pour lire le vôtre, il faut avoir la boîte. Si la commande précise
   « trouvé par son pseudo seulement », c'est que personne n'a rattaché cette
   adresse : quelqu'un l'a prise pour surnom.
2. **Pas d'adresse, mais il ouvre encore le jeu.** Demandez-lui de prendre quelques
   minutes un surnom que vous inventez, « Citron 4817 » par exemple, puis tapez
   `compte Citron 4817`. Vous avez le bon compte, et la preuve qu'il le tient. C'est
   aussi ce qui départage deux homonymes.
3. **Ni adresse, ni appareil.** Il ne reste que ce que ses adversaires ignorent :
   combien de parties il a jouées en tout, quand il a commencé, quand il est venu
   pour la dernière fois, des parties contre des gens qui ne se connaissent pas.
   Posez la question sans dire ce que vous lisez, ni si une réponse était presque
   bonne. Et regardez « vu le » : un compte qui a servi depuis la perte du téléphone
   est entre les mains de quelqu'un.

**Dans le doute, ne supprimez pas**, et n'envoyez rien : répondez que vous ne pouvez
pas reconnaître son compte. Un compte gardé à tort peut s'effacer demain ; un compte
effacé à tort ne revient pas. Les termes de cette réponse, et le délai pour la
donner, sont à valider par un juriste.

**`compte`** donne tout ce que la base garde de lui, sans nommer aucun autre joueur.
Une fois sûr de qui demande, vous pouvez lui envoyer ce texte, sauf sa fin, « Pour
vous seul » : les signalements reçus, dont la date et la table diraient souvent
l'auteur. Il ne parle ni du journal, qui ne nomme personne, ni des sauvegardes.

**`supprimer`** fait ce que fait le bouton du profil : ses parties en cours sont
abandonnées, et son nom disparaît de celles des autres. Les sauvegardes déjà faites
peuvent encore le contenir ; en remettre une en service l'efface de nouveau au
démarrage. Rien de tout cela n'écrit au journal de qui il s'agit.

## Abandonner les droits de root

Le serveur tourne en root dans son conteneur, sans les capacités dont il n'a pas
besoin. L'étape suivante est prête mais **éteinte**, parce que le volume de
production appartient à root et qu'elle en change le propriétaire.

```bash
bash deploy/backup.sh
echo 'ZAPZAP_NON_ROOT=1' >> .env && bash deploy/install.sh
docker exec zapzap sh -c 'grep ^Uid /proc/1/status'     # 1000, et non 0
curl -s http://127.0.0.1:3210/api/health                # "ok":true
```

Au démarrage, le conteneur transmet les données à l'utilisateur `node`, vérifie
qu'il peut écrire, et reste root en le signalant (`privileges.kept`) si ce n'est
pas le cas. Pour revenir : retirer la ligne et relancer `install.sh`.

## Essayer avant les joueurs

Une préproduction : la même image, sur la même machine, avec sa base, son secret
et ses clés de notification à elle. Fermée par un mot de passe, inconnue des
moteurs de recherche. **Elle n'est pas installée** ; voici comment l'ouvrir.

**Une fois, sur le VPS :**

```bash
cd /opt/zapzap && git pull
docker inspect traefik                          # « Args » : websecure et le, comme traefik-zapzap.yml ?
INSTANCE=preprod bash deploy/install.sh         # construit, démarre, publie
grep PREPROD_PASSWORD .env.preprod              # le mot de passe ; n'importe quel nom d'utilisateur
```

L'adresse est `https://zapzap-preprod.clixite-prod.cloud` ; une autre se donne par
`DOMAIN=…` à cette première installation, puis par `PREPROD_URL=https://…` à
`npm run deploy`. Elle doit mener au VPS **avant**, sinon
le certificat échoue. Sans adresse publique : `ssh -L 3211:127.0.0.1:3211 <le VPS>`,
puis `http://localhost:3211`.

**Une fois, chez Hostinger :** deux projets Docker, avec le contenu de
[`deployer.yml`](deployer.yml), où seule change la ligne `ACTION:`.

| Projet | `ACTION:` |
| --- | --- |
| `zapzap-preprod-deployer` | `preprod` |
| `zapzap-promotion` | `promouvoir` |

Hostinger démarre un projet en le créant. Le premier met donc aussitôt la
préproduction à jour, et le second **promeut aussitôt** ce qui y tourne : ne le
créez que lorsqu'il y a quelque chose à promouvoir.

**À chaque version :**

```bash
git push                                                    # 1. publier, attendre les contrôles
HOSTINGER_API_TOKEN=… npm run deploy -- --preprod           # 2. construire et servir en préproduction
BASE_URL=https://zapzap-preprod.clixite-prod.cloud \
  ACCESS_PASSWORD=… node scripts/smoke-prod.mjs             # 3. essayer
HOSTINGER_API_TOKEN=… npm run deploy -- --promote           # 4. la même image, chez les joueurs
```

`--promote` ne reconstruit rien : il prend l'image qui tourne en préproduction,
même si la branche a avancé depuis, exige des contrôles verts sur *son* commit, et
vérifie que la production sert la même. Sauvegarde, contrôles et retour
automatique sont ceux d'un déploiement ordinaire. `npm run deploy` seul vise
toujours la production.

Les autres scripts visent la préproduction avec `INSTANCE=preprod` devant :
`backup.sh`, `restore.sh`, `rollback.sh`. C'est l'endroit où s'entraîner à
restaurer. Depuis un projet Hostinger : `ACTION: preprod-retour`, ou
`preprod-restaurer`.

**Ce qui la sépare des joueurs.** Les scripts refusent, avant de rien modifier, le
volume, le secret ou le conteneur de la production. Le serveur refuse de son côté
une base qui n'est pas marquée à son instance, même lancé à la main. Une
sauvegarde des joueurs ne s'y restaure donc pas, et c'est voulu : elle leur
enverrait de vraies notifications.

**Ce qu'elle coûte.** Mesuré sur une machine de développement : 30 à 60 Mo de
mémoire, 512 Mo au plus ; un demi-cœur au plus ; environ 400 Mo de disque si rien
n'est partagé, puis 3 Mo par version, ou une cinquantaine quand les dépendances
changent. Une construction pèse ce qu'elle pesait, hors de ces limites, mais il n'y
en a toujours qu'une par version.

**Pour la fermer :**

```bash
docker rm -f zapzap-preprod && docker volume rm zapzap-preprod-data
rm <dossier de Traefik>/zapzap-preprod.yml .env.preprod
```

## Le déployeur

Un projet Compose du VPS, `zapzap-deployer`, à usage unique : `npm run deploy` le
relance, il travaille et s'éteint. Sa définition est [`deployer.yml`](deployer.yml),
réduite à une amorce ; son travail est dans [`deployer.sh`](deployer.sh), pris sur
la branche déployée. Corriger le second suffit donc à le changer ; toucher au
premier demande de le réinstaller.

Dans l'ordre : même volume et même secret que le conteneur en place, sinon arrêt ;
base présente, sinon arrêt ; sauvegarde vérifiée dans `/var/backups/zapzap`, sinon
arrêt ; image en service étiquetée `zapzap:avant-<date>` (trois gardées) ;
construction ; bascule. Si la nouvelle version redémarre en boucle ou ne répond
pas en une minute et demie, l'ancienne revient.

Il a la main sur Docker, donc sur toute la machine : rien d'autre que ce dépôt ne
doit y tourner. Il ne nomme que ce qui est à ZapZap, et ne fait aucun `prune`.

La suite logique est de construire l'image une fois dans la CI, étiquetée par son
commit, et de ne plus faire que la tirer ici.

## Le proxy de la machine : Traefik

Les ports 80/443 sont tenus par un **Traefik v3 en file provider** (pas de labels
Docker) : les services le rejoignent par le réseau `proxy`, et il publie ce que
décrivent les fichiers déposés dans son dossier `/config`, rechargé à chaud.
`install.sh` détecte ce Traefik, attache le conteneur au réseau via
`deploy/docker-compose.traefik.yml`, et dépose `deploy/traefik-zapzap.yml` dans
sa configuration. Il ne connaît pas l'état de santé des conteneurs.

Le DNS n'a rien à faire : la zone porte un enregistrement générique, et le nom du
jeu résout par ce biais. Rien à créer, et surtout rien à modifier dans une zone
qui sert d'autres services.
