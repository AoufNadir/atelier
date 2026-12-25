"""Batch import of an archive of finished design works into «المشاريع» (Past Work, no money).

Run from the bench, never from the browser:

    bench --site SITE execute atelier.archive_import.run --kwargs "{
        'manifest': '/path/projects.json', 'images_root': '/path/images', 'decisions': '/path/decisions.json',
        'mode': 'dry-run' | 'pilot' | 'full', 'report': '/path/report.json'}"

* One Past Work per manifest project, keyed by ``external_id`` (unique): running again never creates a second card.
* Images become File records attached to that card; inside a card the SHA-256 of each image is kept in
  ``archive_files``, so a second run skips what is there and a stopped run completes what is missing.
* No order, invoice, delivery, payment or journal entry is created, and no balance moves: the report compares
  those counts before and after the run.
* A project needs a confirmed customer (``decisions.json`` or one exact name match on the site) and, when the
  manifest flags ``existing_project_review``, an explicit decision; otherwise it is reported and left out.
"""

import hashlib
import json
import os
import unicodedata
from pathlib import Path, PurePosixPath, PureWindowsPath

import frappe
from frappe.utils import getdate

SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".svg"}
COUNTED = ("Sales Order", "Sales Invoice", "Delivery Note", "Payment Entry", "Journal Entry", "GL Entry")


# ---------------------------------------------------------------- helpers


def _norm(name):
	text = unicodedata.normalize("NFKD", (name or "").casefold())
	return " ".join("".join(c if c.isalnum() else " " for c in text if not unicodedata.combining(c)).split())


def _read(path):
	with open(path, encoding="utf-8") as fh:
		return json.load(fh)


def _image_path(root, value):
	"""A manifest path, resolved under the image root and never outside it."""
	if not value or "\\" in value or PureWindowsPath(value).anchor or PurePosixPath(value).is_absolute() or \
			any(p in (".", "..", "") for p in value.split("/")):
		raise ValueError(f"مسار غير صالح: {value}")
	if PurePosixPath(value).suffix.lower() not in SUFFIXES:
		raise ValueError(f"امتداد غير مقبول: {value}")
	full = Path(root).joinpath(*PurePosixPath(value).parts).resolve()
	if not full.is_relative_to(Path(root).resolve()) or not full.is_file():
		raise ValueError(f"الصورة غير موجودة: {value}")
	return full


def _sha(data):
	return hashlib.sha256(data).hexdigest()


def _counts():
	"""What must not move: documents that touch money or deliveries, and every customer balance."""
	out = {dt: frappe.db.count(dt) for dt in COUNTED}
	out["customer_balance"] = {r[0]: round(float(r[1] or 0), 2) for r in frappe.db.sql(
		"""select party, sum(debit - credit) from `tabGL Entry` where party_type='Customer' and is_cancelled=0 group by party""")}
	return out


def _customers():
	return frappe.get_all("Customer", fields=["name", "customer_name"], limit=0)


def _match_customer(project, customers, decision):
	"""The confirmed customer: the decision file wins; else one exact (normalised) name match; else nothing."""
	cid = (decision or {}).get("customer_id") or project.get("customer_id")
	if cid:
		return (cid, "decision") if frappe.db.exists("Customer", cid) else (None, f"العميل {cid} غير موجود")
	wanted = {_norm(n) for n in project.get("customer_candidates") or []}
	hits = sorted({c.name for c in customers if _norm(c.customer_name) in wanted or _norm(c.name) in wanted})
	if len(hits) == 1:
		return hits[0], "exact_name"
	return None, ("عدة عملاء بنفس الاسم: " + "، ".join(hits)) if hits else "لا عميل مطابق"


def _suggest(project, customers):
	"""Customers whose name shares a word with a candidate, for the person who writes decisions.json."""
	words = {w for n in project.get("customer_candidates") or [] for w in _norm(n).split() if len(w) > 2}
	return [{"id": c.name, "name": c.customer_name} for c in customers
		if words & set(_norm(c.customer_name).split())][:8]


def _similar_records(customer, project):
	"""Existing cards of this customer around the archive dates, to help the decision on flagged projects."""
	if not customer:
		return []
	start, end = getdate(project["archive_date"]), getdate(project["last_archive_date"])
	orders = frappe.get_all("Sales Order", filters={"customer": customer, "docstatus": ["<", 2],
		"transaction_date": ["between", [frappe.utils.add_days(start, -7), frappe.utils.add_days(end, 7)]]},
		fields=["name", "atelier_subject", "transaction_date"], limit=20)
	past = frappe.get_all("Past Work", filters={"customer": customer, "external_id": ["is", "not set"]},
		fields=["name", "title", "work_date"], limit=20)
	return [{"doctype": "Sales Order", "name": o.name, "title": o.atelier_subject, "date": str(o.transaction_date)} for o in orders] + \
		[{"doctype": "Past Work", "name": p.name, "title": p.title, "date": str(p.work_date or "")} for p in past]


