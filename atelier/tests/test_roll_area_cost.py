"""A roll job sold by the square metre has the same full cost as one sold by the piece, and says what it lacks."""
import unittest

import frappe

from atelier import api, materials, montage, offers, pricing_followup, simple, studio, studio_production
from atelier.tests import rollback


class TestRollAreaCost(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("roll_area")
		self.company = api._company()
		self.customer = api.save_customer({"customer_name": "Area QA", "mobile_no": "0555123458"})
		self.supplier = simple.save_supplier({"supplier_name": "Area QA supplier"})
		self.unit = next(u["name"] for u in simple.units() if u["calc"] == "area" and u.get("scale") != "cm")
		self.roll = materials.add_material("Area bache", "م²", family="roll", packs={"width": 1.62, "length": 50, "pack": "لفّة", "pack_qty": 81})

	def tearDown(self):
		rollback("roll_area")
		frappe.local.message_log = []

	def raw(self, right=35, pieces=1):
		"""His banner: 155 x 200 cm on a 162 cm roll, 5 cm more at each end."""
		margins = {"top": 50, "bottom": 50, "right": min(right, 15), "left": 15}
		return {"studio": 1, "kind": "roll", "item_code": self.roll, "sheet_width": 1620, "sheet_height": 2100, "runs": 1, "roll_feed_version": 1, "block_count": 0,
			"designs": [[1550, 2000, pieces]], "pieces": [[0, 70 - right, 50, 1550, 2000, 0, 0, False]], "state": {"margins": margins, "rollBlocks": {}},
			"execution": {"mode": "inside", "tech": "roll", "press": "roll"}}

	def line(self, unit=None, **more):
		return {"text": "impression bache", "qty": 1, "pieces": 1, "unit": unit or self.unit, "width": 1.55, "height": 2, "rate": 900, "material": self.roll,
			"montage": self.raw(**more), "rollQuote": {"cut": False, "speed": 14}, "service": "print"}

	def buy(self, code, rate, qty, uom):
		materials.purchase_bill(self.supplier, [{"item_code": code, "qty": qty, "rate": rate, "uom": uom}], paid=0)

	def inks(self):
		for color in "CMYK":
			self.buy(materials.add_material("Encre QA " + color, "قارورة", family="bottle"), 5000, 2, "قارورة")

	def test_the_whole_width_is_charged_wherever_the_print_stands(self):
		for right in (35, 50, 5):  # the middle, or more on one side
			self.assertEqual(studio.plan(self.raw(right), self.company)["consumed_m2"], 3.402)

	def test_the_square_metre_has_the_full_cost(self):
		self.buy(self.roll, 150 * 81, 1, "لفّة")
		self.inks()
		quote = offers.sales_offer_cost([self.line()])
		cost = quote["rolls"]["0"]
		self.assertEqual((quote["gaps"], cost["produced"]), ({}, 1))
		self.assertAlmostEqual(cost["parts"]["material"], 3.402 * 150, 2)
		self.assertAlmostEqual(cost["parts"]["printed"], 3.1, 3)
		by_piece = {**self.line("قطعة"), "width": 1550, "height": 2000}
		self.assertEqual(offers.sales_offer_cost([by_piece])["rolls"]["0"]["cost"], cost["cost"])
		order = simple.quick_order({"customer": self.customer, "lines": [self.line()], "column": simple.get_config()["columns"][0]["id"], "status": [simple.get_config()["statuses"][0]["id"]]})["sales_order"]
		saved, = pricing_followup.frozen_rolls(order).values()
		self.assertEqual(saved["result"]["cost"], cost["cost"])
		self.assertIn(cost["cost"], [r["amount"] for r in studio_production.order_costs(frappe.get_doc("Sales Order", order))])

	def test_the_cut_by_machine_is_paid_once_and_follows_the_shape(self):
		self.buy(self.roll, 150 * 81, 1, "لفّة")
		self.inks()
		cut = lambda **more: {**self.line(), "rollQuote": {"cut": True, "speed": 14}, **more}
		parts = offers.sales_offer_cost([cut()])["rolls"]["0"]["parts"]
		self.assertAlmostEqual(parts["cut_m"], 7.1, 3)
		sky = {"name": "قص SkyCut", "by": "perimeter", "minutes": 0.17, "price": 10, "min": 200}
		quote = offers.sales_offer_cost([cut(additions=[sky])])
		self.assertEqual((quote["rolls"]["0"]["parts"]["cut_m"], quote["rolls"]["0"]["parts"]["cutting"]), (0, 0))
		self.assertGreater(quote["additions"]["0"]["sold"], 0)
		self.assertEqual(quote["additions"]["0"]["sale"], 200)
		round_ = cut()
		round_["montage"]["state"]["stickers"] = [{"cut": {"k": "file", "cut": [["M", 0, 0], ["L", 1, 0], ["L", 0, 1], ["Z"]]}}]
		self.assertAlmostEqual(offers.sales_offer_cost([round_])["rolls"]["0"]["parts"]["cut_m"], 1.55 + 2 + (1.55 ** 2 + 4) ** 0.5, 3)

	def test_what_is_missing_is_said_and_never_holds_the_order(self):
		quote = offers.sales_offer_cost([self.line()])
		self.assertEqual((quote["rolls"], quote["individual"], quote["gaps"]["0"]["item"]), ({}, {"0": None}, self.roll))
		self.assertIn("Area bache", quote["gaps"]["0"]["text"])
		order = simple.quick_order({"customer": self.customer, "lines": [self.line()], "column": simple.get_config()["columns"][0]["id"], "status": [simple.get_config()["statuses"][0]["id"]]})["sales_order"]
		self.assertEqual(pricing_followup.frozen_rolls(order), {})

	def test_a_machine_keeps_its_header_limit(self):
		save = studio_production.save_studio_press
		self.assertEqual(save("Area roll", "roll", 1800, strip=250)[-1]["strip"], 250)
		press = save("Area roll", "roll", 1800, strip=250)[-1]["id"]
		self.assertEqual(save("Area roll", "roll", 1850, press_id=press)[-1]["strip"], 250)
		self.assertNotIn("strip", save("Area flat", "digital", 330, 488, strip=250)[-1])
