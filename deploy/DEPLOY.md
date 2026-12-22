# Mettre ZapZap en ligne

Le service tourne sur un VPS partagé avec d'autres applications, dont Rikiki,
derrière Traefik. Tout ce qui suit est conçu pour **cohabiter sans rien
toucher** : port interne dédié, conteneur et volume nommés à part, et un seul
fichier de routeur ajouté à la configuration du proxy.

Quelque chose est cassé maintenant ? → [INCIDENT.md](INCIDENT.md)

## Avant le prochain déploiement, une fois

La chaîne change : l'image, son démarrage et ses limites. Sur le VPS, en root,
avant d'appuyer sur le bouton :

```bash
cd /opt/zapzap && git pull

# 1. Le vrai volume de la production. Notez-le.
docker container inspect zapzap --format '{{range .Mounts}}{{.Name}} → {{.Destination}}{{end}}'

# 2. Une sauvegarde vérifiée, hors du conteneur. Marche avec la version en place.
bash deploy/backup.sh

# 3. Un second nom pour l'image en service : sans lui, la prochaine construction
#    lui prend le sien, et il n'y a plus rien vers quoi revenir.
docker tag "$(docker container inspect zapzap --format '{{.Image}}')" zapzap:avant-exploitation
```

Mettez aussi en lieu sûr, **hors du serveur**, le `JWT_SECRET` de
`/opt/zapzap/.env`.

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
--ignore-ci`. Il presse ensuite un bouton posé sur le VPS, le déployeur (voir
plus bas), attend la nouvelle version, puis vérifie que la base répond, qu'elle
n'est pas neuve, et que le commit servi est bien celui demandé.

**Depuis le VPS**, si l'on y est déjà connecté :

```bash
cd /opt/zapzap && git pull && bash deploy/install.sh
```

Cette voie en fait plus que l'autre : elle s'arrête si la mise à jour devait
monter un autre volume que celui des joueurs, garde l'image en place sous un
second nom, et sauvegarde la base avant de commencer.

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
dernières puis une par semaine pendant quatre semaines. Un compte supprimé y
subsiste donc cinq semaines environ : à écrire dans la politique de
confidentialité. Cela protège d'une erreur ou d'un fichier abîmé, **pas de la
perte du disque**.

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

Reste à brancher une surveillance externe, chez le fournisseur de votre choix :
toutes les minutes sur `/api/health`, alerte si le code n'est pas `200` **ou** si
la réponse ne contient pas `"concerns":[]`, et alerte sur l'expiration du
certificat.

```bash
docker exec zapzap node -e "fetch('http://127.0.0.1:3000/api/metrics').then(r=>r.json()).then(console.log)"
docker logs zapzap --since 1h 2>&1 | grep '"level":"error"'     # ce qui a cassé
docker logs zapzap 2>&1 | grep '"event":"metrics"'              # une ligne toutes les 5 min
```

`stalledTables` compte les tables que le chien de garde a trouvées figées et
relancées : zéro est la seule bonne valeur. Les compteurs repartent de zéro à
chaque démarrage. Les journaux ne dépassent pas 50 Mo et ne contiennent ni
pseudo, ni adresse, ni jeton.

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

Une seconde instance sur la même machine, avec sa propre base :

```bash
cat > .env.preprod <<FIN
JWT_SECRET=$(openssl rand -hex 32)
CONTAINER_NAME=zapzap-preprod
IMAGE=zapzap:preprod
PORT_BINDING=127.0.0.1:3211:3000
PUBLIC_URL=http://localhost:3211
FIN
# NEW_DATABASE=1 : la première fois seulement
NEW_DATABASE=1 docker compose -p zapzap-preprod --env-file .env.preprod -f deploy/docker-compose.yml up -d --build
ssh -L 3211:127.0.0.1:3211 <le VPS>       # depuis votre poste, puis http://localhost:3211
```

**N'y ajoutez pas `docker-compose.traefik.yml`.** Les deux conteneurs
répondraient au même nom sur le réseau `proxy`, et Traefik enverrait un joueur
sur deux vers la préproduction. Une adresse publique demande un second routeur
et un second nom de service. `CONTAINER_NAME=zapzap-preprod bash
deploy/backup.sh` et `restore.sh` s'y appliquent aussi : c'est l'endroit où
s'entraîner à restaurer.

## Le déployeur, à verser au dépôt

`npm run deploy` relance un projet Compose nommé `zapzap-deployer`, installé à la
main sur le VPS et **absent de ce dépôt**. On en sait ceci : il tire la branche,
reconstruit l'image, relance le service et s'éteint. Tant que sa définition n'est
pas ici, personne ne peut la relire ni la refaire si la machine est perdue. Pour
la récupérer :

```bash
docker ps -a --filter label=com.docker.compose.project=zapzap-deployer
docker inspect <conteneur> --format '{{json .Config.Cmd}} {{json .Config.Entrypoint}} {{json .Mounts}} {{json .Config.Labels}}'
```

Puis la recopier dans `deploy/deployer/`, **sans ses secrets**, et vérifier trois
choses : la branche tirée est celle que contrôle `scripts/deploy.mjs`
(`DEPLOY_BRANCH`), il utilise bien ce `docker-compose.yml`, et il ne lance pas de
`docker image prune`, qui effacerait les versions vers lesquelles revenir.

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