# ---------------------------------------------------------------- the import


def _card(project, customer, write):
	"""The archive card for this project: found by external_id, or created (empty of money)."""
	name = frappe.db.get_value("Past Work", {"external_id": project["external_id"]})
	if name or not write:
		return name, False
	pw = frappe.get_doc({"doctype": "Past Work", "customer": customer, "title": project["title"][:140],
		"description": project.get("description") or None, "work_date": project["archive_date"],
		"last_work_date": project.get("last_archive_date") or project["archive_date"], "amount": 0, "paid": 0,
		"is_archive": 1, "external_id": project["external_id"], "source_group": project.get("source_group"),
		"archive_files": "{}"})
	pw.flags.ignore_permissions = True
	pw.insert()
	frappe.db.commit()
	return pw.name, True


def _attach(target_dt, target, image, root, write, max_bytes, done):
	"""One image: verified against the manifest, skipped when its SHA-256 is already on the card."""
	if image["sha256"] in done:
		return "skipped", done[image["sha256"]]
	full = _image_path(root, image["path"])
	data = full.read_bytes()
	if len(data) != image["bytes"] or _sha(data) != image["sha256"]:
		raise ValueError("الحجم أو البصمة يختلفان عن الملف المرجعي")
	if max_bytes and len(data) > max_bytes:
		raise ValueError(f"أكبر من حد الرفع ({len(data) // 1024} KB)")
	if not write:
		return "planned", None
	upload = image.get("upload_name") or full.name
	if upload != os.path.basename(upload):
		raise ValueError("اسم رفع غير صالح")
	f = frappe.get_doc({"doctype": "File", "file_name": upload, "attached_to_doctype": target_dt, "attached_to_name": target,
		"is_private": 1, "content": data})
	f.flags.ignore_permissions = True
	f.insert()
	return "added", f.file_url


def _one(project, ctx, decision):
	key = project["external_id"]
	row = {"external_id": key, "title": project["title"], "images": len(project["images"]), "archive_date": project["archive_date"],
		"customer_candidates": project.get("customer_candidates") or [], "added": 0, "skipped": 0, "failed": [], "needs": []}
	# an archive card the shop moved to the board (in progress / waiting): its images went with the order
	moved = frappe.db.get_value("Past Work", {"external_id": key}, "moved_to")
	if moved:
		row.update(status="moved_to_order", target=moved, skipped=len(project["images"]))
		return row
	customer, how = _match_customer(project, ctx["customers"], decision)
	row["customer"], row["customer_match"] = customer, how
	if not customer:
		row["needs"].append("اختيار العميل: " + how)
		row["customer_suggestions"] = _suggest(project, ctx["customers"])
	review = project.get("existing_project_review")
	action = (decision or {}).get("action")
	if review:
		row["existing_project_review"] = review
		row["similar_records"] = _similar_records(customer, project)
		if action not in ("new", "attach"):
			row["needs"].append("قرار: بطاقة جديدة أم إلحاق الصور ببطاقة موجودة")
	write = ctx["write"]
	if row["needs"]:
		row["status"] = "needs_decision"
		if write:
			return row
		for image in project["images"]:  # a dry run still checks every file, so one pass shows every problem
			try:
				_attach(None, None, image, ctx["root"], False, ctx["max_bytes"], {})
				row["planned"] = row.get("planned", 0) + 1
			except Exception as e:
				row["failed"].append({"path": image["path"], "error": str(e)[:200]})
		return row
	if action == "attach":
		target_dt, target = decision.get("target_doctype") or "Sales Order", decision.get("target")
		if not target or not frappe.db.exists(target_dt, target):
			row.update(status="needs_decision", needs=[f"البطاقة الهدف غير موجودة: {target}"])
			return row
		have = {}
		for f in frappe.get_all("File", filters={"attached_to_doctype": target_dt, "attached_to_name": target}, fields=["name", "file_url"]):
			try:
				have[_sha(frappe.get_doc("File", f.name).get_content())] = f.file_url
			except Exception:
				pass
		row.update(target=f"{target_dt} {target}", created=False)
	else:
		target_dt = "Past Work"
		target, created = _card(project, customer, write)
		row.update(target=target, created=created)
		have = json.loads(frappe.db.get_value("Past Work", target, "archive_files") or "{}") if target else {}
	# the cover first, then the rest in the manifest order
	images = sorted(project["images"], key=lambda i: i["role"] != "cover")
	for image in images:
		try:
			state, url = _attach(target_dt, target, image, ctx["root"], write, ctx["max_bytes"], have)
		except Exception as e:
			frappe.db.rollback()
			row["failed"].append({"path": image["path"], "error": str(e)[:200]})
			continue
		if state == "skipped":
			row["skipped"] += 1
		elif state == "added":
			row["added"] += 1
			have[image["sha256"]] = url
			if target_dt == "Past Work":
				vals = {"archive_files": json.dumps(have)}
				if image["role"] == "cover":
					vals["image"] = url
				frappe.db.set_value("Past Work", target, vals, update_modified=False)
			frappe.db.commit()  # each image is kept: a stopped run resumes from here
		else:
			row["planned"] = row.get("planned", 0) + 1
	row["status"] = "failed_partly" if row["failed"] else ("planned" if not write else "done")
	return row


