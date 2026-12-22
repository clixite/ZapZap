#!/usr/bin/env bash
#
# Installation de ZapZap sur le VPS.
#
# La machine héberge déjà d'autres services — Rikiki, entre autres — derrière un
# reverse proxy en place. Ce script part donc d'un principe simple : il n'ajoute
# que ce qui lui appartient et ne modifie jamais une configuration existante.
# Concrètement, il crée un fichier de site nginx qui n'existait pas, et démarre
# un conteneur sur un port qui n'est utilisé par personne.
#
# Usage, en root sur le VPS :
#   bash deploy/install.sh
#
# La préproduction, sur la même machine, s'installe à part (deploy/DEPLOY.md) :
#   INSTANCE=preprod bash deploy/install.sh
#
# Variables acceptées :
#   DOMAIN     domaine du service   (défaut : zapzap.clixite-prod.cloud)
#   PORT       port interne publié  (défaut : 3210)
#              (préproduction : zapzap-preprod.clixite-prod.cloud et 3211)
#   EMAIL      contact Let's Encrypt (défaut : support@clixite.be)
#   NO_BUILD=1 redémarre sur l'image zapzap:latest déjà présente, sans construire
#              (c'est ce que fait deploy/rollback.sh)
#   NEW_SECRET=1    accepte de changer le JWT_SECRET : tous les invités perdent leur compte
#   NEW_DATABASE=1  accepte de créer une base alors qu'il en existe une autre

set -euo pipefail

EMAIL="${EMAIL:-support@clixite.be}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=deploy/instance.sh
source "${APP_DIR}/deploy/instance.sh"
ENV_FILE="${APP_DIR}/${ENV_NAME}"

info() { printf '\n\033[1;36m▸ %s\033[0m\n' "$1"; }
warn() { printf '\033[1;33m  ! %s\033[0m\n' "$1"; }
die() { printf '\033[1;31m  ✗ %s\033[0m\n' "$1" >&2; exit 1; }
# shellcheck source=deploy/safeguards.sh
source "${APP_DIR}/deploy/safeguards.sh"

[[ $EUID -eq 0 ]] || die "À lancer en root."

# Le routeur Traefik à nos noms. Pour la production, c'est le fichier tel quel.
router_file() {
  sed -e "s|zapzap\.clixite-prod\.cloud|${DOMAIN}|" -e "s|^    zapzap:|    ${CONTAINER}:|" \
    -e "s|service: zapzap$|service: ${CONTAINER}|" -e "s|//zapzap:|//${CONTAINER}:|" "${APP_DIR}/deploy/traefik-zapzap.yml"
}
show_password() {
  [[ -z "$INSTANCE" ]] || echo "  Mot de passe : grep PREPROD_PASSWORD ${ENV_FILE}  (n'importe quel nom d'utilisateur)"
}

# ---------------------------------------------------------------------------
info "Docker"
# ---------------------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
  warn "Docker absent, installation."
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || die "Le plugin docker compose est requis."
echo "  Docker $(docker --version | awk '{print $3}' | tr -d ,)"

# ---------------------------------------------------------------------------
info "Port interne"
# ---------------------------------------------------------------------------
# Un port déjà pris signifierait qu'on marche sur un service existant — sauf
# s'il est tenu par ZapZap lui-même, ce qui est le cas normal d'une mise à
# jour. Sans cette exception, le script refusait tout redéploiement en
# accusant l'application d'occuper sa propre place.
if docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  echo "  ${PORT} est occupé par ZapZap : c'est une mise à jour."
elif ss -ltn "sport = :${PORT}" 2>/dev/null | grep -q ":${PORT}"; then
  die "Le port ${PORT} est pris par un autre service. Relancez avec PORT=<autre> bash deploy/install.sh"
else
  echo "  ${PORT} est libre."
fi

# ---------------------------------------------------------------------------
info "Secrets"
# ---------------------------------------------------------------------------
# Un conteneur déjà en service a un secret, lu peut-être ailleurs que dans ce
# .env : en générer un second ici effacerait tous les comptes.
if [[ "$INSTANCE" == preprod ]]; then
  if [[ ! -f "$ENV_FILE" ]]; then
    ( umask 077; cat > "$ENV_FILE" ) <<EOF
# La préproduction, et elle seule. Rien ici ne vient du .env de la production, et
# rien ne doit en venir : ni le secret, ni la clé d'envoi des e-mails.
PREPROD_JWT_SECRET=$(openssl rand -hex 32)
PREPROD_PASSWORD=$(openssl rand -hex 12)
PREPROD_DOMAIN=${DOMAIN}
PREPROD_PORT=${PORT}
EOF
    echo "  Écrit dans ${ENV_FILE} (lisible par root seulement)."
  fi
