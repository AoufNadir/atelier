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
