# shellcheck shell=bash
#
# Ce que toute mise à jour vérifie avant de remplacer le conteneur.
#
# Lu par install.sh et deployer.sh, qui définissent `compose` et `die`. Rien ici
# ne modifie quoi que ce soit : on compare, et on s'arrête au moindre doute.

running() { docker container inspect zapzap >/dev/null 2>&1; }

running_env() {
  docker container inspect zapzap --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
    | sed -n "s/^$1=//p" || true
}

running_volume() {
  docker container inspect zapzap \
    --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{or .Name .Source}}{{end}}{{end}}' 2>/dev/null || true
}

target_volume() {
  compose config | awk '/^volumes:/{v=1;next} /^[^ ]/{v=0} v && $1=="name:"{print $2}'
}

# Le volume du conteneur en place contient-il une base ?
has_database() {
  local file
  file="$(running_env DB_PATH)"
  docker run --rm --volumes-from zapzap --entrypoint sh "$(docker container inspect zapzap --format '{{.Image}}')" \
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

# Le secret vaut tous les comptes : le changer les rend tous orphelins.
check_secret() {
  local now next
  now="$(running_env JWT_SECRET)"
  next="$(compose config --format json | grep -m1 -o '"JWT_SECRET": *"[^"]*"' \
    | sed 's/^"JWT_SECRET": *"//; s/"$//; s/\$\$/$/g' || true)"
  [[ -z "$now" || "$now" == "$next" ]] \
    || die "Le JWT_SECRET du .env n'est pas celui du serveur en place : tous les invités perdraient leur compte. Rien n'a été modifié."
}

# L'image en service perd son étiquette à la construction suivante : on lui en
# donne une seconde, celle qu'un retour arrière remettra. Trois suffisent, et le
# disque est partagé ; seules nos propres étiquettes sont retirées.
keep_running_image() {
  docker tag "$(docker container inspect zapzap --format '{{.Image}}')" "zapzap:avant-$(date -u +%Y%m%d-%H%M%S)"
  docker images zapzap --format '{{.Tag}}' | { grep '^avant-' || true; } | sort -r | tail -n +4 \
    | while read -r tag; do docker rmi "zapzap:${tag}" >/dev/null || true; done
}
