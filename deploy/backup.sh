#!/usr/bin/env bash
#
# Copie la base de ZapZap hors du conteneur, sans l'arrêter.
#
# Ce script ne nomme jamais le volume : il passe par le conteneur en service, et
# lit donc forcément la base que les joueurs utilisent. Nommer un volume qui
# n'existe pas en crée un vide, et l'ancienne commande archivait ce vide-là en
# annonçant un succès.
#
# Il fonctionne aussi sur une version de ZapZap antérieure à lui : il n'a besoin
# que de Node et de better-sqlite3, présents dans toutes les images.
#
# Usage, en root sur le VPS :
#   bash deploy/backup.sh                 écrit dans /var/backups/zapzap
#   BACKUP_DIR=/ailleurs bash deploy/backup.sh
#   INSTANCE=preprod bash deploy/backup.sh  la préproduction, dans un sous-dossier
#
# Le chemin du fichier produit est la seule chose écrite sur la sortie standard.

set -euo pipefail

# shellcheck source=deploy/instance.sh
source "$(dirname "${BASH_SOURCE[0]}")/instance.sh"
KEEP="${KEEP:-14}"

info() { printf '  %s\n' "$1" >&2; }
die() { printf '\033[1;31m  ✗ %s\033[0m\n' "$1" >&2; exit 1; }

docker container inspect "$CONTAINER" >/dev/null 2>&1 || die "Pas de conteneur « ${CONTAINER} » sur cette machine."

# Une sauvegarde de la préproduction rangée avec les vraies finirait par les chasser.
owner="$(docker container inspect "$CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^INSTANCE=//p')"
[[ "$owner" == "$INSTANCE" ]] || die "« ${CONTAINER} » est à l'instance « ${owner:-production} ». Relancez avec INSTANCE=${owner}."

# L'emplacement exact de la base, tel que le conteneur le connaît.
DB_PATH="$(docker container inspect "$CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^DB_PATH=//p')"
[[ -n "$DB_PATH" ]] || die "Le conteneur ne déclare pas DB_PATH."
info "Volume : $(docker container inspect "$CONTAINER" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{or .Name .Source}}{{end}}{{end}}')"

umask 077
mkdir -p "$BACKUP_DIR"
file="${BACKUP_DIR}/zapzap-$(date -u +%Y-%m-%dT%H%M%SZ).db"
draft="${file}.en-cours"
report="$(mktemp)"
trap 'rm -f "$draft" "$report"' EXIT

# `VACUUM INTO` prend une photographie cohérente pendant que le jeu écrit. Une
# archive des fichiers, elle, peut tomber au milieu d'une écriture : en mode WAL,
# les derniers coups vivent dans un second fichier.
read -r -d '' EXPORT <<'JS' || true
const fs = require('node:fs');
const Database = require('better-sqlite3');
const to = `/tmp/zapzap-export-${process.pid}.db`;
const source = new Database(process.env.DB_PATH, { readonly: true, fileMustExist: true });
try {
  source.prepare('VACUUM INTO ?').run(to);
  const copy = new Database(to, { readonly: true });
  const verdict = copy.pragma('integrity_check', { simple: true });
  if (verdict !== 'ok') throw new Error(`copie corrompue : ${verdict}`);
  const count = (table) => copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const [users, rooms] = [count('users'), count('live_rooms')];
  copy.close();
  // Par morceaux : ce processus partage la mémoire allouée au serveur en service.
  const hash = require('node:crypto').createHash('sha256');
  const chunk = Buffer.alloc(1 << 20);
  const fd = fs.openSync(to, 'r');
  for (let size; (size = fs.readSync(fd, chunk)) > 0; ) {
    hash.update(chunk.subarray(0, size));
    for (let at = 0; at < size; ) at += fs.writeSync(1, chunk, at, size - at);
  }
  fs.closeSync(fd);
  fs.writeSync(2, `REPORT ${hash.digest('hex')} ${users} ${rooms}\n`);
} finally {
  fs.rmSync(to, { force: true });
}
JS

# « running », et non « restarting » : un serveur qui redémarre en boucle est
# justement celui dont on veut sauver les données, et on ne peut pas y entrer.
if [[ "$(docker container inspect "$CONTAINER" --format '{{.State.Status}}')" == running ]]; then
  run=(docker exec "$CONTAINER" node)
else
  info "Le conteneur ne tourne pas : lecture directe de ses données."
  run=(docker run --rm --volumes-from "$CONTAINER" -e DB_PATH="$DB_PATH" --entrypoint node
    "$(docker container inspect "$CONTAINER" --format '{{.Image}}')")
fi
"${run[@]}" -e "$EXPORT" >"$draft" 2>"$report" || { cat "$report" >&2; die "La copie a échoué."; }

read -r _ sha users rooms < <(grep '^REPORT ' "$report") || die "La copie n'a pas rendu son bilan."
[[ -s "$draft" ]] || die "La sauvegarde est vide."
[[ "$(sha256sum "$draft" | cut -d' ' -f1)" == "$sha" ]] || die "Le fichier reçu n'est pas celui qui a été vérifié."
[[ "$users" -gt 0 || "${ALLOW_EMPTY:-0}" == 1 ]] \
  || die "La base sauvegardée ne contient aucun compte. Installation toute neuve : ALLOW_EMPTY=1."

mv "$draft" "$file"
info "Comptes : ${users}, tables en cours : ${rooms}, $(du -h "$file" | cut -f1), intégrité vérifiée."
info "Le JWT_SECRET du .env n'est PAS dans ce fichier. Sans lui, une base restaurée"
info "ne reconnaît plus aucun joueur : gardez-le ailleurs, séparément."

# On ne fait le ménage qu'une fois la nouvelle copie en place. Sans `find
# -printf`, que l'Alpine du déployeur ne connaît pas.
ls -1 "$BACKUP_DIR" | grep '^zapzap-.*\.db$' | sort -r | tail -n "+$((KEEP + 1))" \
  | while read -r old; do rm -f "${BACKUP_DIR}/${old}"; done

echo "$file"
