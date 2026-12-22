# ZapZap ne va pas bien

Dans l'ordre. En root sur le VPS, depuis `/opt/zapzap`. Sans accès à la machine,
avec seulement l'API de Hostinger et GitHub : les points 4 et 5 ont chacun leur
voie, et le journal du conteneur se lit par l'API (projet `deploy`).

**Règle d'or : ne supprimez aucun volume, et ne lancez ni `docker compose down
-v` ni `docker volume prune`.** Tout le reste se rattrape.

## 1. Regarder (une minute)

```bash
curl -si https://zapzap.clixite-prod.cloud/api/health        # vu du dehors
curl -s  http://127.0.0.1:3210/api/health                    # vu de la machine
docker ps -a --filter name=zapzap                            # tourne-t-il ? depuis quand ?
docker logs zapzap --tail 200 2>&1 | grep -v '"event":"metrics"'
df -h / ; docker stats --no-stream zapzap
```

| Ce qu'on voit | Ce que c'est | Aller à |
| --- | --- | --- |
| Rien dehors, `"ok":true` sur la machine | le proxy ou le certificat | Traefik : `docker logs traefik --tail 50` |
| `database.missing` au journal, redémarre en boucle | pas de base sur ce volume : le serveur refuse de démarrer | 2 |
| `upgrade.backup_failed` au journal, redémarre en boucle | pas de place pour copier la base avant la mise à jour. Elle est intacte | libérer de la place, ou 4 |
| `new-database` | une base vide vient d'être créée | **2, immédiatement** |
| `secret-changed` | le `JWT_SECRET` a changé | **3** |
| `503`, `database.unavailable` | disque plein (`df -h`) | libérer : `docker builder prune` n'efface que du cache. Le jeu se rétablit seul |
| le même, avec de la place | base abîmée, ou volume en lecture seule | 5 |
| Cassé depuis un déploiement | la nouvelle version | 4 |
| `event-loop-busy`, `event-loop-lag`, `many-connections` | un seuil de capacité est franchi | 6 |
| `stalledTables` monte | des tables figées, relancées par le chien de garde : un défaut du jeu | journal : `grep table.stalled`, puis un ticket |
| « Un signalement à traiter » sur votre téléphone, ou `openReports` monte | des joueurs en signalent d'autres | `docker exec zapzap node deploy/moderation.mjs signalements` ; `ecarter <joueur>` pour qui recommence. La suite dans DEPLOY.md, « Les signalements des joueurs » |
| `openReports` monte, et aucune notification | personne n'est désigné, ou ce compte n'a plus d'appareil abonné | la dernière ligne de `signalements` le dit ; `prevenir <compte>`, même commande |
| Redémarre en boucle | mémoire, ou réglage refusé | `docker container inspect zapzap --format '{{.State.OOMKilled}} {{.State.Error}}'` |
| « Session expirée » pour tous | 2 ou 3 | |
| Les coups mettent une seconde | WebSocket perdu, retombé en interrogation | en-têtes `Upgrade` du proxy (nginx) |

`docker restart zapzap` est sans danger : les parties sont écrites à l'arrêt et
reprises au démarrage.

## 2. La base est absente, ou vide

**Ne contournez jamais ce refus avec `NEW_DATABASE=1`.** Un téléphone qui se
connecte à une base vide oublie son compte, pour toujours ; un serveur arrêté ne
fait oublier personne. Si le jeu répond quand même (`new-database`, ou une version
antérieure à ce garde-fou), arrêtez-le avant de comprendre :

```bash
docker stop zapzap
docker volume ls | grep zapzap          # où sont les vraies données ?
docker container inspect zapzap --format '{{range .Mounts}}{{.Name}}{{end}}'    # et celles qu'il monte ?
```

Le volume est préfixé par le nom de projet Compose (`deploy_zapzap-data`
probablement). S'ils diffèrent, relancez avec le bon : `docker compose -p
<préfixe> …`. Si c'est le bon volume et que la base n'y est plus, restaurez (5).

## 3. Le secret a changé

Remettez l'ancien `JWT_SECRET` dans `.env`, puis `bash deploy/install.sh`. Les
joueurs qui ne se sont pas connectés entre-temps retrouvent leur compte. S'il est
perdu, seuls pourront revenir ceux qui ont rattaché une adresse e-mail, et ceux
qui jouent sur un appareil Apple : leur navigateur garde un billet de reprise.

**Un seul compte est pris**, sans que le secret soit en cause : n'y touchez pas.
Le joueur ouvre son profil et choisit « Déconnecter les autres appareils ».

**S'il a fuité**, ce bouton ne protège personne : qui a le secret signe un jeton à
la date qu'il veut. Il faut le changer, et cela ne suffit pas : les billets de
reprise et les liens déjà envoyés rouvriraient des comptes sans lui, et des
notifications partiraient encore vers des appareils étrangers. Mettez le nouveau
secret dans `.env`, relancez `bash deploy/install.sh`, puis videz-les :

```bash
docker exec zapzap node -e "require('better-sqlite3')(process.env.DB_PATH || '/data/zapzap.db').exec('DELETE FROM handoffs; DELETE FROM magic_links; DELETE FROM push_subscriptions')"
```

Tout le monde repart alors de l'inscription, sauf les comptes rattachés à une
adresse e-mail. C'est le prix : ne le faites que si la fuite est certaine. Les
codes à recopier s'éteignent avec le secret, et chaque appareil se réabonne de
lui-même aux notifications.

## 4. Revenir à la version précédente

Quand une nouvelle version ne démarre pas, le déployeur remet l'ancienne de
lui-même. Ce qui suit sert quand elle démarre, mais fonctionne mal.

**Sur la machine :**

```bash
bash deploy/rollback.sh                 # les versions encore sur la machine
bash deploy/rollback.sh <image>         # quelques secondes, sans construction
```

**Sans accès à la machine :**

1. Par l'API, créez un projet Compose `zapzap-retour` : le contenu de
   `deploy/deployer.yml`, où la ligne `ACTION:` devient `ACTION: retour`. Il
   s'exécute aussitôt, une dizaine de secondes, sans rien construire.
2. Son journal doit finir par `▸ En service : …` avec l'ancienne version, puis
   `ZAPZAP_DEPLOY_OK`. `/api/health` ne montre plus le commit fautif.
3. Supprimez ce projet `zapzap-retour`. Ne mettez jamais `retour` dans
   `zapzap-deployer` : chaque déploiement reviendrait en arrière.

**Dans les deux cas, annulez ensuite le commit fautif** (`git revert`, puis
push) : le prochain déploiement le remettrait en ligne. Dans cet ordre, car
reconstruire prend plusieurs minutes. Et par une annulation, jamais en ramenant
la branche à un état antérieur à `deploy/deployer.sh` : le déployeur l'y cherche.

S'il ne reste aucune version sur la machine, l'annulation est la seule voie :
`git revert`, push, puis `npm run deploy -- --ignore-ci`.

### Et la base, que la nouvelle version a déjà transformée ?

**N'y touchez pas : l'ancienne version sait la lire.** Comptes, parties en cours
et historique sont là, y compris ce qui a été joué entre-temps. Cinq détails :
les photos de profil des joueurs passés par la nouvelle version laissent un rond
vide, l'historique d'une partie jouée sous un code déjà servi peut s'ajouter au
lieu de remplacer, et, tant que l'ancienne version tourne, un appareil déconnecté
depuis un autre retrouve son compte, un appareil entré par un code n'attend plus
ses trois jours, et une suppression de compte n'est pas notée : elle serait à refaire
après une restauration (point 5). Rien n'est perdu : les photos reviennent avec la nouvelle version.

La copie d'avant la transformation, `avant-mise-a-jour-<date>.db`, ne sert que si
la transformation elle-même a abîmé quelque chose. La remettre **efface tout ce
qui a été joué depuis** : revenez d'abord à l'ancienne version, puis point 5.

Cette garantie se rejoue à chaque transformation : une version qui *retire* ou
renomme une colonne la romprait. On ajoute d'abord, on retire une version plus
tard.

## 5. Restaurer la base

**Sur la machine :**

```bash
bash deploy/backup.sh || true           # garder l'état actuel, même abîmé
bash deploy/restore.sh                  # les sauvegardes disponibles
bash deploy/restore.sh <fichier>
```

**Sans accès à la machine**, comme au point 4 avec un projet `zapzap-restaurer` :
`ACTION: restaurer` énumère les sauvegardes dans son journal. Recréez-le avec, en
plus, `FICHIER: <celui choisi>` (chemin complet pour ceux de
`/var/backups/zapzap`), puis supprimez-le.

Les comptes supprimés depuis la sauvegarde sont supprimés de nouveau au démarrage :
le journal dit `deletions.replayed`. Le serveur les lit dans
`comptes-supprimes.txt`, à côté de la base. Ne l'effacez pas, et emportez-le si
vous restaurez sur une autre machine.

Tout ce qui a été joué depuis la sauvegarde est perdu. Vérifiez ensuite avec un
vrai téléphone qui avait un compte avant la panne.

## 6. Le serveur s'essouffle

```bash
docker exec zapzap node -e "fetch('http://127.0.0.1:3000/api/metrics').then(r=>r.json()).then(m=>console.log(m.capacity, m.moveMs))"
```

| Mesure | Alerte au-dessus de | Dans `concerns` |
| --- | --- | --- |
| occupation du fil JavaScript, `loopBusyPercent` | 60 % | `event-loop-busy` |
| retard de la boucle au 99ᵉ centile, `loopLagP99Ms` | 50 ms | `event-loop-lag` |
| connexions ouvertes, `connections` | 10 000 | `many-connections` |

**Un pic isolé** se regarde, sans plus. **Occupé, mais peu de connexions** : ce
n'est pas la foule, c'est un défaut ou un voisin de la machine. Gardez les
journaux, puis `docker restart zapzap`. **Franchi aux heures de pointe toute une
semaine** : un seul processus ne suffit plus. Lancer un second conteneur ne
marcherait pas, chaque table vit dans la mémoire d'un seul ; il faut d'abord les
partager, et c'est un chantier de plus d'une semaine.

## 7. Après

Une ligne par incident : quand, combien de temps, qui l'a vu en premier, ce qui
l'a réglé, ce qui l'aurait évité. Si des données personnelles ont pu fuiter ou
être perdues, l'Autorité de protection des données doit en être informée sous
72 heures.