elif [[ -f "$ENV_FILE" ]] && grep -q '^JWT_SECRET=' "$ENV_FILE"; then
  echo "  .env existant conservé — le secret n'est pas régénéré."
  echo "  (le régénérer déconnecterait tous les joueurs.)"
elif [[ -n "$(running_env JWT_SECRET)" && "${NEW_SECRET:-0}" != 1 ]]; then
  die "${ENV_FILE} n'a pas de JWT_SECRET, alors que ZapZap tourne avec un. Recopiez-le d'abord : docker exec ${CONTAINER} printenv JWT_SECRET"
else
  info "Génération du secret de signature"
  cat > "$ENV_FILE" <<EOF
PUBLIC_URL=https://${DOMAIN}
JWT_SECRET=$(openssl rand -hex 32)
BOT_DELAY_MS=800
TURN_TIMEOUT_MS=45000
EOF
  chmod 600 "$ENV_FILE"
  echo "  Écrit dans ${ENV_FILE} (lisible par root seulement)."
fi

# ---------------------------------------------------------------------------
info "Reverse proxy en place"
# ---------------------------------------------------------------------------
# Sur le VPS, c'est un Traefik en file provider qui tient les ports 80/443 : on
# le détecte avant de construire, pour attacher le conteneur au réseau `proxy`
# dès son démarrage plutôt qu'après coup.
TRAEFIK_CONFIG_DIR=""
COMPOSE_FILES=(-f "$COMPOSE_FILE_APP")
if docker ps --format '{{.Names}}' | grep -qx traefik; then
  TRAEFIK_CONFIG_DIR="$(docker inspect traefik \
    --format '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}' 2>/dev/null || true)"
fi
if [[ -n "$TRAEFIK_CONFIG_DIR" ]]; then
  echo "  Traefik détecté (config : ${TRAEFIK_CONFIG_DIR})."
  docker network inspect proxy >/dev/null 2>&1 || die "Traefik présent mais pas de réseau « proxy »."
  COMPOSE_FILES+=(-f "$COMPOSE_FILE_TRAEFIK")
else
  echo "  Pas de Traefik : on tentera nginx plus loin."
fi

# ---------------------------------------------------------------------------
info "Construction et démarrage"
# ---------------------------------------------------------------------------
cd "$APP_DIR"
export PORT_BINDING="127.0.0.1:${PORT}:3000"

# Le nom de projet décide du nom du volume. Un conteneur déjà en service impose
# le sien, quel que soit l'outil qui l'a créé.
if [[ -n "$INSTANCE" ]]; then
  COMPOSE_FILES+=(-p "$PROJECT")
elif running; then
  PROJECT="$(docker container inspect "$CONTAINER" --format '{{index .Config.Labels "com.docker.compose.project"}}')"
  [[ -z "$PROJECT" ]] || COMPOSE_FILES+=(-p "$PROJECT")
fi
compose() { docker compose "${COMPOSE_FILES[@]}" --env-file "$ENV_FILE" "$@"; }

# Jamais de base neuve lors d'une mise à jour, même si un .env l'autorise encore.
NEW_DATABASE_ASKED="${NEW_DATABASE:-0}"
export NEW_DATABASE=0
check_isolation
if running; then
  check_data
  [[ "${NEW_SECRET:-0}" == 1 ]] || check_secret
  keep_running_image || warn "L'image en service n'a pas pu être mise de côté."
  bash deploy/backup.sh || warn "Pas de sauvegarde avant mise à jour : la dernière est celle du serveur."
elif ! docker volume inspect "$(target_volume)" >/dev/null 2>&1; then
  # La préproduction part toujours d'une base neuve, à côté de la vraie.
  OTHERS="$([[ -n "$INSTANCE" ]] || docker volume ls --format '{{.Name}}' | grep -E '(^|_)zapzap-data$' || true)"
  [[ -z "$OTHERS" || "$NEW_DATABASE_ASKED" == 1 ]] \
    || die "« $(target_volume) » n'existe pas, mais il y a déjà : ${OTHERS//$'\n'/, }. Voir deploy/DEPLOY.md, ou NEW_DATABASE=1 pour repartir de zéro."
  NEW_DATABASE=1
fi
echo "  Données : volume $(target_volume)"

if [[ "${NO_BUILD:-0}" == 1 ]]; then
  compose up -d --no-build
