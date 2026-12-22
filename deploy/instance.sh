# shellcheck shell=bash
#
# De quelle instance parle-t-on ? Lu par tous les scripts de ce dossier.
#
#   INSTANCE=          la production. Rien à préciser, jamais.
#   INSTANCE=preprod   la préproduction, sur la même machine
#
# Les noms, le port et le domaine se changent par CONTAINER_NAME, PORT et DOMAIN.
# Le volume de la production, lui, ne se règle pas : il suit le nom du projet, et
# le nommer ici serait se donner l'occasion de se tromper.

# Exportée : ces scripts s'appellent entre eux.
export INSTANCE="${INSTANCE:-}"
PREPROD_CONTAINER=zapzap-preprod

case "$INSTANCE" in
  '')
    CONTAINER="${CONTAINER_NAME:-zapzap}"
    IMAGE_REPO=zapzap
    PROJECT=deploy
    COMPOSE_FILE_APP=deploy/docker-compose.yml
    COMPOSE_FILE_TRAEFIK=deploy/docker-compose.traefik.yml
    ENV_NAME=.env
    PORT="${PORT:-3210}"
    DOMAIN="${DOMAIN:-zapzap.clixite-prod.cloud}"
    BACKUP_DIR="${BACKUP_DIR:-/var/backups/zapzap}"
    ;;
  preprod)
    ENV_NAME=.env.preprod
    # Choisis à l'installation, puis relus : une mise à jour ne les ramène pas au défaut.
    remembered() { sed -n "s/^$1=//p" "$(dirname "${BASH_SOURCE[0]}")/../${ENV_NAME}" 2>/dev/null | tail -n 1 || true; }
    CONTAINER="${CONTAINER_NAME:-$PREPROD_CONTAINER}"
    IMAGE_REPO=zapzap-preprod
    PROJECT=zapzap-preprod
    COMPOSE_FILE_APP=deploy/docker-compose.preprod.yml
    COMPOSE_FILE_TRAEFIK=deploy/docker-compose.preprod.traefik.yml
    PORT="${PORT:-$(remembered PREPROD_PORT)}"
    PORT="${PORT:-3211}"
    DOMAIN="${DOMAIN:-$(remembered PREPROD_DOMAIN)}"
    DOMAIN="${DOMAIN:-zapzap-preprod.clixite-prod.cloud}"
    # Sous le dossier de la production : c'est le seul que le déployeur monte.
    BACKUP_DIR="${BACKUP_DIR:-/var/backups/zapzap/preprod}"
    # Le contrôle à chaud efface son compte en partant : ici, une base sans personne
    # est normale, et ne doit pas interdire la mise à jour suivante.
    export ALLOW_EMPTY="${ALLOW_EMPTY:-1}"
    export CONTAINER_NAME="$CONTAINER" PREPROD_PORT="$PORT" PREPROD_DOMAIN="$DOMAIN"
    # Réclamé par le fichier de production, dont celui-ci hérite, et aussitôt
    # remplacé. Le .env.preprod ne le définit pas, à dessein : lancé par erreur avec
    # lui, le fichier de production s'arrête faute de secret.
    export JWT_SECRET=remplace-par-PREPROD_JWT_SECRET
    ;;
  *)
    printf '✗ Instance inconnue : « %s ». Attendu : rien (la production), ou preprod.\n' "$INSTANCE" >&2
    exit 1
    ;;
esac
