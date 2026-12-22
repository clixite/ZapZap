# ZapZap ne va pas bien

Une page, dans l'ordre. En root sur le VPS, depuis `/opt/zapzap`.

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
| `new-database` | une base vide vient d'être créée | **2, immédiatement** |
| `secret-changed` | le `JWT_SECRET` a changé | **3** |
| `503`, `database.unavailable` | disque plein (`df -h`) | libérer : `docker builder prune` n'efface que du cache. Le jeu se rétablit seul |
| le même, avec de la place | base abîmée, ou volume en lecture seule | 5 |
| Cassé depuis un déploiement | la nouvelle version | 4 |
| `event-loop-busy`, `event-loop-lag`, `many-connections` | un seuil de capacité est franchi | 6 |
| `stalledTables` monte | des tables figées, relancées par le chien de garde : un défaut du jeu | journal : `grep figée`, puis un ticket |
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
perdu, seuls ceux qui ont rattaché une adresse e-mail pourront revenir.

## 4. Revenir à la version précédente

```bash
bash deploy/rollback.sh                 # les versions encore sur la machine
bash deploy/rollback.sh <image>         # quelques secondes, sans construction
```

Les données ne bougent pas. L'ancienne version ignore ce que la nouvelle a pu
ajouter à la base : une photo de profil changée entre-temps peut manquer, un
compte non. **Ensuite, annulez le commit fautif sur la branche** (`git revert`,
puis push) : le prochain déploiement la reconstruirait.

Si aucune image n'est restée, c'est la seule voie : `git revert`, push, et
`npm run deploy -- --ignore-ci`. Comptez plusieurs minutes.

## 5. Restaurer la base

```bash
bash deploy/backup.sh || true           # garder l'état actuel, même abîmé
bash deploy/restore.sh                  # les sauvegardes disponibles
bash deploy/restore.sh <fichier>
```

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
