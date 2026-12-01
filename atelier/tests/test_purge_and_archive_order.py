import json
import unittest

import frappe
from frappe.utils import flt

from atelier import projects, returns, simple


class TestPurgeAndArchiveOrder(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("purge_t")
		from atelier import api

		self.cust = api.save_customer({"customer_name": "Purge Test ZZ", "customer_type": "Company"})

	def tearDown(self):
		frappe.db.rollback(save_point="purge_t")
		frappe.local.message_log = []

	def _order(self, **extra):
		return simple.quick_order(json.dumps({"customer": self.cust, "subject": "طلب بالخطأ", "lines": [{"text": "x", "qty": 1, "rate": 2000}], **extra},
			ensure_ascii=False))["sales_order"]

	def _owes(self):
		from erpnext.accounts.utils import get_balance_on
		from atelier import api

		return flt(get_balance_on(party_type="Customer", party=self.cust, company=api._company()))

	def test_delivered_and_invoiced_order_made_by_mistake_is_gone(self):
		so = self._order()
		simple.move_card(so, simple._deliver_col(simple.get_config()))
		inv = frappe.db.get_value("Sales Invoice Item", {"sales_order": so, "docstatus": 1}, "parent")
		self.assertTrue(inv)
		self.assertEqual(self._owes(), 2000)
		returns.purge_mistaken_order(so)
		self.assertFalse(frappe.db.exists("Sales Order", so))
		self.assertFalse(frappe.db.exists("Sales Invoice", inv))
		self.assertEqual(self._owes(), 0)

	def test_an_order_with_money_taken_is_refused(self):
		so = self._order(advance=500, mode="Cash")
		with self.assertRaises(frappe.ValidationError):
			returns.purge_mistaken_order(so)
		self.assertTrue(frappe.db.exists("Sales Order", so))

	def test_new_order_from_an_archive_card_takes_its_images(self):
		pw = frappe.get_doc({"doctype": "Past Work", "customer": self.cust, "title": "أرشيف", "work_date": "2026-10-01", "is_archive": 1,
			"description": "وصف", "image": "/private/files/c.png", "archive_files": "{}"}).insert(ignore_permissions=True)
		frappe.get_doc({"doctype": "File", "file_name": "a.txt", "content": b"x", "is_private": 1,
			"attached_to_doctype": "Past Work", "attached_to_name": pw.name}).insert(ignore_permissions=True)
		so = self._order(from_archive=pw.name, description="")
		self.assertEqual(frappe.db.get_value("Past Work", pw.name, "moved_to"), so)
		self.assertEqual(frappe.db.get_value("Sales Order", so, ["atelier_description", "atelier_cover"]), ("وصف", "/private/files/c.png"))
		self.assertEqual(frappe.db.count("File", {"attached_to_doctype": "Sales Order", "attached_to_name": so}), 1)
		with self.assertRaises(frappe.ValidationError):
			self._order(from_archive=pw.name)
