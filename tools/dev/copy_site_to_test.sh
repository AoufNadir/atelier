#!/usr/bin/env bash
# Replace a TEST site with a copy of the real site's data, to try imports on real customers and cards.
#
#   copy_site_to_test.sh <test site> [source site]      e.g. copy_site_to_test.sh test-tour.localhost
#
# The source (default nasaq.localhost) is only read: a fresh `bench backup --with-files` is taken from it.
# Everything in the test site is replaced. The test site keeps its own encryption_key, so passwords saved
# inside the copy (mail accounts, API keys) cannot be decrypted there; logins work with the source's passwords.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
TARGET="${1:?test site, e.g. test-tour.localhost}"
SRC="${2:-nasaq.localhost}"
[ "$TARGET" != "$SRC" ] || { echo "الموقع الهدف هو نفسه المصدر" >&2; exit 2; }
[ "$TARGET" != "nasaq.localhost" ] || { echo "لا يُستبدل nasaq.localhost بهذه الأداة" >&2; exit 2; }
BENCH=/workspace/development/frappe-bench
run() { docker exec -w "$BENCH" "$FRAPPE_CONTAINER" bash -lc "$1"; }
run "test -f sites/$TARGET/site_config.json" || { echo "الموقع $TARGET غير موجود" >&2; exit 2; }

echo "1/3 نسخة احتياطية من $SRC (قراءة فقط)…"
run "bench --site $SRC backup --with-files" >/dev/null
DIR="sites/$SRC/private/backups"
STAMP=$(run "ls -1t $DIR | grep -- '-database.sql.gz\$' | head -1 | sed 's/-database.sql.gz\$//'")
[ -n "$STAMP" ] || { echo "لم تُنتج نسخة احتياطية" >&2; exit 1; }
B="$BENCH/$DIR/$STAMP"

echo "2/3 استبدال بيانات $TARGET بنسخة $STAMP…"
PW=$(docker exec "$MARIADB_CONTAINER" sh -c 'printf %s "${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}"')
docker exec -e RP="$PW" -w "$BENCH" "$FRAPPE_CONTAINER" bash -lc \
  "bench --site $TARGET restore '$B-database.sql.gz' --with-public-files '$B-files.tar' --with-private-files '$B-private-files.tar' --db-root-password \"\$RP\" --force" >/dev/null

echo "3/3 migrate لـ $TARGET…"
run "bench --site $TARGET migrate" >/dev/null
N=$(run "bench --site $TARGET execute frappe.db.count --args \"['Customer']\"" | tail -1)
echo "تم: $TARGET صار نسخة من $SRC ($STAMP). عدد العملاء فيه: $N"
