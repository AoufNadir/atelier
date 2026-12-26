"""Board columns edited from a picker: add, rename, delete with the orders moved."""

import json
import unittest

import frappe

from atelier import simple
from atelier.tests import rollback


class TestBoardColumn(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("bcol")
		self.before = frappe.db.get_default("atelier_board")

	def tearDown(self):
		rollback("bcol")
		frappe.db.set_default("atelier_board", self.before)

	def test_add_rename_delete(self):
		cfg = simple.save_board_column(None, "مراجعة نهائية")
		col = next(c for c in cfg["columns"] if c["name"] == "مراجعة نهائية")
		deliver = next(i for i, c in enumerate(cfg["columns"]) if c.get("deliver"))
		self.assertLess(cfg["columns"].index(col), deliver)  # a new work column comes before delivery
		with self.assertRaises(frappe.ValidationError):
			simple.save_board_column(None, "مراجعة نهائية")
		cfg = simple.save_board_column(col["id"], "مراجعة")
		self.assertTrue(any(c["id"] == col["id"] and c["name"] == "مراجعة" for c in cfg["columns"]))
		from atelier import api

		cust = api.save_customer({"customer_name": "عميل اختبار الأعمدة", "mobile_no": "0555123456", "customer_type": "Individual"})
		so = simple.quick_order(json.dumps({"customer": cust, "subject": "عمود للحذف", "lines": [{"text": "x", "qty": 1, "rate": 100}],
			"advance": 0, "column": col["id"], "status": []}, ensure_ascii=False))["sales_order"]
		target = next(c["id"] for c in cfg["columns"] if not c.get("deliver") and c["id"] != col["id"])
		cfg = simple.delete_board_column(col["id"], target)
		self.assertFalse(any(c["id"] == col["id"] for c in cfg["columns"]))
		self.assertEqual(frappe.db.get_value("Sales Order", so, "atelier_column"), target)
		deliver_id = next(c["id"] for c in cfg["columns"] if c.get("deliver"))
		with self.assertRaises(frappe.ValidationError):
			simple.delete_board_column(deliver_id)
