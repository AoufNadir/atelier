#!/usr/bin/env bash
# Install settlement link fields and reload Python for the site's --noreload web process.
set -eu
. "$(dirname "$(readlink -f "$0")")/lib.sh"
docker exec -w /workspace/development/frappe-bench "$FRAPPE_CONTAINER" bash -lc 'bench --site nasaq.localhost execute atelier.settlements.custom_fields && bench --site nasaq.localhost clear-cache'
docker exec "$FRAPPE_CONTAINER" pkill -f 'serve --port 8001' || true
sleep 2
bash "$NASAQ_TOOLS_DIR/start_nasaq_web.sh"
