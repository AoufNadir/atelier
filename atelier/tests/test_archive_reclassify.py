import unittest

import frappe
from frappe.utils import flt

from atelier import projects


class TestArchiveReclassify(unittest.TestCase):
	"""An imported archive card whose real state is known: an order on the board, or a past job with a debt."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("arc_re")
		from atelier import api

		self.cust = api.save_customer({"customer_name": "Archive Reclass ZZ", "mobile_no": "0555123456", "customer_type": "Company"})
		self.pw = frappe.get_doc({"doctype": "Past Work", "customer": self.cust, "title": "ملف مطوي — تجربة", "work_date": "2026-10-17",
			"last_work_date": "2026-10-18", "amount": 0, "paid": 0, "is_archive": 1, "external_id": "nasaq-archive-2026-test-reclass",
			"description": "وصف العمل", "archive_files": "{}"}).insert(ignore_permissions=True)
		frappe.get_doc({"doctype": "File", "file_name": "a.txt", "content": b"x", "is_private": 1,
			"attached_to_doctype": "Past Work", "attached_to_name": self.pw.name}).insert(ignore_permissions=True)

	def tearDown(self):
		frappe.db.rollback(save_point="arc_re")
		frappe.local.message_log = []

	def test_in_progress_becomes_an_order_with_its_files(self):
		out = projects.reclassify_archive(self.pw.name, "active", amount=0, paid=0)
		so = out["id"]
		self.assertEqual(out["kind"], "order")
		self.assertEqual(frappe.db.get_value("Sales Order", so, "customer"), self.cust)
		self.assertEqual(frappe.db.get_value("Sales Order", so, "atelier_description"), "وصف العمل")
		self.assertEqual(frappe.db.count("File", {"attached_to_doctype": "Sales Order", "attached_to_name": so}), 1)
		self.assertEqual(frappe.db.get_value("Past Work", self.pw.name, "moved_to"), so)
		ids = [p["id"] for p in projects.projects()["projects"]]
		self.assertIn(so, ids)
		self.assertNotIn(self.pw.name, ids)
		with self.assertRaises(frappe.ValidationError):
			projects.reclassify_archive(self.pw.name, "waiting")

	def test_owed_keeps_a_past_job_with_its_debt(self):
		out = projects.reclassify_archive(self.pw.name, "owed", amount=12000, paid=4000)
		self.assertEqual(out["kind"], "past")
		pw = frappe.get_doc("Past Work", self.pw.name)
		self.assertEqual((pw.is_archive, flt(pw.amount), flt(pw.paid), str(pw.work_date)), (0, 12000, 4000, "2026-10-18"))
		self.assertTrue(pw.opening_journal)
		card = next(p for p in projects.projects()["projects"] if p["id"] == pw.name)
		self.assertEqual((card["state"], card["owed"]), ("done", 8000))

	def test_owed_needs_a_price_and_a_debt(self):
		with self.assertRaises(frappe.ValidationError):
			projects.reclassify_archive(self.pw.name, "owed", amount=0)
		with self.assertRaises(frappe.ValidationError):
			projects.reclassify_archive(self.pw.name, "owed", amount=500, paid=500)