else
  GIT_COMMIT="$(git rev-parse HEAD 2>/dev/null || true)" compose up -d --build
fi

info "Attente du serveur"
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "  Le serveur répond."
    break
  fi
  sleep 2
done
if ! curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  docker logs "$CONTAINER" --tail 5 >&2 || true
  die "Le serveur ne répond pas. Voir : docker logs ${CONTAINER} — et deploy/INCIDENT.md pour revenir en arrière."
fi
if [[ "$NEW_DATABASE" == 1 ]]; then
  # La base existe : on retire aussitôt l'autorisation d'en créer une.
  NEW_DATABASE=0 compose up -d --no-build
fi

# ---------------------------------------------------------------------------
info "Publication"
# ---------------------------------------------------------------------------
if [[ -n "$TRAEFIK_CONFIG_DIR" ]]; then
  # Traefik recharge son dossier /config à chaud : déposer le routeur suffit.
  # On ne remplace jamais un fichier existant — il peut avoir été ajusté à la
  # main, et c'est lui qui fait foi.
  ROUTER="${TRAEFIK_CONFIG_DIR}/${CONTAINER}.yml"
  if [[ -f "$ROUTER" ]]; then
    echo "  ${ROUTER} existe déjà : conservé tel quel."
  else
    router_file > "$ROUTER"
    echo "  Routeur déposé : ${ROUTER}"
  fi
  info "Vérification"
  sleep 5
  if curl -fsS "https://${DOMAIN}/api/health" >/dev/null 2>&1; then
    echo "  https://${DOMAIN} répond."
  else
    warn "https://${DOMAIN} ne répond pas encore — le certificat peut prendre"
    warn "quelques secondes. Réessayez : curl https://${DOMAIN}/api/health"
  fi
  info "Terminé"
  echo "  https://${DOMAIN}"
  echo "  Journal : docker compose ${COMPOSE_FILES[*]} logs -f"
  echo "  Mise à jour : git pull && ${INSTANCE:+INSTANCE=$INSTANCE }bash deploy/install.sh"
  show_password
  exit 0
fi

if ! command -v nginx >/dev/null 2>&1 || ! systemctl is-active --quiet nginx 2>/dev/null; then
  warn "Ni Traefik ni nginx actif. Le service tourne sur http://127.0.0.1:${PORT}."
  warn "Branchez-le à votre proxy et arrêtez-vous là."
  show_password
  exit 0
fi

SITE="/etc/nginx/sites-available/${DOMAIN}"
if [[ -e "$SITE" ]]; then
  warn "${SITE} existe déjà : on n'y touche pas."
else
  cat > "$SITE" <<EOF
# ZapZap — ajouté par deploy/install.sh, ne modifie aucun autre site.
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location / {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_http_version 1.1;

        # Le jeu vit sur des WebSockets : sans ces deux en-têtes, la connexion
        # retombe en polling et chaque coup prend une seconde.
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;

        # Une partie asynchrone peut rester ouverte des heures sans trafic.
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
EOF
  ln -sfn "$SITE" "/etc/nginx/sites-enabled/${DOMAIN}"
  echo "  Site ajouté : ${SITE}"
fi

# `nginx -t` valide TOUTE la configuration : si elle échoue, c'est notre ajout
# qui est en cause, et on le retire plutôt que de laisser le serveur en panne —
# ce qui emporterait les autres sites de la machine.
if ! nginx -t 2>/dev/null; then
  rm -f "/etc/nginx/sites-enabled/${DOMAIN}"
  nginx -t || die "La configuration nginx était déjà invalide avant notre passage."
  die "Notre bloc nginx est invalide, il a été retiré."
fi
systemctl reload nginx
echo "  nginx rechargé."

# ---------------------------------------------------------------------------
info "Certificat TLS"
# ---------------------------------------------------------------------------
if [[ -d "/etc/letsencrypt/live/${DOMAIN}" ]]; then
  echo "  Certificat déjà en place."
elif command -v certbot >/dev/null 2>&1; then
  certbot --nginx -d "${DOMAIN}" --non-interactive --agree-tos -m "${EMAIL}" --redirect \
    || warn "certbot a échoué. Le site reste accessible en HTTP."
else
  warn "certbot absent. Installez-le puis : certbot --nginx -d ${DOMAIN}"
fi

info "Terminé"
echo "  https://${DOMAIN}"
echo "  Journal  : docker compose -f ${COMPOSE_FILE_APP} logs -f"
echo "  Mise à jour : git pull && ${INSTANCE:+INSTANCE=$INSTANCE }bash deploy/install.sh"
show_password
