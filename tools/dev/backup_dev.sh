#!/usr/bin/env bash
# One backup set of nasaq.localhost (database, files, private files, config) into ../Nasaq-Backups,
# next to the repository and never inside it. Computers prepared by bootstrap_nasaq.sh.
# The last line printed is the set's folder name. Nothing is ever deleted from Nasaq-Backups.
set -eu
. "$(dirname "$(readlink -f "$0")")/lib.sh"
(cd "$FRAPPE_DOCKER_DIR" && compose up -d --no-recreate) >&2
bench_dir=/workspace/development/frappe-bench
root="$(dirname "$NASAQ_APP_DIR")/Nasaq-Backups"
tmp="/tmp/nasaq-backup-$$"
docker exec "$FRAPPE_CONTAINER" mkdir -m 700 "$tmp"
trap 'docker exec "$FRAPPE_CONTAINER" rm -rf "$tmp" >/dev/null 2>&1 || true' EXIT
docker exec -w "$bench_dir" "$FRAPPE_CONTAINER" bash -lc "bench --site nasaq.localhost backup --with-files --backup-path $tmp" >&2
db=$(docker exec "$FRAPPE_CONTAINER" sh -c "ls $tmp" | grep -- '-database.sql.gz$')
set_name="${db%-database.sql.gz}"
mkdir -p "$root/$set_name"
docker cp "$FRAPPE_CONTAINER:$tmp/." "$root/$set_name/" >&2
gzip -t "$root/$set_name/$db"
for part in files private-files; do tar tf "$root/$set_name/$set_name-$part.tar" >/dev/null; done
[ -s "$root/$set_name/$set_name-site_config_backup.json" ]
touch "$root/$set_name/ready"
echo "$set_name"
