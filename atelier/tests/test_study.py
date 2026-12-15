import unittest
from decimal import Decimal as D

from atelier.study import operations


class TestStudy(unittest.TestCase):
	def test_no_invented_rates(self):
		costs, printing, cutting = operations({}, D(50), 20)
		self.assertTrue(all(v is None for v in costs.values()))
		self.assertIsNone(printing)
		self.assertIsNone(cutting)

	def test_runtime(self):
		costs, printing, cutting = operations(dict(speed=10, cut_minutes=3, cutter_hour=120, printer_hour=20), D(50), 20)
		self.assertEqual((printing, cutting), (5, 1))
		self.assertEqual(costs["cut"], 120)
		self.assertEqual(costs["print"], 100)

	def test_margin_and_markup(self):
		from atelier.study import profitability

		r = profitability({"work": D(80)}, D(100), D(20))
		self.assertEqual((r["margin"], r["markup"], r["target_sale"]), (20, 25, 100))
		self.assertIsNone(profitability({"work": None}, D(100), D(20))["profit"])
		with self.assertRaises(ValueError):
			profitability({}, None, D(100))
