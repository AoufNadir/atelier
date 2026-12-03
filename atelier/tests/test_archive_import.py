import hashlib
import io
import json
import os
import shutil
import tempfile

import frappe
import unittest

from atelier import archive_import


def _png(color):
	from PIL import Image

	buf = io.BytesIO()
	Image.new("RGB", (8, 8), color).save(buf, "PNG")
	return buf.getvalue()


def _webp():
	from PIL import Image

	buf = io.BytesIO()
	Image.new("RGB", (8, 8), "blue").save(buf, "WEBP")
	return buf.getvalue()


SVG = b'<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>'


class TestArchiveImport(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self.dir = tempfile.mkdtemp()
		self.root = os.path.join(self.dir, "images")
		from atelier import api

		self.cust = api.save_customer({"customer_name": "Archive Test Client ZZ", "mobile_no": "0555123456", "customer_type": "Company"})
		files = {"08-Aout/Salah Hamdi/Job A/cover.png": _png("red"), "08-Aout/Salah Hamdi/Job A/v1.png": _png("green"),
			"08-Aout/Salah Hamdi/Job A/old.png": _webp(), "08-Aout/Salah Hamdi/Job A/work.svg": SVG,
			"09-Sep/Salah Hamdi/Job B/cover.png": _png("black")}
		for rel, data in files.items():
			full = os.path.join(self.root, *rel.split("/"))
			os.makedirs(os.path.dirname(full), exist_ok=True)
			with open(full, "wb") as fh:
				fh.write(data)

		def img(rel, role, day, upload=None):
			data = files[rel]
			i = {"path": rel, "archive_date": day, "role": role, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
			if upload:
				i["upload_name"] = upload
			return i

		self.manifest = {"schema_version": 1, "pilot_external_ids": ["nasaq-archive-2026-test-a"], "projects": [
			{"external_id": "nasaq-archive-2026-test-a", "title": "Job A — test", "description": "وصف العمل",
				"source_group": "Salah Hamdi", "customer_id": None, "customer_candidates": ["Archive Test Client ZZ"],
				"archive_date": "2026-08-10", "last_archive_date": "2026-08-12", "existing_project_review": None,
				"cover_path": "08-Aout/Salah Hamdi/Job A/cover.png",
				"images": [img("08-Aout/Salah Hamdi/Job A/cover.png", "cover", "2026-08-10"),
					img("08-Aout/Salah Hamdi/Job A/v1.png", "variant", "2026-08-11"),
					img("08-Aout/Salah Hamdi/Job A/old.png", "variant", "2026-08-12", upload="old.webp"),
					img("08-Aout/Salah Hamdi/Job A/work.svg", "support", "2026-08-12")]},
			{"external_id": "nasaq-archive-2026-test-b", "title": "Job B — flagged", "description": "يحتاج قرارًا",
				"source_group": "Salah Hamdi", "customer_id": None, "customer_candidates": ["Nobody Known ZZ"],
				"archive_date": "2026-09-02", "last_archive_date": "2026-09-02", "existing_project_review": "Compare first",
				"cover_path": "09-Sep/Salah Hamdi/Job B/cover.png",
				"images": [img("09-Sep/Salah Hamdi/Job B/cover.png", "cover", "2026-09-02")]}]}
		self.mpath = os.path.join(self.dir, "projects.json")
		with open(self.mpath, "w", encoding="utf-8") as fh:
			json.dump(self.manifest, fh)

	def tearDown(self):
		for pw in frappe.get_all("Past Work", filters={"external_id": ["like", "nasaq-archive-2026-test-%"]}, pluck="name"):
			for f in frappe.get_all("File", filters={"attached_to_doctype": "Past Work", "attached_to_name": pw}, pluck="name"):
				frappe.delete_doc("File", f, force=1, ignore_permissions=True)
			frappe.delete_doc("Past Work", pw, force=1, ignore_permissions=True)
		frappe.delete_doc("Customer", self.cust, force=1, ignore_permissions=True)
		frappe.db.commit()
		shutil.rmtree(self.dir, ignore_errors=True)

	def go(self, mode, decisions=None):
		dpath = None
		if decisions:
			dpath = os.path.join(self.dir, "decisions.json")
			with open(dpath, "w", encoding="utf-8") as fh:
				json.dump(decisions, fh)
		return archive_import.run(self.mpath, self.root, decisions=dpath, mode=mode)

	def test_dry_run_writes_nothing(self):
		res = self.go("dry-run")
		self.assertEqual(res["cards_created"], 0)
		self.assertEqual(res["images_planned"], 5)
		self.assertEqual(res["needs_decision"], ["nasaq-archive-2026-test-b"])
		self.assertFalse(frappe.db.exists("Past Work", {"external_id": "nasaq-archive-2026-test-a"}))

	def test_import_rerun_resume_and_no_money(self):
		res = self.go("pilot")
		self.assertTrue(res["money_and_deliveries_unchanged"])
		self.assertEqual((res["cards_created"], res["images_added"]), (1, 4))
		pw = frappe.get_doc("Past Work", {"external_id": "nasaq-archive-2026-test-a"})
		self.assertEqual((pw.customer, str(pw.work_date), str(pw.last_work_date), pw.is_archive), (self.cust, "2026-08-10", "2026-08-12", 1))
		self.assertEqual((pw.amount, pw.paid, pw.opening_journal), (0, 0, None))
		files = frappe.get_all("File", filters={"attached_to_doctype": "Past Work", "attached_to_name": pw.name}, fields=["file_name", "file_url"])
		self.assertEqual(len(files), 4)
		self.assertIn("old.webp", [f.file_name for f in files])
		self.assertTrue(pw.image and pw.image.endswith(".png"))
		# a second run adds nothing
		again = self.go("pilot")
		self.assertEqual((again["cards_created"], again["images_added"], again["images_skipped_existing"]), (0, 0, 4))
		# a stopped run: one image missing from the card is completed, the others are left alone
		sha = json.loads(pw.archive_files)
		lost = next(k for k, v in sha.items() if v.endswith(".svg"))
		frappe.delete_doc("File", frappe.db.get_value("File", {"file_url": sha.pop(lost), "attached_to_name": pw.name}), force=1, ignore_permissions=True)
		frappe.db.set_value("Past Work", pw.name, "archive_files", json.dumps(sha))
		resumed = self.go("pilot")
		self.assertEqual((resumed["images_added"], resumed["images_skipped_existing"]), (1, 3))
		self.assertEqual(frappe.db.count("File", {"attached_to_doctype": "Past Work", "attached_to_name": pw.name}), 4)
		# it shows in «المشاريع» as an archive card, with no money
		from atelier.projects import archive_work, projects

		card = next(p for p in projects()["projects"] if p["id"] == pw.name)
		self.assertEqual((card["state"], card["archive"], card["amount"], card["owed"]), ("archive", 1, 0, 0))
		self.assertEqual(len(archive_work(pw.name)["files"]), 4)

	def test_flagged_project_needs_an_explicit_decision(self):
		res = self.go("full", {"nasaq-archive-2026-test-b": {"customer_id": self.cust}})
		self.assertIn("nasaq-archive-2026-test-b", res["needs_decision"])
		res = self.go("full", {"nasaq-archive-2026-test-b": {"customer_id": self.cust, "action": "new"}})
		self.assertEqual(res["needs_decision"], [])
		self.assertTrue(frappe.db.exists("Past Work", {"external_id": "nasaq-archive-2026-test-b"}))

	def test_changed_file_is_refused(self):
		with open(os.path.join(self.root, "08-Aout", "Salah Hamdi", "Job A", "v1.png"), "ab") as fh:
			fh.write(b"x")
		res = self.go("pilot")
		self.assertEqual(res["images_failed"], 1)
		self.assertEqual(res["images_added"], 3)
