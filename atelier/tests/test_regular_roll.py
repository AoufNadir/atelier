"""Offline regression checks for the two-lane print-and-cut comparison."""
import unittest

from atelier.regular_roll import regular_roll


class RegularRollTests(unittest.TestCase):
	def test_regular_labels(self):
		for width, qty, produced, length in [
			(1060, 1000, 1056, 2895), (1270, 1000, 1008, 2365),
			(1060, 12000, 12056, 35737), (1270, 12000, 12096, 28168),
			(1060, 18000, 18000, 53380), (1270, 18000, 18032, 42001),
		]:
			with self.subTest(width=width, qty=qty):
				w, h = (38, 49) if qty == 1000 else (39, 48)
				form = dict(width_mm=w, height_mm=h, gap_mm=3, qty=qty, side_mm=0,
					lead_mm=0, trail_mm=0, rotation="auto")
				grid = dict(columns=2, inset=20, limit=250, across=0, independent=False, between=20, fill=True)
				r = regular_roll(form, width, grid)
				self.assertEqual((r["produced"], r["length_mm"]), (produced, length))
				self.assertEqual(r["blocks"]*r["cols"]*r["rows"], produced)
				self.assertLessEqual(r["block_mm"], grid["limit"])
				self.assertIsNone(regular_roll(form, width, dict(grid, inset=130)))
				self.assertEqual(regular_roll(form, width, dict(grid, fill=False))["produced"], qty)
