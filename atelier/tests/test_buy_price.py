import json
import unittest
from unittest.mock import patch

import frappe

from atelier import additions, api, calculator, labour, materials, montage, pricing_followup, simple
from atelier.stock_cost import purchases, sale_rates, stock_rates


class TestBuyPrice(unittest.TestCase):
	"""A selling price is built on the last purchase; the books keep the average."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("buy_price")
		self.addCleanup(self.rollback)
		self.company = api._company()
		sup = simple.save_supplier(json.dumps({"supplier_name": "ZZ price supplier"}))
		self.sup = sup if isinstance(sup, str) else sup["name"]
		self.paper = materials.add_material("ZZ price paper", "ورقة", family="count", packs={"gsm": 115, "size": "A3", "pack": "رزمة", "pack_qty": 500})
		calculator.save_overhead(12)

	def rollback(self):
		frappe.set_user("Administrator")
		frappe.db.rollback(save_point="buy_price")
		frappe.local.atelier_wage_key = None
		frappe.local.message_log = []

	def item(self, code):
		return next(i for i in api.stock(1)["items"] if i["item_code"] == code)

	def buy(self, rate, qty=1):
		return materials.stock_purchase(self.paper, qty, rate, self.sup, uom="رزمة")

	def test_last_purchase_leads_and_the_books_keep_the_average(self):
		self.buy(6000, 3)
		self.buy(7000, 1)
		self.assertEqual(stock_rates(self.company, [self.paper])[self.paper], 12.5)
		self.assertEqual(sale_rates(self.company, [self.paper])[self.paper], 14)
		it = self.item(self.paper)
		self.assertEqual((it["buy"]["rate"], it["buy"]["previous"], it["buy"]["from"]), (14, 12, "purchase"))
		self.assertEqual(it["buy"]["supplier"], "ZZ price supplier")
		self.assertEqual(it["value"], 25000)
		self.assertAlmostEqual(it["sell"][0]["cost"], 15.68)
		self.assertEqual(it["sell"][0]["suggested"], 22.4)
		# the prices page, the cost page and the order window say the same
		row = next(r for r in materials._stock_prices({"target": 30, "ink_per_m2": 0})["rows"] if r["item_code"] == self.paper)
		self.assertEqual(row["suggested"], 22.4)
		self.assertEqual(next(m for m in calculator.calc_data()["materials"] if m["item_code"] == self.paper)["rate"], 14)
		self.assertEqual(next(m for m in pricing_followup.roll_rates()["materials"] if m["item_code"] == self.paper)["rate"], 14)
		self.assertEqual(montage._purchase(self.paper, self.company).rate, 14)

	def test_two_lines_of_one_invoice_are_no_rise(self):
		self.buy(6000)
		self.assertIsNone(purchases(self.company, [self.paper])[self.paper]["previous"])
		with patch("frappe.db.sql", return_value=[frappe._dict(item_code="x", parent=p, rate=r, fees=0, posting_date="2026-01-01", supplier_name="s")
				for p, r in (("B", 14), ("B", 10), ("A", 12), ("A", 9))]), patch("atelier.materials.store_for", return_value="W"):
			self.assertEqual(purchases(self.company, ["x"])["x"]["previous"], 12)

	def test_carriage_is_part_of_the_price(self):
		materials.purchase_bill(self.sup, [{"item_code": self.paper, "qty": 1, "rate": 6000, "uom": "رزمة"}],
			paid=0, expenses=json.dumps([{"name": "نقل", "amount": 500}]), included=1)
		got = purchases(self.company, [self.paper])[self.paper]
		self.assertEqual((got["rate"], got["fees"]), (13, True))

	def test_written_price_only_where_nothing_else_is_known(self):
		self.assertNotIn("buy", self.item(self.paper))
		gl = frappe.db.count("GL Entry")
		materials.save_buy_price(self.paper, 11)
		self.assertEqual(self.item(self.paper)["buy"], {"rate": 11, "from": "written"})
		self.assertEqual(frappe.db.count("GL Entry"), gl)
		self.assertRaises(frappe.ValidationError, materials.save_buy_price, self.paper, 0)
		materials.stock_count(self.paper, 100, 13)
		self.assertEqual(self.item(self.paper)["buy"], {"rate": 13, "from": "value"})
		self.buy(7000)
		self.assertEqual(self.item(self.paper)["buy"]["rate"], 14)
		self.assertRaises(frappe.ValidationError, materials.save_buy_price, self.paper, 9)

	def test_missing_share_is_said_and_no_price_shown(self):
		self.buy(7000)
		with patch.object(calculator, "overhead", return_value=None):
			it = self.item(self.paper)
		self.assertIsNone(it["sell"][0]["suggested"])
		self.assertEqual(it["sell"][0]["missing"], ["نسبة التشغيل"])

	def test_who_sees_no_books_sees_no_price(self):
		self.buy(7000)
		can = api._can
		with patch.object(api, "_can", side_effect=lambda d, *a: d != "GL Entry" and can(d, *a)):
			it = self.item(self.paper)
		self.assertFalse({"buy", "sell", "value", "last_rate"} & set(it))
		with patch.object(simple, "app_role", return_value="sales"):
			self.assertNotIn("sell", self.item(self.paper))
		with patch.object(simple, "_is_manager", return_value=False):
			self.assertRaises(frappe.PermissionError, materials.save_buy_price, self.paper, 9)
			self.assertRaises(frappe.PermissionError, additions.addition_costs, "[]")

	def test_addition_costs_follow_the_orders_rule(self):
		labour._store_archive(labour._key("wages", self.company), [dict(labour.DEFAULTS, manualHour=600)])
		frappe.local.atelier_wage_key = None
		self.buy(7000)
		rows = [{"name": "قص يدوي", "by": "perimeter", "minutes": 0.5}, {"name": "قص SkyCut", "by": "perimeter", "minutes": 0.2},
			{"name": "ورقة", "by": "piece", "minutes": 1, "item": self.paper, "per": 1}]
		for raw, got in zip(rows, additions.addition_costs(json.dumps(rows)), strict=True):
			full = additions.costs([{**additions.definition(raw), "n": 8, "pieces": 1}])[0]
			self.assertAlmostEqual(8 * got["each"] + got["once"], full["work"] + full["goods"], delta=0.1)
			self.assertGreater(got["price"], 0)
		self.assertGreater(got["each"], 14)  # the paper's last price is in it

	def test_included_addition_moves_its_cost_into_the_print(self):
		labour._store_archive(labour._key("wages", self.company), [dict(labour.DEFAULTS, manualHour=600)])
		frappe.local.atelier_wage_key = None
		line = {"text": "لافتة", "unit": "م²", "qty": 3, "width": 3, "height": 1, "pieces": 1, "rate": 900}
		add = {"name": "قص يدوي", "by": "perimeter", "minutes": 0.5}
		paid, _need = additions.quote([{**line, "additions": [{**add, "price": 15, "min": 200}]}])
		inside, _need = additions.quote([{**line, "additions": [add]}])
		self.assertEqual((paid["0"]["sale"], paid["0"]["sold"]), (200, paid["0"]["total"]))
		self.assertEqual((inside["0"]["sale"], inside["0"]["sold"]), (0, 0))
		self.assertEqual(inside["0"]["total"], paid["0"]["total"])

