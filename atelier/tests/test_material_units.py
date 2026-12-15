import unittest
from decimal import Decimal

from atelier.material_units import material_cost, package_units, roll_area


class TestMaterialUnits(unittest.TestCase):
	def test_reference_job(self):
		roll = roll_area(1060, 50000)
		used = roll_area(1060, 68 * 660)
		self.assertEqual(roll, 53)
		self.assertEqual(used, Decimal("47.5728"))
		self.assertEqual(material_cost(10500, roll, used), Decimal("9424.80"))

	def test_pack(self):
		self.assertEqual(material_cost(1800, package_units(1, 500), 1), Decimal("3.60"))
		self.assertEqual(material_cost(1, 8, 1), Decimal("0.13"))

	def test_invalid(self):
		for value in (None, 0, -1, "NaN", "Infinity"):
			with self.assertRaises(ValueError):
				package_units(1, value)
		with self.assertRaises(ValueError):
			package_units(1.2, 500)
