#!/usr/bin/env bash
# Prints the latest server errors of a site (Error Log), for reporting a bug. Read only.
#   last_error.sh [site] [count]      e.g. last_error.sh nasaq.localhost 1
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
SITE="${1:-nasaq.localhost}"; N="${2:-1}"
docker exec -w /workspace/development/frappe-bench "$FRAPPE_CONTAINER" bash -lc \
  "bench --site $SITE mariadb -e \"select creation, method, right(error, 2500) as error from \\\`tabError Log\\\` order by creation desc limit $N\\G\""
