from unittest import TestCase

from atelier.montage import _layout, _options


class TestRollMontage(TestCase):
	def test_piece_runs_along_roll(self):
		form = _options({"item_code": "TEST", "width_mm": 850, "height_mm": 1900, "qty": 1})
		plan = _layout(form, 1070, 1800)

		self.assertEqual(plan["length_mm"], 1900)
		self.assertEqual(plan["printed_m2"], 1.615)
		self.assertEqual(plan["consumed_m2"], 2.033)
		self.assertEqual(plan["waste_m2"], 0.418)
		self.assertEqual(plan["bands"][0]["rotation"], "fixed")

	def test_mixed_rows_save_length(self):
		form = _options({"item_code": "TEST", "width_mm": 500, "height_mm": 350, "qty": 5,
			"side_mm": 5, "lead_mm": 20, "trail_mm": 10, "gap_mm": 5})
		plan = _layout(form, 1070, 1800)

		self.assertEqual(plan["usable_width_mm"], 1060)
		self.assertEqual(plan["length_mm"], 885)
		self.assertEqual([(b["capacity"], b["count"]) for b in plan["bands"]], [(2, 1), (3, 1)])
