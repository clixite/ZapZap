#!/usr/bin/env bash
#
# Le travail du déployeur, lancé par deploy/deployer.yml dans un conteneur
# `docker:cli` du VPS. Tout passe par la socket Docker : ni le réseau ni les
# outils de la machine ne lui sont accessibles.
#
#   ACTION=            met en ligne l'état de la branche (par défaut)
#   ACTION=retour      remet la version précédente, sans rien construire
#   ACTION=restaurer   remet la sauvegarde FICHIER ; sans FICHIER, les énumère
#
# Chaque passage commence par ZAPZAP_DEPLOY_DEBUT et finit par ZAPZAP_DEPLOY_OK
# ou ZAPZAP_DEPLOY_ECHEC : c'est ce que lit scripts/deploy.mjs.

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

step() { printf '▸ %s\n' "$1"; }
die() {
  trap - EXIT
  printf '✗ %s\nZAPZAP_DEPLOY_ECHEC\n' "$1" >&2
  exit 1
}
# Une commande qui échoue sans passer par `die` doit se voir aussi.
trap 'code=$?; [[ $code == 0 ]] || { echo ZAPZAP_DEPLOY_ECHEC >&2; exit "$code"; }' EXIT
# shellcheck source=deploy/safeguards.sh
source deploy/safeguards.sh

compose() {
  docker compose -p deploy -f deploy/docker-compose.yml -f deploy/docker-compose.traefik.yml --env-file .env "$@"
}
# Une mise à jour ne crée jamais de base, même si le .env l'autorise encore.
export NEW_DATABASE=0

version() { docker run --rm --entrypoint cat "$1" BUILD_ID 2>/dev/null || echo 'version sans estampille'; }

# Le serveur répond-il, base comprise ? Depuis son propre conteneur.
healthy() {
  for _ in $(seq 1 45); do
    if docker exec zapzap node -e \
      "fetch('http://127.0.0.1:3000/api/health').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

put_back() {
  # L'ancienne version créerait une base vide si elle n'en trouvait pas. Mieux
  # vaut un serveur en panne qu'un serveur qui fait oublier les comptes.
  has_database || { docker stop zapzap >/dev/null || true; die "Plus de base sur le volume : le serveur est arrêté. Voir deploy/INCIDENT.md, point 2."; }
  docker tag "$1" zapzap:latest
  compose up -d --no-build
  healthy
}

update() {
  if running; then
    step "Contrôle des données en place"
    check_data
    check_secret
    PREVIOUS="$(docker container inspect zapzap --format '{{.Image}}')"
    step "Sauvegarde"
    bash deploy/backup.sh || die "Pas de sauvegarde, pas de mise à jour. L'ancienne version continue de servir."
    keep_running_image
  else
    docker volume inspect "$(target_volume)" >/dev/null 2>&1 \
      || die "Ni conteneur ni données : une première installation passe par deploy/install.sh."
    PREVIOUS=''
  fi

  step "Construction de $(git rev-parse --short HEAD)"
  GIT_COMMIT="$(git rev-parse HEAD)" compose build || die "La construction a échoué. L'ancienne version continue de servir."
  step "Mise en service"
  if compose up -d --no-build && healthy; then return 0; fi

  docker logs zapzap --tail 15 >&2 || true
  [[ -n "$PREVIOUS" ]] || die "La nouvelle version ne répond pas."
  step "La nouvelle version ne répond pas : retour à la précédente"
  put_back "$PREVIOUS" || die "L'ancienne version ne répond pas non plus. Voir deploy/INCIDENT.md."
  die "La nouvelle version ne démarre pas. L'ancienne est de nouveau en service."
}

rollback() {
  running || die "Pas de conteneur « zapzap »."
  local current target='' tag
  current="$(docker container inspect zapzap --format '{{.Image}}')"
  for tag in $(docker images zapzap --format '{{.Tag}}' | { grep '^avant-' || true; } | sort -r); do
    if [[ "$(docker image inspect "zapzap:${tag}" --format '{{.Id}}')" != "$current" ]]; then
      target="zapzap:${tag}"
      break
    fi
  done
  [[ -n "$target" ]] || die "Aucune version précédente sur la machine. Annulez le commit sur GitHub, puis déployez."
  check_data
  check_secret
  step "De $(version "$current") à $(version "$target")"
  put_back "$target" || die "Cette version ne répond pas. Voir deploy/INCIDENT.md."
}

echo "ZAPZAP_DEPLOY_DEBUT $(date -u +%Y-%m-%dT%H:%M:%SZ) $(git rev-parse --short HEAD) ${ACTION:-}"
case "${ACTION:-}" in
  '' | deployer) update ;;
  retour) rollback ;;
  restaurer) YES=1 bash deploy/restore.sh ${FICHIER:+"$FICHIER"} ;;
  *) die "Action inconnue : ${ACTION}" ;;
esac
step "En service : $(version "$(docker container inspect zapzap --format '{{.Image}}')")"
echo ZAPZAP_DEPLOY_OK