@frappe.whitelist()
def run(manifest, images_root, decisions=None, mode="dry-run", report=None, max_file_mib=0):
	"""Entry point (bench execute). ``mode``: dry-run (reads and checks only), pilot (the three pilot projects), full."""
	if frappe.session.user != "Administrator" and "System Manager" not in frappe.get_roles():
		frappe.throw("للمدير فقط", frappe.PermissionError)
	if mode not in ("dry-run", "pilot", "full"):
		frappe.throw("mode: dry-run أو pilot أو full")
	data = _read(manifest)
	if data.get("schema_version") != 1:
		frappe.throw("نسخة ملف غير معروفة")
	root = Path(images_root).resolve()
	if not root.is_dir():
		frappe.throw(f"مجلد الصور غير موجود: {root}")
	dec = _read(decisions) if decisions else {}
	projects = data["projects"]
	if mode == "pilot":
		projects = [p for p in projects if p["external_id"] in set(data["pilot_external_ids"])]
	ctx = {"root": root, "write": mode != "dry-run", "customers": _customers(),
		"max_bytes": int(float(max_file_mib or 0) * 2**20) or None}
	before = _counts()
	rows = [_one(p, ctx, dec.get(p["external_id"])) for p in projects]
	after = _counts()
	moved = {k: (before[k], after[k]) for k in COUNTED if before[k] != after[k]}
	if before["customer_balance"] != after["customer_balance"]:
		moved["customer_balance"] = "تغيّر"
	out = {"mode": mode, "site": frappe.local.site, "projects": len(rows),
		"cards_created": sum(1 for r in rows if r.get("created")),
		"images_added": sum(r["added"] for r in rows), "images_skipped_existing": sum(r["skipped"] for r in rows),
		"images_planned": sum(r.get("planned", 0) for r in rows),
		"images_failed": sum(len(r["failed"]) for r in rows),
		"needs_decision": [r["external_id"] for r in rows if r["status"] == "needs_decision"],
		"money_and_deliveries_unchanged": not moved, "changed": moved, "rows": rows}
	if report:
		with open(report, "w", encoding="utf-8") as fh:
			json.dump(out, fh, ensure_ascii=False, indent=1)
	print(f"{mode}: {out['projects']} أعمال · بطاقات جديدة {out['cards_created']} · صور مضافة {out['images_added']} · "
		f"موجودة مسبقًا {out['images_skipped_existing']} · مخطط لها {out['images_planned']} · فاشلة {out['images_failed']} · "
		f"تحتاج قرارًا {len(out['needs_decision'])} · المال والتسليم دون تغيير: {'نعم' if not moved else 'لا'}")
	return {k: v for k, v in out.items() if k != "rows"}


def inventory(report=None):
	"""For bench execute only, never over the web: it writes its report to a path. Read only: the site's customers and the archive cards already imported (the validator's --site-inventory)."""
	out = {"customers": [{"id": c.name, "name": c.customer_name} for c in _customers()],
		"projects": [{"external_id": p.external_id, "record_id": p.name} for p in frappe.get_all(
			"Past Work", filters={"external_id": ["is", "set"]}, fields=["name", "external_id"], limit=0)]}
	if report:
		with open(report, "w", encoding="utf-8") as fh:
			json.dump(out, fh, ensure_ascii=False, indent=1)
	return {"customers": len(out["customers"]), "projects": len(out["projects"])}
