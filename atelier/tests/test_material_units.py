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

	def test_roll_conversion(self):
		from atelier.material_units import convert
		self.assertEqual(convert(10, "سم", "م²", width_m="1.06"), Decimal("0.106"))
		self.assertEqual(convert("47.5728", "m2", "م طولي", width_m="1.06"), Decimal("44.88"))
		self.assertEqual(convert(1060, "مم", "cm"), 106)
		self.assertEqual(convert(10000, "cm2", "م²"), 1)

	def test_capacity_and_mass(self):
		from atelier.material_units import convert
		self.assertEqual(convert("0.25", "لتر", "ml"), 250)
		self.assertEqual(convert(750, "غ", "kg"), Decimal("0.75"))
		for units in [("قارورة", "ml"), ("g", "ml"), ("m", "م²"), ("م²", "m")]:
			with self.assertRaises(ValueError):
				convert(1, *units)
