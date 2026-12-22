#!/usr/bin/env bash
#
# Le travail du déployeur, lancé par deploy/deployer.yml dans un conteneur
# `docker:cli` du VPS. Tout passe par la socket Docker : ni le réseau ni les
# outils de la machine ne lui sont accessibles.
#
#   ACTION=            met en ligne l'état de la branche (par défaut)
#   ACTION=retour      remet la version précédente, sans rien construire
#   ACTION=restaurer   remet la sauvegarde FICHIER ; sans FICHIER, les énumère
#   ACTION=promouvoir  met en production l'image qui tourne en préproduction, telle
#                      quelle : ce qui a été essayé est ce qui est servi
#
#   ACTION=preprod, preprod-retour, preprod-restaurer : la même chose que les trois
#   premières, sur la préproduction.

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

step() { printf '▸ %s\n' "$1"; }
die() { printf '✗ %s\n' "$1" >&2; exit 1; }

# L'instance passe par ACTION : deployer.yml ne connaît qu'elle, et n'a donc pas à
# être réinstallé.
case "${ACTION:-}" in
  preprod) INSTANCE=preprod ACTION='' ;;
  preprod-*) INSTANCE=preprod ACTION="${ACTION#preprod-}" ;;
esac
# shellcheck source=deploy/instance.sh
source deploy/instance.sh
# shellcheck source=deploy/safeguards.sh
source deploy/safeguards.sh

compose() {
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE_APP" -f "$COMPOSE_FILE_TRAEFIK" --env-file "$ENV_NAME" "$@"
}
# Une mise à jour ne crée jamais de base, même si le .env l'autorise encore.
export NEW_DATABASE=0

version() { docker run --rm --entrypoint cat "$1" BUILD_ID 2>/dev/null || echo 'version sans estampille'; }

# Le serveur répond-il, base comprise ? Depuis son propre conteneur. Trois
# redémarrages d'affilée valent réponse : attendre davantage prolonge la coupure.
healthy() {
  for _ in $(seq 1 45); do
    if docker exec "${1:-$CONTAINER}" node -e \
      "fetch('http://127.0.0.1:3000/api/health').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then
      return 0
    fi
    [[ "$(docker container inspect "${1:-$CONTAINER}" --format '{{.RestartCount}}')" -lt 3 ]] || return 1
    sleep 2
  done
  return 1
}

put_back() {
  # L'ancienne version créerait une base vide si elle n'en trouvait pas. Mieux
  # vaut un serveur en panne qu'un serveur qui fait oublier les comptes.
  has_database || { docker stop "$CONTAINER" >/dev/null || true; die "Plus de base sur le volume : le serveur est arrêté. Voir deploy/INCIDENT.md, point 2."; }
  docker tag "$1" "${IMAGE_REPO}:latest"
  compose up -d --no-build
  healthy
}

# Avant de remplacer le conteneur en place : ses données, une copie, une issue.
secure_running() {
  if running; then
    step "Contrôle des données en place"
    check_data
    check_secret
    PREVIOUS="$(docker container inspect "$CONTAINER" --format '{{.Image}}')"
    step "Sauvegarde"
    bash deploy/backup.sh || die "Pas de sauvegarde, pas de mise à jour. L'ancienne version continue de servir."
    keep_running_image
  else
    docker volume inspect "$(target_volume)" >/dev/null 2>&1 \
      || die "Ni conteneur ni données : une première installation passe par deploy/install.sh."
    PREVIOUS=''
  fi
}

# Met en service l'image étiquetée « latest », ou remet la précédente.
swap() {
  step "Mise en service"
  if compose up -d --no-build && healthy; then return 0; fi

  docker logs "$CONTAINER" --tail 15 >&2 || true
  [[ -n "$PREVIOUS" ]] || die "La nouvelle version ne répond pas."
  step "La nouvelle version ne répond pas : retour à la précédente"
  put_back "$PREVIOUS" || die "L'ancienne version ne répond pas non plus. Voir deploy/INCIDENT.md."
  die "La nouvelle version ne démarre pas. L'ancienne est de nouveau en service."
}

update() {
  secure_running
  step "Construction de $(git rev-parse --short HEAD)"
  GIT_COMMIT="$(git rev-parse HEAD)" compose build || die "La construction a échoué. L'ancienne version continue de servir."
  swap
}

# Rien n'est construit : l'image essayée en préproduction reçoit l'étiquette de la
# production. On la désigne par son identifiant, qu'une construction lancée entre
# temps ne déplace pas.
promote() {
  local tried
  tried="$(docker container inspect "$PREPROD_CONTAINER" --format '{{.Image}}' 2>/dev/null)" \
    || die "Pas de préproduction sur cette machine : rien à promouvoir."
  healthy "$PREPROD_CONTAINER" || die "La préproduction ne répond pas : on ne promeut pas une version qui ne tourne pas."
  running || die "Pas de conteneur « ${CONTAINER} » : une première installation passe par deploy/install.sh."
  [[ "$tried" != "$(docker container inspect "$CONTAINER" --format '{{.Image}}')" ]] \
    || { step "La production sert déjà cette image."; return 0; }
  secure_running
  step "Promotion de $(version "$tried")"
  docker tag "$tried" "${IMAGE_REPO}:latest"
  swap
  [[ "$(docker container inspect "$CONTAINER" --format '{{.Image}}')" == "$tried" ]] \
    || die "L'image en service n'est pas celle de la préproduction. Voir deploy/INCIDENT.md, point 4."
}

rollback() {
  running || die "Pas de conteneur « ${CONTAINER} »."
  local current target='' tag
  current="$(docker container inspect "$CONTAINER" --format '{{.Image}}')"
  for tag in $(docker images "$IMAGE_REPO" --format '{{.Tag}}' | { grep '^avant-' || true; } | sort -r); do
    if [[ "$(docker image inspect "${IMAGE_REPO}:${tag}" --format '{{.Id}}')" != "$current" ]]; then
      target="${IMAGE_REPO}:${tag}"
      break
    fi
  done
  [[ -n "$target" ]] || die "Aucune version précédente sur la machine. Annulez le commit sur GitHub, puis déployez."
  check_data
  check_secret
  step "De $(version "$current") à $(version "$target")"
  put_back "$target" || die "Cette version ne répond pas. Voir deploy/INCIDENT.md."
}

# Deux passages à la fois, un par instance, se partageraient dossier et étiquettes.
exec 9<.
flock -n 9 || die "Un autre déploiement est en cours. Relancez celui-ci quand il aura fini."

check_isolation
case "${ACTION:-}" in
  '' | deployer) update ;;
  retour) rollback ;;
  promouvoir)
    [[ -z "$INSTANCE" ]] || die "On ne promeut que vers la production."
    promote
    ;;
  restaurer) YES=1 bash deploy/restore.sh ${FICHIER:+"$FICHIER"} ;;
  *) die "Action inconnue : ${ACTION}" ;;
esac
step "En service : $(version "$(docker container inspect "$CONTAINER" --format '{{.Image}}')")"
