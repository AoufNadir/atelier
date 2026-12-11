import unittest
from unittest.mock import patch

import frappe

from atelier import api, materials, montage, simple, studio


class TestStudioConsumption(unittest.TestCase):
	def setUp(self):
		frappe.db.savepoint("studio_test")
		self.company = api._company()
		self.store = materials.store_for(self.company)
		self.customer = api.save_customer({"customer_name": "Studio QA", "mobile_no": "0555123456", "customer_type": "Individual"})
		self.paper = materials.add_material("Studio SRA3", "ورقة", family="count", packs={"size": "SRA3"})
		self.cover = materials.add_material("Studio SRA3 cover", "ورقة", family="count", packs={"size": "32×45"})
		for code in (self.paper, self.cover):
			materials.stock_count(code, 500, 10)

	def tearDown(self):
		frappe.db.rollback(save_point="studio_test")
		frappe.local.message_log = []

	def flat(self, kind="digital"):
		return {"studio": 1, "kind": kind, "item_code": self.paper, "sheet_width": 320, "sheet_height": 450,
			"runs": 25, "designs": [[90, 50, 50], [100, 90, 25]],
			"pieces": [[0, 5, 5, 90, 50, 3, 3, False], [0, 5, 65, 90, 50, 3, 3, False],
				[1, 5, 125, 100, 90, 3, 3, False]]}

	def line(self, layout, qty):
		return {"text": "ملصقات", "qty": qty, "pieces": qty, "unit": "قطعة", "rate": 40,
			"material": layout["item_code"], "montage": layout}

	def test_flat_sheet_plan_replaces_estimate_and_rejects_stale_inputs(self):
		layout = self.flat("offset")
		self.assertEqual(studio.plan(layout, self.company)["stock"][0]["need"], 25)
		with self.assertRaises(frappe.ValidationError):
			studio.plan({**layout, "runs": 24}, self.company)
		with self.assertRaises(frappe.ValidationError):
			first, _, third = layout["pieces"]
			studio.plan({**layout, "pieces": [first, first, third]}, self.company)
		with self.assertRaises(frappe.ValidationError):
			api.save_sales_offer({"customer": self.customer, "lines": [self.line(layout, 51)]})
		offer = api.save_sales_offer({"customer": self.customer, "lines": [self.line(layout, 50)]})
		order = api.convert_sales_offer(offer["name"], offer["modified"])
		self.assertEqual(api.convert_sales_offer(offer["name"], offer["modified"]), order)
		row, = materials.order_materials(order)["rows"]
		self.assertEqual(row["need"], 25)
		self.assertEqual(materials._on_hand(self.paper, self.store), 500)
		materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertEqual(materials._on_hand(self.paper, self.store), 475)
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertEqual(simple.card(order)["lines"][0]["rate"], 40)

	def test_booklet_splits_cover_from_inside_at_stock_issue(self):
		layout = {"studio": 1, "kind": "booklet", "item_code": self.paper, "cover_code": self.cover,
			"sheet_width": 320, "sheet_height": 450, "book": {"pageWidthMm": 148, "pageHeightMm": 210, "copies": 10,
				"pageCount": 16, "bleedMm": 3, "binding": "right", "margins": {"left": 4, "right": 4, "top": 4, "bottom": 4}}}
		order = simple.quick_order({"customer": self.customer, "lines": [self.line(layout, 10)]})["sales_order"]
		rows = materials.order_materials(order)["rows"]
		self.assertEqual({r["item_code"]: r["need"] for r in rows}, {self.paper: 30, self.cover: 10})
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**rows[0], "qty": rows[0]["need"]}])
		self.assertEqual(materials._on_hand(self.paper, self.store), 500)
		materials.issue_order_materials(order, [{**r, "qty": r["need"]} for r in rows])
		self.assertEqual(materials._on_hand(self.paper, self.store), 470)
		self.assertEqual(materials._on_hand(self.cover, self.store), 490)

	def test_roll_offer_cost_uses_purchased_quantity_and_keeps_price_private(self):
		roll = materials.add_material("Studio 1.07 roll", "م²", family="roll",
			packs={"width": 1.07, "length": 50, "pack": "لفّة", "pack_qty": 53.5})
		supplier = simple.save_supplier({"supplier_name": "Studio QA paper supplier"})
		materials.purchase_bill(supplier, [{"item_code": roll, "qty": 1, "rate": 10700, "uom": "لفّة"}], paid=0)
		layout = {"studio": 1, "kind": "roll", "item_code": roll, "sheet_width": 1070, "sheet_height": 1900,
			"runs": 1, "designs": [[850, 1900, 1]], "pieces": [[0, 0, 0, 850, 1900, 0, 0, False]]}
		plan = montage.calculate_montage(layout)["plan"]
		self.assertEqual(plan["length_mm"], 1900)
		self.assertEqual(plan["consumed_m2"], 2.033)
		self.assertEqual(plan["prices"][0]["cost"], 406.60)
		with patch.object(montage, "can_view_cost", return_value=False):
			self.assertNotIn("prices", montage.calculate_montage(layout)["plan"])
		unit = next(u["name"] for u in simple.units() if u["calc"] == "area" and u.get("scale") != "cm")
		line = {**self.line(layout, 1), "width": 0.85, "height": 1.9, "unit": unit}
		offer = api.save_sales_offer({"customer": self.customer, "lines": [line]})
		order = api.convert_sales_offer(offer["name"], offer["modified"])
		row, = materials.order_materials(order)["rows"]
		self.assertEqual(row["need"], 2.033)
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 53.5)
		materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 51.467)
