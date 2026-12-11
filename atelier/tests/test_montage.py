import unittest
from unittest.mock import patch

import frappe

from atelier import api, materials, montage, quotes, simple
from atelier.montage import _layout, _options


class TestRollMontage(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("roll_montage_test")
		self.narrow = self.add_roll("Montage bâche 1.06", 1.06)
		self.wide = self.add_roll("Montage bâche 1.80", 1.80)
		self.add_roll("Montage vinyl 0.90", 0.90, "Vinyl")
		self.unit = next(u["name"] for u in simple.units() if u["calc"] == "area" and u.get("scale") != "cm")

	def tearDown(self):
		frappe.db.rollback(save_point="roll_montage_test")
		frappe.local.message_log = []

	def add_roll(self, name, width, grade="Bâche"):
		code = materials.add_material(name, "م²", family="roll", packs={"width": width, "length": 25,
			"pack_qty": width * 25, "pack": "لفّة", "print_grade": grade})
		materials.stock_count(code, width * 25, 100, closed_packs=1)
		return code

	def suggest(self, pieces, **options):
		return api.suggest_roll_montage(self.narrow, self.unit, 0.85, 1.8, pieces, options)

	def test_ranks_compatible_rolls_and_checks_margins_stock_and_visibility(self):
		with patch.object(simple, "app_role", return_value="commercial"):
			one = self.suggest(1)["choices"][0]
			self.assertEqual((one["item_code"], one["draw"], one["printed"], one["waste"]), (self.narrow, 1.9398, 1.53, 0.4098))
			self.assertEqual((one["length"], one["options"]["lead"]), (1.83, 3))
			self.assertEqual(one["printable_width"], 1.02)
			self.assertIsNone(one["cost"])
		for edge, expected in ((2, self.wide), (1.5, self.narrow)):
			choice = api.suggest_roll_montage(self.narrow, self.unit, 1.03, 1.8, 1, {"edge": edge})["choices"][0]
			self.assertEqual(choice["item_code"], expected)
		two = self.suggest(2)["choices"]
		self.assertEqual([(p["item_code"], p["per"], p["draw"]) for p in two], [(self.wide, 2, 3.294), (self.narrow, 1, 3.8478)])
		self.assertEqual(two[0]["cost"], 329.4)
		self.assertEqual(self.suggest(2, lead=5, tail=2)["choices"][0]["length"], 1.87)
		self.assertEqual(self.suggest(2, edge=4, gap=3)["choices"][0]["item_code"], self.narrow)
		rotated = self.suggest(2, edge=0, rotate=True)["choices"][0]
		self.assertEqual((rotated["item_code"], rotated["rotated"], rotated["length"]), (self.wide, True, 1.73))
		materials.stock_count(self.wide, 2, closed_packs=0)
		self.assertEqual([p["item_code"] for p in self.suggest(2)["choices"]], [self.narrow])
		with self.assertRaises(frappe.ValidationError):
			self.suggest(1.5)

	def test_dimension_order_does_not_change_the_layout_with_a_fixed_roll_width(self):
		keys = ("item_code", "across", "along", "length", "draw", "per")
		for pieces in (1, 2):
			forward = self.suggest(pieces)["choices"]
			reverse = api.suggest_roll_montage(self.narrow, self.unit, 1.8, 0.85, pieces)["choices"]
			self.assertEqual([{k: p[k] for k in keys} for p in forward], [{k: p[k] for k in keys} for p in reverse])
			self.assertEqual((reverse[0]["across"], reverse[0]["along"]), (0.85, 1.8))
		locked = api.suggest_roll_montage(self.narrow, self.unit, 1.8, 0.85, 1, {"rotate": False})
		self.assertFalse(locked["has_fit"])

		materials.stock_count(self.narrow, 1.06 * 1.5, closed_packs=0)
		materials.stock_count(self.wide, 0, closed_packs=0)
		short = api.suggest_roll_montage(self.narrow, self.unit, 1.8, 0.85, 1)
		self.assertTrue(short["has_fit"])
		self.assertEqual(short["choices"], [])

	def test_quotes_can_share_saved_montage_before_one_erpnext_issue(self):
		customer = api.save_customer({"customer_name": "Montage QA Customer", "mobile_no": "0555123456", "customer_type": "Individual"})
		line = {"text": "X-banner", "unit": self.unit, "width": 0.85, "height": 1.8, "pieces": 2,
			"qty": 2, "rate": 600, "material": self.wide, "montage": {}}
		order = simple.quick_order({"customer": customer, "lines": [line]})["sales_order"]
		devis = quotes.card_quote(order, "devis")
		proforma = quotes.card_quote(order, "proforma")
		store = materials.store_for(api._company())
		self.assertEqual(materials._on_hand(self.wide, store), 45)
		self.assertTrue(simple.card(order)["materials_pending"])
		self.assertEqual(simple.card(order)["lines"][0]["montage"]["draw"], 3.294)
		row, = materials.order_materials(order)["rows"]
		self.assertEqual((row["item_code"], row["need"]), (self.wide, 3.294))
		for submitted in ([{**row, "qty": 3.06}], [{**row, "qty": 3.294, "item_code": self.narrow}], []):
			with self.assertRaises(frappe.ValidationError):
				materials.issue_order_materials(order, submitted)
		issued, = materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertEqual(frappe.db.get_value("Stock Entry", issued, "docstatus"), 1)
		self.assertAlmostEqual(materials._on_hand(self.wide, store), 41.706)
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		review = api.correction_preview("sale", order, {"stock": True})
		result = api.reverse_mistaken_record("sale", order, review["token"], "خطأ في تسجيل الطلب", {"stock": True})
		self.assertTrue({order, devis, proforma, issued}.issubset(result["cancelled"]))
		self.assertEqual(materials._on_hand(self.wide, store), 45)

	def test_independent_offer_edit_undo_and_convert_once(self):
		store = materials.store_for(api._company())
		customer = api.save_customer({"customer_name": "Offer QA Customer", "mobile_no": "0555123456", "customer_type": "Individual"})
		line = {"text": "X-banner", "unit": self.unit, "width": 1.80, "height": 0.85, "pieces": 1,
			"qty": 1, "rate": 700, "material": self.narrow, "montage": {"roll_width": 1.06}}
		grade = api.suggest_roll_montage(None, self.unit, 1.80, 0.85, 1, grade="bâche")["choices"][0]
		self.assertEqual(grade["item_code"], self.narrow)
		cost = api.sales_offer_cost([line])["materials"][0]
		self.assertEqual((cost["qty"], cost["amount"]), (1.9398, 193.98))
		before = {t: frappe.db.count(t) for t in ("Sales Order", "Project", "Stock Entry", "GL Entry")}
		data = {"customer": customer, "subject": "Offer test", "lines": [line], "extra": 80}
		offer = api.save_sales_offer(data)
		self.assertEqual(before, {t: frappe.db.count(t) for t in before})
		self.assertIn(offer["name"], [r.name for r in api.sales_offers()])
		self.assertEqual(api.get_sales_offer(offer["name"])["extra"], 80)
		with patch.object(simple, "app_role", return_value="sales"):
			self.assertNotIn("extra", api.get_sales_offer(offer["name"]))
			with self.assertRaises(frappe.PermissionError):
				api.sales_offer_cost([line])
		old_modified = offer["modified"]
		line["rate"] = 900
		changed = api.save_sales_offer(data, offer["name"], old_modified)
		self.assertEqual(changed["lines"][0]["rate"], 900)
		with self.assertRaises(frappe.ValidationError):
			api.save_sales_offer(data, offer["name"], old_modified)
		restored = api.undo_sales_offer(offer["name"], changed["modified"])
		self.assertEqual(restored["lines"][0]["rate"], 700)
		self.assertEqual(restored["lines"][0]["montage"]["length"], 1.83)
		with self.assertRaises(frappe.ValidationError):
			api.save_sales_offer({"customer": customer, "lines": [{**line, "qty": 0}]})
		materials.stock_count(self.narrow, 1, closed_packs=0)
		with self.assertRaises(frappe.ValidationError):
			api.convert_sales_offer(offer["name"], restored["modified"])
		self.assertIsNone(api.get_sales_offer(offer["name"])["order"])
		materials.stock_count(self.narrow, 26.5, 100, closed_packs=1)
		order = api.convert_sales_offer(offer["name"], restored["modified"])
		self.assertEqual(api.convert_sales_offer(offer["name"], old_modified), order)
		self.assertEqual(frappe.db.count("Sales Order"), before["Sales Order"] + 1)
		self.assertEqual(frappe.get_doc("Sales Order", order).items[0].rate, 700)
		self.assertEqual(materials._on_hand(self.narrow, store), 26.5)
		self.assertEqual(api.card_quote(order, "devis"), offer["name"])
		self.assertEqual(api.get_sales_offer(offer["name"])["order"], order)

	def test_full_page_plan_survives_offer_conversion_and_stock_issue(self):
		customer = api.save_customer({"customer_name": "Full page offer QA", "mobile_no": "0555123456",
			"customer_type": "Individual"})
		job = {"item_code": self.narrow, "width_mm": 850, "height_mm": 1900, "qty": 1}
		preview = montage.calculate_montage(job)["plan"]
		line = {"text": "Full page banner", "unit": self.unit, "width": 0.85, "height": 1.9, "qty": 1,
			"pieces": 1, "rate": 700, "material": self.narrow, "montage": preview["input"]}
		store = materials.store_for(api._company())
		before = materials._on_hand(self.narrow, store)
		offer = api.save_sales_offer({"customer": customer, "lines": [line]})
		self.assertEqual(offer["lines"][0]["montage"]["consumed_m2"], 2.014)
		order = api.convert_sales_offer(offer["name"], offer["modified"])
		self.assertEqual(simple.card(order)["lines"][0]["montage"]["input"], preview["input"])
		row, = materials.order_materials(order)["rows"]
		self.assertEqual(row["need"], 2.014)
		self.assertEqual(materials._on_hand(self.narrow, store), before)
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**row, "qty": 2}])
		materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertAlmostEqual(materials._on_hand(self.narrow, store), before - 2.014)


class TestFullPageMontage(unittest.TestCase):
	def test_piece_runs_along_roll(self):
		form = _options({"item_code": "TEST", "width_mm": 850, "height_mm": 1900, "qty": 1})
		plan = _layout(form, 1070, 1800)

		self.assertEqual(plan["length_mm"], 1900)
		self.assertEqual(plan["printed_m2"], 1.615)
		self.assertEqual(plan["consumed_m2"], 2.033)
		self.assertEqual(plan["waste_m2"], 0.418)
		self.assertEqual(plan["bands"][0]["rotation"], "fixed")

	def test_mixed_rows_save_length(self):
		form = _options({"item_code": "TEST", "width_mm": 500, "height_mm": 350, "qty": 5,
			"side_mm": 5, "lead_mm": 20, "trail_mm": 10, "gap_mm": 5})
		plan = _layout(form, 1070, 1800)

		self.assertEqual(plan["usable_width_mm"], 1060)
		self.assertEqual(plan["length_mm"], 885)
		self.assertEqual([(b["capacity"], b["count"]) for b in plan["bands"]], [(2, 1), (3, 1)])
