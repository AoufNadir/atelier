import unittest
from unittest.mock import Mock, patch

import frappe

from atelier import api, materials
from atelier.stock_cost import stock_rates


class TestStockCost(unittest.TestCase):
	def test_scoped_rates(self):
		with (
			patch.object(materials, "store_for", return_value="Stores A"),
			patch.object(frappe, "db", Mock()) as db,
		):
			db.sql.return_value = [("roll", 198.11)]
			self.assertEqual(stock_rates("A", ["roll", "ink"]), {"roll": 198.11})
			query, values = db.sql.call_args.args
			self.assertEqual(values, ("A", "Stores A", ("roll", "ink")))
			for condition in ("w.company=%s", "w.name=%s", "b.actual_qty>0", "b.valuation_rate>0"):
				self.assertIn(condition, query)
			db.get_value.assert_not_called()

	def test_missing_scope(self):
		with (
			patch.object(materials, "store_for", return_value=None),
			patch.object(frappe, "db", Mock()) as db,
		):
			self.assertEqual(stock_rates("A", []), {})
			self.assertEqual(stock_rates(None, ["roll"]), {})
			self.assertEqual(stock_rates("A", ["roll"]), {})
			db.sql.assert_not_called()

	def test_price_reads_do_not_create_lists(self):
		with (
			patch.object(api, "_price_list") as create,
			patch.object(frappe, "get_all", return_value=[]),
		):
			self.assertEqual(api._item_prices(["roll"]), {})
			create.assert_not_called()

	def test_supplier_scope(self):
		with (
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(materials, "_has", return_value=False),
			patch.object(api, "_company", return_value="A"),
			patch.object(materials, "store_for", return_value="Stores A"),
			patch.object(frappe, "db", Mock()) as db,
		):
			db.sql.return_value = []
			self.assertEqual(materials.supplier_materials("Supplier"), [])
			stock, invoices = db.sql.call_args_list
			self.assertEqual(stock.args[1], ("Stores A",))
			self.assertEqual(invoices.args[1], ("Supplier", "A"))

	def test_purchase_snapshot(self):
		from atelier import calculator, montage

		purchase = frappe._dict(invoice="INV", invoice_line="L", posting_date="2026-01-01",
			base_net_amount=10500, stock_qty=53, stock_uom="م²", rate=10500 / 53)
		plan = {"input": {"item_code": "roll"}, "consumed_m2": 47.5728}
		with patch.object(montage, "_purchase", return_value=purchase):
			price = montage._purchase_cost(plan, "A")
			self.assertEqual(price["cost"], 9424.8)
			purchase.stock_uom = "Nos"
			self.assertIsNone(montage._purchase_cost(plan, "A"))
			purchase.stock_uom = "م²"
			line = dict(source="montage", montage=plan, qty=47.5728, purchase_date=price["date"])
			calc = dict(title="test", lines=[dict(line, rate=price["rate"]), dict(line, rate=200)])
			with (
				patch.object(calculator, "_manager"),
				patch.object(calculator, "_clean", return_value=calc),
				patch.object(calculator, "_locked_calcs", return_value=[]),
				patch.object(calculator, "_store_archive"),
				patch.object(calculator, "now_datetime", return_value="2026-01-01"),
				patch.object(api, "_company", return_value="A"),
				patch.object(frappe, "session", Mock()),
				patch.object(frappe.utils, "get_fullname", return_value="test"),
				patch.object(frappe, "db", Mock()),
			):
				lines = calculator.save_calc({})["data"]["lines"]
				self.assertEqual(lines[0]["matched_purchase"]["line"], "L")
				self.assertNotIn("matched_purchase", lines[1])

	def test_revision_history(self):
		from atelier import calculator as calc

		old = dict(id="a", title="old", by="tester", at="today", data={"qty": 1})
		row = old
		for qty in range(2, 13):
			row = calc._versioned(dict(old, data={"qty": qty}), row)
		self.assertEqual(row["revision"], 12)
		self.assertEqual(len(row["history"]), 9)
		self.assertNotIn("data", calc._listed(row)["versions"][0])
		self.assertNotIn("history", row["history"][0])
		with patch.object(calc, "_manager"), patch.object(calc, "_saved", return_value=[row]):
			self.assertEqual(calc.get_calc("a")["data"]["qty"], 12)
			self.assertEqual(calc.get_calc("a", "3")["data"]["qty"], 3)
			with patch.object(frappe, "throw", side_effect=ValueError), patch.object(calc, "_", str):
				with self.assertRaises(ValueError):
					calc.get_calc("a", "2")

	def test_legacy_revision(self):
		from atelier import calculator as calc

		old = dict(id="a", title="old", by="tester", at="today", data={"qty": 1})
		new = calc._versioned(dict(old, data={"qty": 2}), old)
		self.assertEqual(new["history"], [dict(old, revision=1)])
		self.assertNotIn("revision", old)

	def test_recipe_and_rate_sources(self):
		from atelier import calculator as calc

		base = dict(description="Paper", source="recipe", item="paper", per=0.25, qty=2, uom="kg", stock_rate=55)
		data = {"lines": [dict(base, rate=42), dict(base, rate=55, edited=True), dict(base, rate=None)]}
		with patch.object(calc, "margins", return_value={}), patch.object(frappe, "parse_json", side_effect=lambda x: x):
			lines = calc._clean(data)["lines"]
		with (
			patch.object(calc, "stock_rates", return_value={"paper": 42}),
			patch.object(api, "_company", return_value="A"),
			patch.object(calc, "nowdate", return_value="2026-12-15"),
		):
			calc._match_stock(lines)
		self.assertEqual(lines[0]["per"], 0.25)
		self.assertEqual(lines[0]["uom"], "kg")
		self.assertEqual(lines[0]["stock_rate"], 42)
		self.assertEqual(lines[0]["stock_date"], "2026-12-15")
		self.assertTrue(lines[1]["manual_rate"])
		self.assertNotIn("stock_rate", lines[1])
		self.assertNotIn("stock_date", lines[2])

	def test_missing_cost_cannot_create_order(self):
		from atelier import calculator as calc
		from atelier import simple

		with (
			patch.object(calc, "_manager"),
			patch.object(calc, "_clean", return_value=dict(title="Draft", item_code=None, lines=[dict(rate=None, qty=2)])),
			patch.object(calc, "_", str),
			patch.object(frappe, "throw", side_effect=ValueError),
			patch.object(simple, "quick_order") as order,
		):
			with self.assertRaises(ValueError):
				calc.calc_order({})
			order.assert_not_called()

	def test_prevent_stale_writes(self):
		from atelier import calculator as calc

		rows = [{"id": "test", "revision": 3}]
		self.assertIs(calc._check_revision(rows, "test", "3"), rows[0])
		with patch.object(frappe, "throw", side_effect=ValueError), patch.object(calc, "_", str):
			for old in [None, 1, 2, 4]:
				with self.assertRaises(ValueError):
					calc._check_revision(rows, "test", old)
			with self.assertRaises(ValueError):
				calc._check_revision([], "test", 3)

	def test_large_montage_matches_exhaustive_search(self):
		from atelier.montage import _options, _rows

		self.assertEqual(_options(dict(item_code="A", width_mm=39, height_mm=48, qty=18000))["qty"], 18000)
		for a in range(1, 10):
			for b in range(1, 10):
				for n in (1, 23, 157):
					rows = [dict(capacity=a, height_mm=7), dict(capacity=b, height_mm=11)]
					result = _rows(rows, n, 1)
					best = min(max(0, (n-k*b+a-1)//a)*8 + k*12 for k in range(n+1))
					self.assertEqual(sum((r["height_mm"]+1)*k for r, k in result), best)

	def test_large_archive(self):
		import random
		from atelier import calculator as calc

		parts = {}
		def store(key, value, parent):
			if value is None:
				parts.pop(key)
			else:
				parts[key] = value
		def query(sql, args):
			if "defkey, defvalue" in sql:
				return sorted(parts.items())
			return [(k,) for k in parts]
		with patch.object(frappe, "db", Mock(sql=query, set_default=store)):
			rows = [{"title":"دراسة", "data":random.Random(1).randbytes(150000).hex()}]
			calc._store_archive("test", rows)
			self.assertGreater(len(parts), 2)
			self.assertLessEqual(max(map(len, parts.values())), 48000)
			self.assertEqual(calc._archive_rows("test"), rows)
			calc._store_archive("test", [])
			self.assertEqual(len(parts), 1)
			self.assertEqual(calc._archive_rows("test"), [])

	def test_study_snapshot_roundtrip(self):
		from atelier import calculator as calc

		archive = {}
		with (
			patch.object(calc, "_manager"),
			patch.object(calc, "_study_key", return_value="A"),
			patch.object(calc, "_locked_calcs", side_effect=lambda key: archive.get(key, [])),
			patch.object(calc, "_archive_rows", side_effect=lambda key: archive[key]),
			patch.object(calc, "_store_archive", side_effect=lambda key, rows: archive.update({key:rows})),
			patch.object(calc, "now_datetime", return_value="2026-12-15"),
			patch.object(calc, "study_roll", side_effect=lambda d: {"sales": d["qty"]*3}),
			patch.object(frappe, "parse_json", side_effect=lambda x:x),
			patch.object(frappe, "session", Mock()),
			patch.object(frappe.utils, "get_fullname", return_value="test"),
		):
			first = calc.save_roll_version({"qty":10, "report":{"sales":1}}, "A")
			calc.save_roll_version({"qty":20}, "B", first["id"], 1)
			self.assertEqual(calc.roll_versions()[0]["revision"], 2)
			self.assertEqual(calc.roll_versions(first["id"], 1)["data"]["report"]["sales"], 30)
			self.assertEqual(calc.roll_versions(first["id"], 2)["data"]["report"]["sales"], 60)

	def test_pdf_quantity(self):
		from atelier.printing import dz_qty

		self.assertIn("18\u202f000", dz_qty(18000, "fr"))
		self.assertIn("52,5", dz_qty(52.5, "fr"))
		self.assertIn("18,000", dz_qty(18000))

	def test_ai_secret_is_write_only(self):
		import json
		from atelier import study_settings as ai
		from frappe.utils import password

		store = {}
		def save(dt, company, data, field):
			store[company] = data
		def get(dt, company, field, raise_exception):
			return store.get(company)
		with (
			patch.object(ai, "_scope", return_value="company"),
			patch.object(password, "get_decrypted_password", side_effect=get),
			patch.object(password, "set_encrypted_password", side_effect=save),
		):
			secret = "sk-" + "fake"*8
			result = ai.save_ai_settings(secret, "test-model")
			self.assertNotIn(secret, json.dumps(result))
			self.assertEqual(ai.ai_status(), {"configured":True, "model":"test-model"})
			ai.save_ai_settings("", "other-model")
			self.assertEqual(ai.credentials()["key"], secret)
			ai.save_ai_settings(disable=1)
			self.assertFalse(ai.ai_status()["configured"])
			self.assertNotIn(secret, store["company"])
