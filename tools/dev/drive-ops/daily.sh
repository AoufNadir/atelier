set -euo pipefail
container=nsdaily-backup-1
. /mnt/d/Projects/atelier/tools/dev/lib.sh
exec 2>>/mnt/d/Nasaq-Ops/backup-errors.log
docker compose -p nsdaily -f /mnt/d/Projects/atelier/tools/dev/compose.backup.yml up -d --no-recreate

test "$(docker inspect "$container" --format '{{range .Mounts}}{{if eq .Destination "/daily"}}{{.Source}}{{end}}{{end}}')" = /mnt/d/Nasaq-Ops/daily
out="/daily"
stamp="$(date +%Y%m%d_%H%M%S)-nasaq_localhost"
docker exec -i -w /workspace/development/frappe-bench/sites "$container" /workspace/development/frappe-bench/env/bin/python - "$out/$stamp" "$stamp" <<'PY'
import sys,os,frappe
from frappe.utils.backups import BackupGenerator
folder,name=sys.argv[1:]
os.makedirs(folder,mode=0o700,exist_ok=False)
path=os.path.join(folder,name+'-')
frappe.init(site="nasaq.localhost",sites_path=".")
frappe.connect()
try:
 c=frappe.conf
 b=BackupGenerator(c.db_name,c.db_user,c.db_password,db_socket=c.db_socket,db_host=c.db_host,db_port=c.db_port,db_type=c.db_type,ignore_conf=True,backup_path_db=path+'database.sql.gz',backup_path_conf=path+'site_config_backup.json',backup_path_files=path+'files.tar',backup_path_private_files=path+'private-files.tar')
 b.get_backup(0,False,force=True)
finally:
 frappe.destroy()
PY
src="/mnt/d/Nasaq-Ops/daily/$stamp"
gzip -t "$src/$stamp-database.sql.gz"
for f in files private-files;do tar tf "$src/$stamp-$f.tar" >/dev/null;done
test -s "$src/$stamp-site_config_backup.json"
touch "$src/ready"
echo "$stamp"