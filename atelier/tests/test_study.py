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
