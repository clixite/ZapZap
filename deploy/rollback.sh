#!/usr/bin/env bash
#
# Remet en service une version précédente, sans rien reconstruire.
#
# Les images des versions passées restent sur la machine tant que personne ne
# les efface (`docker image prune` les emporte). Les données ne sont pas
# touchées : si c'est la base qui pose problème, voir deploy/restore.sh.
#
# Usage, en root sur le VPS :
#   bash deploy/rollback.sh              liste les versions disponibles
#   bash deploy/rollback.sh <image>      remet celle-ci (identifiant ou étiquette)
#   INSTANCE=preprod bash deploy/rollback.sh …   sur la préproduction

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
die() { printf '\033[1;31m  ✗ %s\033[0m\n' "$1" >&2; exit 1; }
# shellcheck source=deploy/instance.sh
source deploy/instance.sh
version() { docker run --rm --entrypoint cat "$1" BUILD_ID 2>/dev/null || echo 'version antérieure à l’estampille'; }

docker container inspect "$CONTAINER" >/dev/null 2>&1 || die "Pas de conteneur « ${CONTAINER} » sur cette machine."
CURRENT="$(docker container inspect "$CONTAINER" --format '{{.Image}}')"

if [[ $# -eq 0 ]]; then
  # Étiquetées à son nom, ou marquées par le Dockerfile quand un autre outil a
  # construit par-dessus et leur a pris leur étiquette.
  { docker images -a --no-trunc -q "$IMAGE_REPO"; docker images -a --no-trunc -q --filter label=org.opencontainers.image.title=ZapZap; } \
    | sort -u | while read -r id; do
      printf '%s\t%s\t%s\t%s\n' "$(docker image inspect "$id" --format '{{.Created}}' | cut -c1-16)" \
        "$(cut -d: -f2 <<<"$id" | cut -c1-12)" "$(version "$id")" "$([[ "$id" == "$CURRENT" ]] && echo '← en service' || true)"
    done | sort -r
  exit 0
fi

TARGET="$(docker image inspect "$1" --format '{{.Id}}' 2>/dev/null)" || die "Image introuvable : $1"
[[ "$TARGET" != "$CURRENT" ]] || die "Cette version est déjà en service."

printf '  En service : %s\n  À remettre : %s\n' "$(version "$CURRENT")" "$(version "$TARGET")"
docker tag "$TARGET" "${IMAGE_REPO}:latest"
NO_BUILD=1 exec bash deploy/install.sh
