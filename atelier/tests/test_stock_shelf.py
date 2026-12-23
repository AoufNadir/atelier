import json
import unittest

import frappe

from atelier import api, materials, simple


class TestStockShelf(unittest.TestCase):
	"""The shelf, the month's moves and one count for many materials agree with the ledger."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("shelf_t")
		sup = simple.save_supplier(json.dumps({"supplier_name": "Shelf supplier ZZ"}))
		self.sup = sup if isinstance(sup, str) else sup["name"]
		self.paper = materials.add_material("ZZ shelf paper", "ورقة", 100, "count", json.dumps({"kind": "كوشيه", "gsm": 170, "size": "A3", "pack": "رزمة", "pack_qty": 250}))
		self.ink = materials.add_material("ZZ shelf ink", None, 1, "bottle", json.dumps({"color": "#1A1A1A"}))
		materials.stock_purchase(self.paper, 4, 2500, self.sup, uom="رزمة")
		materials.stock_purchase(self.ink, 3, 5000, self.sup)

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback(save_point="shelf_t")
		frappe.local.message_log = []

	def on_hand(self, code):
		return materials._on_hand(code, materials.store_for(api._company()))

	def count(self, *rows):
		return materials.stock_count_many(json.dumps([{"item_code": c, "qty": q, "closed_packs": p, "expected_balance": self.on_hand(c), "expected_roll": ""} for c, q, p in rows]))

	def test_month_explains_quantity_and_value(self):
		materials.stock_issue(self.paper, qty=120, note="ZZ")
		before = {c: v for c, v in materials.stock_moves()["value"].items() if c == self.paper}
		self.assertEqual(before[self.paper]["in"], 10000)
		self.assertEqual(before[self.paper]["out"], -1200)
		self.assertEqual(self.count((self.paper, 870, 3), (self.ink, 3, None)), {"counted": 2, "changed": 1})
		data = materials.stock_moves()
		moves = [m for m in data["rows"] if m.item_code == self.paper]
		self.assertEqual([(m.kind, m.actual_qty, m.qty_after_transaction) for m in moves], [("count", -10, 870), ("out", -120, 880), ("in", 1000, 1000)])
		value = data["value"][self.paper]
		self.assertAlmostEqual(sum(value.values()), 8700, 2)
		self.assertAlmostEqual(value["count"], -100, 2)
		month = materials.material_ledger(self.paper)["month"]
		self.assertEqual(month, {"start": 0, "in": 1000, "out": 120, "count": -10, "now": 870})

	def test_matching_count_moves_nothing_and_is_dated(self):
		entries = frappe.db.count("Stock Ledger Entry", {"item_code": self.ink})
		self.count((self.ink, 3, None))
		self.assertEqual(frappe.db.count("Stock Ledger Entry", {"item_code": self.ink}), entries)
		row = next(i for i in api.stock(workshop=1)["items"] if i["item_code"] == self.ink)
		self.assertEqual(row["counted"], frappe.utils.nowdate())

	def test_changed_balance_stops_the_count(self):
		rows = [{"item_code": self.ink, "qty": 1, "expected_balance": 2, "expected_roll": ""}]
		with self.assertRaises(frappe.ValidationError):
			materials.stock_count_many(json.dumps(rows))
		self.assertEqual(self.on_hand(self.ink), 3)

	def test_pace_counts_from_the_first_move(self):
		materials.stock_issue(self.paper, qty=140, note="ZZ")
		row = next(i for i in api.stock(workshop=1)["items"] if i["item_code"] == self.paper)
		self.assertAlmostEqual(row["daily"], 20, 2)  # a week at least, never sixty days for a material bought today

	def test_seller_sees_no_value_and_cannot_count(self):
		if not frappe.db.exists("User", "seller@example.com"):
			self.skipTest("no seller")
		frappe.set_user("seller@example.com")
		try:
			self.assertNotIn("value", materials.stock_moves())
		except frappe.PermissionError:
			pass
		with self.assertRaises(frappe.PermissionError):
			self.count((self.ink, 1, None))
