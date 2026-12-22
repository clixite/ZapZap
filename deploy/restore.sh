#!/usr/bin/env bash
#
# Remet en service une sauvegarde de ZapZap.
#
# Le site est coupé pendant l'opération, quelques secondes. La base en place
# n'est jamais supprimée : elle est rangée à côté, et remise d'elle-même si le
# serveur ne repart pas avec la nouvelle.
#
# Usage, en root sur le VPS :
#   bash deploy/restore.sh                        liste les sauvegardes disponibles
#   bash deploy/restore.sh /var/backups/zapzap/zapzap-….db
#   bash deploy/restore.sh zapzap-2026-01-05.db   une sauvegarde faite par le serveur
#   YES=1 bash deploy/restore.sh …                sans demander confirmation
#   INSTANCE=preprod bash deploy/restore.sh …     sur la préproduction

set -euo pipefail

# shellcheck source=deploy/instance.sh
source "$(dirname "${BASH_SOURCE[0]}")/instance.sh"

info() { printf '  %s\n' "$1"; }
step() { printf '\n\033[1;36m▸ %s\033[0m\n' "$1"; }
die() { printf '\033[1;31m  ✗ %s\033[0m\n' "$1" >&2; exit 1; }

docker container inspect "$CONTAINER" >/dev/null 2>&1 \
  || die "Pas de conteneur « ${CONTAINER} ». Sur une machine neuve : bash deploy/install.sh d'abord."
IMAGE="$(docker container inspect "$CONTAINER" --format '{{.Image}}')"
DB_PATH="$(docker container inspect "$CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^DB_PATH=//p')"
[[ -n "$DB_PATH" ]] || die "Le conteneur ne déclare pas DB_PATH."
# À qui est ce conteneur, d'après lui-même : vide pour la production.
OWNER="$(docker container inspect "$CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^INSTANCE=//p')"
DATA="$(dirname "$DB_PATH")"

# Un conteneur jetable qui partage le volume du vrai, quel que soit son nom. Il
# ne lit le clavier que si on le lui demande : sinon il avalerait la réponse à la
# confirmation.
in_volume() { docker run --rm --volumes-from "$CONTAINER" -e DB_PATH="$DB_PATH" --entrypoint "$1" "$IMAGE" "${@:2}"; }

