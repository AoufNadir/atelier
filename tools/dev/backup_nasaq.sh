#!/usr/bin/env bash
set -eu
. "$(dirname "$(readlink -f "$0")")/lib.sh"
stamp=$(bash /mnt/d/Nasaq-Ops/daily.sh "$FRAPPE_CONTAINER" | tail -1)
test -n "$stamp" && test -f "/mnt/d/Nasaq-Ops/daily/$stamp/ready"
echo "/mnt/d/Nasaq-Ops/daily/$stamp"
