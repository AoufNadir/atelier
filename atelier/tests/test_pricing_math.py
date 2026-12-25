import unittest
from decimal import Decimal as D

import atelier.api  # noqa: F401  loads the modules in the app's own order
from atelier.pricing_math import calculation, summary, unit_price
from atelier.quote_economy import chat


class TestPricingMath(unittest.TestCase):
	def test_floor_and_bid(self):
		r = summary(7000, 1000, {"Company": 30}, 9000)
		self.assertEqual((r["tiers"]["Company"]["total"], r["profit"], r["margin"]), (10000, 2000, 22.22))
		self.assertEqual(unit_price(39753.37, 40, 18000), D("3.69"))
		for args in ((1, 100), (-1, 0), (1, 20, 0), ("nan", 30)):
			with self.assertRaises(ValueError):
				unit_price(*args)

	def test_area_and_missing(self):
		m = dict(cost_type="paper", qty=2, rate=100, description="stock")
		d = dict(qty=10, width=.3, height=.5, waste_percent=10,
			lines=[m, dict(m, source="montage"), dict(m, rate=0), dict(m, rate=None), dict(m, superseded=True)])
		self.assertEqual(calculation(d, True, {"paper"}), (420, D("1.5"), ["stock"], False))
		d["width"] = 0
		with self.assertRaises(ValueError):
			calculation(d, True, {"paper"})

	def test_roll_to_price(self):
		for width in (1.06, 1.27):
			data = dict(margins={"Individual":40, "Company":30}, services=[], materials=[
				dict(item_name="Autocollant", item_code="roll", stock_uom="م²", available=200, rate=198.11314,
					cfg=dict(width=width))] + [dict(item_name="encre", stock_uom="قارورة", rate=4000) for _ in range(4)])
			for qty, size in ((1000,"40*50"), (18000,"39*48")):
				result = chat([f"{qty} ملصق {size} مم مع قص"], data)
				option = result["options"][0]
				self.assertFalse(result["blocked"])
				self.assertEqual(option["plan"]["roll"], width * 1000)
				self.assertEqual(result["economics"]["cost"], option["cost"])
				pricing = summary(option["cost"], qty, data["margins"])
				self.assertEqual(result["total"], pricing["tiers"]["Individual"]["total"])
				self.assertGreaterEqual(result["economics"]["margin"], 40)
				self.assertEqual(result["total"], option["sale"])

	def test_calibration(self):
		from atelier.pricing_followup import _profile
		samples = [dict(quality="14", area=10, ml=60), dict(quality="14", area=20, ml=150)]
		self.assertFalse(_profile(samples))
		self.assertEqual(_profile(samples + [dict(quality="14", area=10, ml=70)]), {"14":7})
		self.assertFalse(_profile(samples + [dict(quality="10", area=10, ml=70)]))

	def test_quantity_after_material(self):
		data = dict(margins={"Individual":40}, services=[], materials=[
			dict(item_name="Autocollant",item_code="roll",stock_uom="م²",available=100,rate=198,cfg=dict(width=1.06))
		]+[dict(item_name="encre",stock_uom="قارورة",rate=4000) for _ in range(4)])
		for count in ("كمية 12000","كمية 12 ألف","كمية ١٢٬٠٠٠","qté 12000"):
			r = chat(["ملصق بمقاس 39*48 مم طباعة وقص على اتوكولون "+count],data)
			self.assertEqual(r.get("qty"),12000)
			self.assertIn("مع القص",r["title"])
			self.assertEqual(r["options"][0]["piece"],[39,48])
