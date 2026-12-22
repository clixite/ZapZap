#!/bin/sh
#
# Démarre le serveur, éventuellement sans les droits de root.
#
# Éteint par défaut (ZAPZAP_NON_ROOT=1 pour l'activer). Le volume de production
# appartient à root : un simple `USER node` dans l'image rendrait la base
# illisible au premier démarrage. On transmet donc d'abord la propriété des
# données, on vérifie que l'écriture passe, et seulement alors on abandonne les
# droits. Si l'un des deux échoue, on reste root et on le dit : un serveur trop
# privilégié vaut mieux qu'un serveur qui ne sauvegarde plus rien.

set -eu

if [ "${ZAPZAP_NON_ROOT:-0}" != 1 ] || [ "$(id -u)" != 0 ]; then
  exec "$@"
fi

database="${DB_PATH:-/data/zapzap.db}"
data="$(dirname "$database")"

as_node() { setpriv --reuid=node --regid=node --init-groups --no-new-privs "$@"; }

if chown -R node:node "$data" \
  && as_node sh -c 'touch "$1/.ecriture" && rm "$1/.ecriture" && { [ ! -e "$2" ] || [ -w "$2" ]; }' _ "$data" "$database"; then
  exec setpriv --reuid=node --regid=node --init-groups --no-new-privs "$@"
fi

echo '{"level":"error","event":"privileges.kept","hint":"le volume n’est pas inscriptible par l’utilisateur node : le serveur reste root"}' >&2
exec "$@"