if [[ $# -eq 0 ]]; then
  step "Faites par le serveur (dans le volume)"
  in_volume sh -c "ls -lh '$DATA/sauvegardes' 2>/dev/null | tail -n +2 || true"
  step "Faites par deploy/backup.sh (${BACKUP_DIR})"
  ls -lh "$BACKUP_DIR" 2>/dev/null | tail -n +2 || true
  exit 0
fi

SOURCE="$1"
STAMP="$(date -u +%Y-%m-%dT%H%M%SZ)"
CANDIDATE="${DATA}/.restauration-${STAMP}.db"
ASIDE="${DATA}/avant-restauration-${STAMP}"
trap 'in_volume rm -f "$CANDIDATE" >/dev/null 2>&1 || true' EXIT

step "Contrôle de la sauvegarde"
if [[ -f "$SOURCE" ]]; then
  docker run --rm -i --volumes-from "$CONTAINER" --entrypoint sh "$IMAGE" -c "umask 077; cat > '$CANDIDATE'" <"$SOURCE"
elif [[ "$SOURCE" =~ ^(zapzap|avant-mise-a-jour)-[0-9TZ-]+\.db$ ]]; then
  in_volume cp "${DATA}/sauvegardes/${SOURCE}" "$CANDIDATE" || die "Sauvegarde introuvable : ${SOURCE}"
else
  die "Fichier introuvable : ${SOURCE}"
fi

read -r -d '' DESCRIBE <<'JS' || true
const Database = require('better-sqlite3');
const db = new Database(process.argv[1], { readonly: true, fileMustExist: true });
const verdict = db.pragma('integrity_check', { simple: true });
if (verdict !== 'ok') throw new Error(`base corrompue : ${verdict}`);
// La base des joueurs, remise sur la préproduction, leur enverrait de vraies
// notifications. Le serveur la refuserait ; mieux vaut ne pas l'arrêter pour rien.
let owner = '';
try {
  owner = db.prepare("SELECT value FROM settings WHERE key = 'instance'").pluck().get() ?? '';
} catch {} // Base antérieure à cette table : une base de joueurs.
if (owner !== (process.argv[2] ?? '')) throw new Error(`cette base est à une autre instance : ${owner || 'production'}`);
const one = (sql) => Object.values(db.prepare(sql).get())[0];
const last = one('SELECT MAX(seen_at) FROM users');
console.log(`comptes : ${one('SELECT COUNT(*) FROM users')}, tables en cours : ${one('SELECT COUNT(*) FROM live_rooms')}, `
  + `dernière visite : ${last ? new Date(last).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'aucune'}`);
JS
incoming="$(in_volume node -e "$DESCRIBE" "$CANDIDATE" "$OWNER")" || die "Cette sauvegarde n'est pas utilisable. Rien n'a été modifié."
info "À restaurer : ${incoming}"
info "En place    : $(in_volume node -e "$DESCRIBE" "$DB_PATH" "$OWNER" 2>/dev/null || echo 'illisible')"

if [[ "${YES:-0}" != 1 ]]; then
  printf '\n  Tout ce qui a été joué depuis cette sauvegarde sera perdu.\n  Tapez « restaurer » pour continuer : '
  read -r answer
  [[ "$answer" == restaurer ]] || die "Abandon. Rien n'a été modifié."
fi

healthy() {
  for _ in $(seq 1 30); do
    if docker exec "$CONTAINER" node -e "fetch('http://127.0.0.1:3000/api/health').then(async(r)=>{console.log(await r.text());process.exit(r.ok?0:1)},()=>process.exit(1))" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# Remet l'ancienne base. Rend faux s'il n'y a plus de base en place : le serveur
# ne doit alors surtout pas démarrer. Il en créerait une vide, et chaque téléphone
# qui s'y connecterait oublierait son compte. Arrêté, il ne fait oublier personne.
put_back() {
  in_volume sh -euc '
    [ ! -e "$2/$(basename "$1")" ] || rm -f "$1" "$1-wal" "$1-shm"
    for f in "$2"/*; do [ ! -e "$f" ] || mv "$f" "$(dirname "$1")/"; done
    rmdir "$2" 2>/dev/null || true
    [ -s "$1" ]
  ' _ "$DB_PATH" "$ASIDE" || die "L'ancienne base n'a pas pu être remise. LE SERVEUR RESTE ARRÊTÉ, ne le relancez pas sur un volume sans base : elle est dans ${ASIDE}, sauvegardes dans ${BACKUP_DIR}."
}

step "Bascule"
docker stop "$CONTAINER" >/dev/null
# Les fichiers -wal et -shm partent avec leur base : laissés en place, SQLite
# rejouerait le journal de l'ancienne sur la nouvelle et la corromprait. La base
# part en dernier : la trouver rangée prouve que le reste l'est aussi.
if ! in_volume sh -euc '
  mkdir -m 700 "$2"
  for suffix in -wal -shm ""; do [ ! -e "$1$suffix" ] || mv "$1$suffix" "$2/"; done
  mv "$3" "$1"
  [ ! -e "$2/$(basename "$1")" ] || chown --reference="$2/$(basename "$1")" "$1"
' _ "$DB_PATH" "$ASIDE" "$CANDIDATE"; then
  put_back
  docker start "$CONTAINER" >/dev/null
  die "La bascule a échoué, l'ancienne base est de nouveau en service."
fi
docker start "$CONTAINER" >/dev/null

if ! state="$(healthy)"; then
  step "Le serveur ne repart pas : retour à la base précédente"
  docker stop "$CONTAINER" >/dev/null || true
  put_back
  docker start "$CONTAINER" >/dev/null
  healthy >/dev/null || die "Le serveur ne repart pas non plus avec l'ancienne base. Voir deploy/INCIDENT.md."
  die "Restauration abandonnée, l'ancienne base est de nouveau en service."
fi

step "Terminé"
info "En service  : $(in_volume node -e "$DESCRIBE" "$DB_PATH" "$OWNER")"
info "L'ancienne base reste dans le volume : ${ASIDE}"
info "Une fois rassuré : docker exec ${CONTAINER} rm -r '${ASIDE}'"
if [[ "$state" == *secret-changed* ]]; then
  die "Le JWT_SECRET n'est pas celui de cette base : aucun joueur ne retrouvera son compte. Remettez l'ancien dans le .env, puis bash deploy/install.sh."
fi
