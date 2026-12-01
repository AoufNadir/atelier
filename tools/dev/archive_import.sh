#!/usr/bin/env bash
# Batch import of an archive of finished works into «المشاريع» (atelier.archive_import), from WSL.
#
#   archive_import.sh <site> <dry-run|pilot|full|inventory> <package dir> <images dir> [decisions.json]
#
# <package dir> holds projects.json (and decisions.json if you pass its name). Windows paths (C:\...) are accepted.
# The package and the images are copied into the container once (/tmp/nasaq-import), the import runs there,
# and the JSON report comes back into <package dir> as report-<site>-<mode>.json.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"

SITE="${1:?site, e.g. test-tour.localhost}"
MODE="${2:?dry-run | pilot | full | inventory}"
PKG="${3:?package folder (projects.json)}"
IMG="${4:-}"
DEC="${5:-}"

winpath() { case "$1" in [A-Za-z]:\\*|[A-Za-z]:/*) wslpath -u "$1" ;; *) printf '%s' "$1" ;; esac; }
PKG="$(winpath "$PKG")"
[ -f "$PKG/projects.json" ] || { echo "projects.json غير موجود في $PKG" >&2; exit 2; }
IN=/tmp/nasaq-import
REPORT="report-${SITE}-${MODE}.json"

compose exec -T frappe bash -lc "mkdir -p $IN/pkg $IN/images"
compose cp "$PKG/projects.json" "frappe:$IN/pkg/projects.json" >/dev/null
DEC_ARG=None
if [ -n "$DEC" ]; then
  compose cp "$PKG/$DEC" "frappe:$IN/pkg/decisions.json" >/dev/null
  DEC_ARG="'$IN/pkg/decisions.json'"
fi

if [ "$MODE" = "inventory" ]; then
  compose exec -T frappe bash -lc "cd /workspace/development/frappe-bench && bench --site '$SITE' execute atelier.archive_import.inventory --kwargs \"{'report': '$IN/pkg/inventory.json'}\""
  compose cp "frappe:$IN/pkg/inventory.json" "$PKG/inventory-${SITE}.json" >/dev/null
  echo "inventory-${SITE}.json → $PKG"
  exit 0
fi

IMG="$(winpath "${IMG:?images folder}")"
[ -d "$IMG" ] || { echo "مجلد الصور غير موجود: $IMG" >&2; exit 2; }
# each images folder is copied once, into its own place (a second package never mixes with the first);
# delete that folder in the container to copy it again
IMGIN="$IN/images-$(printf %s "$IMG" | md5sum | cut -c1-10)"
if [ -z "$(compose exec -T frappe bash -lc "ls -A '$IMGIN' 2>/dev/null | head -1")" ]; then
  echo "نسخ الصور إلى الحاوية (مرة واحدة)…"
  compose exec -T frappe bash -lc "mkdir -p '$IMGIN'"
  compose cp "$IMG/." "frappe:$IMGIN/" >/dev/null
fi

compose exec -T frappe bash -lc "cd /workspace/development/frappe-bench && bench --site '$SITE' execute atelier.archive_import.run --kwargs \"{'manifest': '$IN/pkg/projects.json', 'images_root': '$IMGIN', 'decisions': $DEC_ARG, 'mode': '$MODE', 'report': '$IN/pkg/$REPORT'}\""
compose cp "frappe:$IN/pkg/$REPORT" "$PKG/$REPORT" >/dev/null
echo "$REPORT → $PKG"
