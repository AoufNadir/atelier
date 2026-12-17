import unittest

from atelier.regular_roll import regular_roll


class TestRollMarks(unittest.TestCase):
	def test_reserved_header_and_pitch(self):
		form = dict(width_mm=42, height_mm=52, gap_mm=0, qty=7040, side_mm=20,
			lead_mm=0, trail_mm=0, rotation="fixed")
		cfg = dict(columns=2, inset=8, arrow=8, across=20, between=20,
			limit=284, independent=False, fill=True)
		for width, cols in [(1060, 11), (1270, 14)]:
			for qty in (1000, 7040, 18000):
				result = regular_roll(dict(form, qty=qty), width, cfg)
				self.assertEqual(result["cols"], cols)
				self.assertGreaterEqual(result["produced"], qty)
				self.assertLessEqual(result["block_mm"], 284)
				self.assertEqual(result["block_mm"], 24 + result["rows"] * 52)
				self.assertEqual(result["length_mm"], (result["block_mm"]+20)*result["blocks"]/2-20)
		self.assertEqual(regular_roll(form, 1060, cfg)["length_mm"], 19436)
