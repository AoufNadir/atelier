"""Runs inside the bench container. Replaces one site with a backup set; reads the request from stdin."""
import json
import os
import sys
from pathlib import Path

import frappe
from frappe.commands.site import _restore

SUFFIXES = {"db": "-database.sql.gz", "public": "-files.tar", "private": "-private-files.tar", "config": "-site_config_backup.json"}


def backup_set(folder):
    """The four files of one backup. `-files.tar` also ends the private name, so match it apart."""
    found = {}
    for key, suffix in SUFFIXES.items():
        names = [p for p in Path(folder).iterdir() if p.name.endswith(suffix) and (key != "public" or not p.name.endswith(SUFFIXES["private"]))]
        if len(names) != 1:
            raise SystemExit(f"Expected exactly one *{suffix} in {folder}, found {len(names)}.")
        found[key] = str(names[0].resolve())
    return found


def main():
    request = json.load(sys.stdin)
    site = request["site"]
    files = backup_set(request["folder"])
    source = json.loads(Path(files["config"]).read_text())
    bench = Path(request["bench"])
    os.chdir(bench / "sites")
    config_path = bench / "sites" / site / "site_config.json"
    if not config_path.exists():
        raise SystemExit(f"Site {site} does not exist. Run bootstrap_nasaq.sh first.")
    frappe.init(site, sites_path=".")
    _restore(site=site, sql_file_path=files["db"], db_root_username="root", db_root_password=request["root"],
             with_public_files=files["public"], with_private_files=files["private"], force=True, non_interactive=True)
    frappe.destroy()
    # Without the source key the saved passwords cannot be decrypted.
    if source.get("encryption_key"):
        config = json.loads(config_path.read_text())
        config["encryption_key"] = source["encryption_key"]
        config_path.write_text(json.dumps(config, indent=1))
    print("RESTORE_DONE")


if __name__ == "__main__":
    main()
