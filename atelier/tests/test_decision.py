"""The decision helper reads what the workshop already sold and timed. It never invents a price or an hour."""
import unittest

import frappe
from frappe.defaults import _clear_cache

from atelier import api, calculator, decision, labour, materials, simple
from atelier.tests import rollback


class TestDecision(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("decision")
		self.addCleanup(self.rollback)
		labour._store_archive(labour._key("wages", api._company()), [dict(labour.DEFAULTS, manualHour=600)])
		frappe.local.atelier_wage_key = None
		self.final = api._save_customer({"customer_name": "عميل نهائي للقرار", "mobile_no": "0550998811", "relation": "final"})
		self.sub = api._save_customer({"customer_name": "عميل مناولة للقرار", "mobile_no": "0550998812", "relation": "subcontract"})

	def rollback(self):
		frappe.db.rollback(save_point="decision")
		frappe.local.atelier_wage_key = None
		_clear_cache("__default")

	def order(self, customer, **line):
		return simple.quick_order({"customer": customer, "lines": [{"unit": "قطعة", "qty": 1, **line}]})["sales_order"]

	def ask(self, kind="Individual", **line):
		return api.order_decision([{"unit": "قطعة", "qty": 1, **line}], kind)

	def test_words_ignore_writing_differences_but_not_the_size(self):
		w = decision.words
		self.assertEqual(w("بطاقات الزيارة، وجهان"), w("بطاقات زيارة وجهان"))
		self.assertEqual(w("ملصق 10 x 5"), w("ملصق ١٠×٥"))
		self.assertEqual(decision.alike(w("ملصق 10×5"), w("ملصق 20×30")), 0)
		self.assertEqual(decision.alike(w("350 غلاف"), w("350 دعوة")), 0)

	def test_past_prices_are_of_the_same_work_client_and_quantity(self):
		text = "زقزوق مطوي تجريبي"
		for customer, qty, rate in [(self.final, 100, 40), (self.final, 120, 42), (self.sub, 100, 30), (self.final, 5000, 9)]:
			self.order(customer, text=text, qty=qty, rate=rate)
		self.order(self.final, text="شيء آخر تماما", qty=100, rate=77)
		self.assertEqual(sorted(p["rate"] for p in self.ask(text=text, qty=110)["decision"]["past"]["0"]), [40, 42])
		self.assertEqual([p["rate"] for p in self.ask("Company", text=text, qty=110)["decision"]["past"]["0"]], [30])

	def test_price_left_for_later_is_not_a_past_price(self):
		self.order(self.final, text="زقزوق بلا سعر", qty=10, rate="")
		self.assertNotIn("0", self.ask(text="زقزوق بلا سعر", qty=10)["decision"]["past"])

	def timed(self, text, minutes, qty=1):
		name = self.order(self.final, text=text, qty=qty, rate=1000, service="design", designMinutes=30)
		rec = labour.record(name, True)
		rec["items"][0]["seconds"] = minutes * 60
		labour.save(name, rec)

	def test_design_time_comes_from_recorded_time_only(self):
		line = dict(text="تصميم زقزوق مطعم", service="design")
		self.order(self.final, text="تصميم زقزوق مطعم", rate=1000, service="design", designMinutes=999)
		before = self.ask(**line)["decision"]["time"].get("0")
		self.assertNotEqual((before or {}).get("minutes"), 999)  # expected time is a guess, not a measure
		for minutes in (100, 130, 400):
			self.timed("تصميم زقزوق مطعم", minutes)
		got = self.ask(**line)["decision"]["time"]["0"]
		self.assertEqual((got["minutes"], got["count"], got["from"], got["to"], got["any"]), (130, 3, 100, 400, False))
		self.assertEqual(self.ask(**line, outside=True)["decision"]["time"], {})
		self.assertEqual(self.ask(**dict(line, qty=2))["decision"]["time"]["0"]["minutes"], 260)

	def test_floor_margin_is_set_beside_the_others_and_kept(self):
		self.assertEqual(self.ask(text="x")["decision"]["floor"], 20)
		calculator.save_margins({"Individual": 45, "Company": 30, "Floor": 15})
		calculator.save_margins({"Individual": 50, "Company": 30})  # the calculator's own button does not send it
		got = self.ask(text="x")["decision"]
		self.assertEqual((got["floor"], got["margins"]), (15, {"Individual": 50, "Company": 30}))

	def test_missing_stock_is_named_with_what_is_needed(self):
		code = api.add_material("زقزوق ورق", "قطعة", 0)
		code = code["item_code"] if isinstance(code, dict) else code
		got = api.order_decision([{"text": "زقزوق", "unit": "قطعة", "qty": 7, "material": code, "stock_role": "sale"}])
		self.assertEqual([(s["item_code"], s["need"], s["have"]) for s in got["decision"]["short"]], [(code, 7, 0)])
		self.assertIsNone(got["breakdown"]["0"][0]["amount"])  # never bought: no price is made up
		self.assertIsNone(got["individual"]["0"])

	def test_offer_keeps_expected_time_and_other_cost_until_the_order(self):
		lines = [dict(text="تصميم زقزوق", unit="قطعة", qty=1, rate=3000, service="design", outside=False, minutes=150),
			dict(text="تركيب زقزوق", unit="قطعة", qty=1, rate=1200, service="other", outside=False, pay=700)]
		made = api.save_sales_offer({"customer": self.final, "lines": lines})
		saved = api.get_sales_offer(made["name"])
		self.assertEqual([(l.get("minutes"), l.get("pay")) for l in saved["lines"]], [(150, None), (None, 700)])
		order = api.convert_sales_offer(made["name"], saved["modified"])
		rows = {r["service"]: r for r in labour.record(order)["items"]}
		self.assertEqual((rows["design"]["minutes"], rows["other"]["other"]), (150, 700))

	def test_only_who_sees_costs(self):
		seller = frappe.db.get_value("User", {"name": "seller@example.com"}, "name")
		if not seller:
			self.skipTest("no seller on this site")
		frappe.set_user(seller)
		self.addCleanup(frappe.set_user, "Administrator")
		with self.assertRaises(frappe.PermissionError):
			self.ask(text="x")


class TestRollEstimate(unittest.TestCase):
	"""Choosing the roll is enough for a first price: no montage, no typed consumption."""
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("roll_estimate")
		self.addCleanup(self.rollback)
		self.unit = next(u["name"] for u in simple.units() if u["calc"] == "area" and u.get("scale") != "cm")
		supplier = simple.save_supplier({"supplier_name": "Estimate QA"})
		self.supplier = supplier["name"] if isinstance(supplier, dict) else supplier
		self.roll = materials.add_material("Estimate bache", "م²", family="roll", packs={"width": 1.06, "length": 50, "pack": "لفّة", "pack_qty": 53})

	def rollback(self):
		rollback("roll_estimate")
		_clear_cache("__default")

	def buy(self, code, rate, qty, uom):
		materials.purchase_bill(self.supplier, [{"item_code": code, "qty": qty, "rate": rate, "uom": uom}], paid=0)

	def ask(self, **line):
		return api.order_decision([{"text": "vitrine", "unit": self.unit, "qty": 1, "pieces": 1, "width": 3, "height": 2, "material": self.roll, "service": "print", **line}])

	def test_no_purchase_price_is_said_and_not_guessed(self):
		got = self.ask()
		self.assertEqual((got["rolls"], got["gaps"]["0"]["item"], got["individual"]["0"]), ({}, self.roll, None))

	def test_wide_piece_is_priced_in_strips_with_the_whole_roll_width(self):
		self.buy(self.roll, 53 * 300, 1, "لفّة")
		for color in "CMYK":
			self.buy(materials.add_material("Encre EST " + color, "قارورة", family="bottle"), 5000, 2, "قارورة")
		got = self.ask()
		cost = got["rolls"]["0"]
		self.assertEqual(cost["estimate"]["strips"], 2)
		self.assertGreater(cost["estimate"]["area"], 6)  # two strips the full width of the roll, not the 6 m² sold
		self.assertAlmostEqual(cost["parts"]["material"], cost["estimate"]["area"] * 300, 0)
		self.assertAlmostEqual(cost["parts"]["printed"], 6, 3)
		self.assertEqual((got["materials"], got["missing"], got["decision"]["short"]), ([], [], []))
		self.assertEqual(self.ask(qty=10, pieces=10)["decision"]["short"][0]["item_code"], self.roll)
		small = self.ask(width=1, height=1)["rolls"]["0"]
		self.assertEqual(small["estimate"]["strips"], 1)
		self.assertLess(small["cost"], cost["cost"])
		self.assertEqual(self.ask(outside=True)["rolls"], {})
		self.assertEqual(api.sales_offer_cost([{"text": "v", "unit": self.unit, "qty": 1, "pieces": 1, "width": 3, "height": 2, "material": self.roll}])["rolls"], {})
