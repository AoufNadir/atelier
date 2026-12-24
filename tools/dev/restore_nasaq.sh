#!/usr/bin/env bash
# Replace nasaq.localhost on THIS computer with a backup folder (the four files made by the daily backup).
# Usage: bash tools/dev/restore_nasaq.sh <folder>   (a Windows path such as C:\... also works)
set -eu
. "$(dirname "$(readlink -f "$0")")/lib.sh"
src="${1:?Give the backup folder}"
case "$src" in [A-Za-z]:*) src="$(wslpath -u "$src")";; esac
[ -d "$src" ] || { echo "Folder not found: $src"; exit 1; }
for suffix in database.sql.gz private-files.tar site_config_backup.json files.tar; do
  ls "$src"/*-"$suffix" >/dev/null 2>&1 || { echo "Missing *-$suffix in $src"; exit 1; }
done
echo "This REPLACES all data of nasaq.localhost on this computer with: $(basename "$src")"
read -r -p 'Type RESTORE to continue: ' answer
[ "$answer" = RESTORE ] || { echo 'Cancelled.'; exit 1; }
# The containers stop when WSL does; start them before touching the site.
(cd "$FRAPPE_DOCKER_DIR" && compose up -d --no-recreate)
bench_dir=/workspace/development/frappe-bench
# The current site is saved first, in the site's private/backups folder.
docker exec -w "$bench_dir" "$FRAPPE_CONTAINER" bash -lc 'bench --site nasaq.localhost backup --with-files'
docker exec "$FRAPPE_CONTAINER" mkdir -m 700 /tmp/nasaq-restore
trap 'docker exec -u 0 "$FRAPPE_CONTAINER" rm -rf /tmp/nasaq-restore' EXIT
docker cp "$src/." "$FRAPPE_CONTAINER:/tmp/nasaq-restore/"
docker cp "$NASAQ_TOOLS_DIR/restore_nasaq_site.py" "$FRAPPE_CONTAINER:/tmp/restore_nasaq_site.py"
docker exec -u 0 "$FRAPPE_CONTAINER" chown -R frappe /tmp/nasaq-restore
# The database password goes through a pipe: never shown, saved or put on a command line.
docker exec "$MARIADB_CONTAINER" sh -c 'printf %s "${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}"' |
  python3 -c 'import json,sys; print(json.dumps({"root": sys.stdin.read(), "site": "nasaq.localhost", "folder": "/tmp/nasaq-restore", "bench": sys.argv[1]}))' "$bench_dir" |
  docker exec -i -w "$bench_dir" "$FRAPPE_CONTAINER" env/bin/python /tmp/restore_nasaq_site.py
docker exec -w "$bench_dir" "$FRAPPE_CONTAINER" bash -lc 'bench --site nasaq.localhost migrate && bench --site nasaq.localhost set-config host_name http://nasaq.localhost:8001 && bench --site nasaq.localhost clear-cache'
echo 'RESTORED. Sign in with the passwords of the computer the backup came from.'
