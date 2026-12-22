# shellcheck shell=bash
#
# Ce que toute mise à jour vérifie avant de remplacer le conteneur.
#
# Lu par install.sh et deployer.sh, après instance.sh ; ils définissent `compose`
# et `die`. Rien ici ne modifie quoi que ce soit : on compare, et on s'arrête au
# moindre doute.

running() { docker container inspect "$CONTAINER" >/dev/null 2>&1; }

running_env() {
  docker container inspect "$CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
    | sed -n "s/^$1=//p" || true
}

running_volume() {
  docker container inspect "$CONTAINER" \
    --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{or .Name .Source}}{{end}}{{end}}' 2>/dev/null || true
}

target_volume() {
  compose config | awk '/^volumes:/{v=1;next} /^[^ ]/{v=0} v && $1=="name:"{print $2}'
}

# Le volume du conteneur en place contient-il une base ?
has_database() {
  local file
  file="$(running_env DB_PATH)"
  docker run --rm --volumes-from "$CONTAINER" --entrypoint sh "$(docker container inspect "$CONTAINER" --format '{{.Image}}')" \
    -c '[ -s "$1" ]' _ "${file:-/data/zapzap.db}"
}

# Le seul accident irréparable : démarrer sur une base vide à côté de la vraie.
# Chaque téléphone qui se connecte oublie alors son compte. On compare donc le
# volume que Compose va monter à celui qui sert.
check_data() {
  local now next
  now="$(running_volume)"
  next="$(target_volume)"
  [[ "$now" == "$next" ]] \
    || die "Les données sont dans « ${now} », et cette mise à jour monterait « ${next} ». Rien n'a été modifié."
  # Le bon volume, mais sans base dedans : le serveur refuserait de démarrer, une
  # version plus ancienne en créerait une vide.
  has_database || die "« ${now} » ne contient pas de base. Rien n'a été modifié : voir deploy/INCIDENT.md, point 2."
}

# Le secret que Compose va transmettre.
target_secret() {
  compose config --format json | grep -m1 -o '"JWT_SECRET": *"[^"]*"' \
    | sed 's/^"JWT_SECRET": *"//; s/"$//; s/\$\$/$/g' || true
}

# Le secret vaut tous les comptes : le changer les rend tous orphelins.
check_secret() {
  local now next
  now="$(running_env JWT_SECRET)"
  next="$(target_secret)"
  [[ -z "$now" || "$now" == "$next" ]] \
    || die "Le JWT_SECRET du .env n'est pas celui du serveur en place : tous les invités perdraient leur compte. Rien n'a été modifié."
}

# L'image en service perd son étiquette à la construction suivante : on lui en
# donne une seconde, celle qu'un retour arrière remettra. Trois suffisent, et le
# disque est partagé ; seules nos propres étiquettes sont retirées.
keep_running_image() {
  docker tag "$(docker container inspect "$CONTAINER" --format '{{.Image}}')" "${IMAGE_REPO}:avant-$(date -u +%Y%m%d-%H%M%S)"
  docker images "$IMAGE_REPO" --format '{{.Tag}}' | { grep '^avant-' || true; } | sort -r | tail -n +4 \
    | while read -r tag; do docker rmi "${IMAGE_REPO}:${tag}" >/dev/null || true; done
}

# Le nom est le bon, mais est-ce la bonne instance ? Une préproduction appelée
# « zapzap » par erreur remplacerait le conteneur des joueurs, et l'inverse aussi.
check_owner() {
  running || return 0
  [[ "$(running_env INSTANCE)" == "$INSTANCE" ]] \
    || die "« ${CONTAINER} » n'est pas à cette instance (${INSTANCE:-production}). Rien n'a été modifié."
}

# La préproduction ne touche pas aux joueurs : ni leur base, ni leur secret. À
# appeler avant chaque démarrage. Le serveur refuse de son côté une base qui n'est
# pas à lui ; ici, on s'arrête avant même de créer le conteneur.
check_isolation() {
  check_owner
  [[ -n "$INSTANCE" ]] || return 0
  local volume holders
  volume="$(target_volume)"
  [[ -n "$volume" ]] || die "Impossible de savoir quel volume serait monté. Rien n'a été modifié."
  # Le nom que Compose donne aux données des joueurs, quel que soit le projet.
  [[ ! "$volume" =~ (^|_)zapzap-data$ ]] \
    || die "« ${volume} » est un volume de production. La préproduction ne le montera pas."
  # Sous tout autre nom : un volume déjà monté ailleurs n'est pas le nôtre.
  holders="$(docker ps -a --filter "volume=${volume}" --format '{{.Names}}' | { grep -vx "$CONTAINER" || true; })"
  [[ -z "$holders" ]] || die "« ${volume} » est déjà monté par : ${holders//$'\n'/, }. La préproduction ne le partagera pas."
  [[ "$(target_secret)" != "$(docker container inspect zapzap --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | sed -n 's/^JWT_SECRET=//p')" ]] \
    || die "La préproduction a le même secret que la production : un jeton de l'une ouvrirait l'autre. Changez PREPROD_JWT_SECRET."
}
