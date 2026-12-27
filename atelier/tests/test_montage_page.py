"""What the montage page starts from: machines, print methods, ready jobs and materials, all owned by the workshop."""
import json
import unittest

import frappe

from atelier import api, materials, montage, simple, studio, studio_production
from atelier.tests import rollback


class TestMontagePage(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("montage_page")
		self.company = api._company()
		self.store = materials.store_for(self.company)

	def tearDown(self):
		rollback("montage_page")

	def paper(self, name, size, unit="ورقة", **packs):
		return materials.add_material(name, unit, family="count", packs={"size": size, **packs})

	def test_a_machine_keeps_what_it_cannot_print_on(self):
		margins = {"top": 5, "bottom": 5, "right": 4, "left": 4}
		press = studio_production.save_studio_press("Montage offset", "offset", 520, 370, margins=json.dumps(margins), pince=11, main=1)[-1]
		self.assertEqual((press["margins"], press["pince"], press["main"]), (margins, 11, 1))
		# callers that only know the size do not erase the rest, and the order of the list stays
		other = studio_production.save_studio_press("Montage digital", "digital", 330, 488, margins=margins, pince=9)[-1]
		self.assertNotIn("pince", other)
		rows = studio_production.save_studio_press("Montage offset 2", "offset", 530, 370, press["id"])
		self.assertEqual(rows[-2], {**press, "name": "Montage offset 2", "width_mm": 530})
		with self.assertRaises(frappe.ValidationError):
			studio_production.save_studio_press("Montage offset", "offset", 520, 370, press["id"], margins={"top": 5000})

	def test_a_press_keeps_its_gripped_edge_and_colour_bar(self):
		save = studio_production.save_studio_press
		press = save("Montage grip", "offset", 520, 370, pince=11, bar=6, grip="short")[-1]
		self.assertEqual((press["grip"], press["bar"], press["pince"]), ("short", 6, 11))
		kept = save("Montage grip 2", "offset", 520, 370, press["id"])[-1]
		self.assertEqual((kept["grip"], kept["bar"]), ("short", 6))
		self.assertNotIn("bar", save("Montage digital grip", "digital", 330, 488, bar=6, grip="short")[-1])
		with self.assertRaises(frappe.ValidationError):
			save("Montage grip", "offset", 520, 370, press["id"], grip="left")

	def test_a_sheet_turned_on_the_press_is_measured_by_its_other_edge(self):
		press = {"kind": "offset", "width_mm": 520, "height_mm": 370}
		self.assertTrue(studio_production.accepts(press, 370, 520))
		self.assertTrue(studio_production.accepts(press, 370, 520, "long"))
		self.assertFalse(studio_production.accepts(press, 370, 520, "short"))  # 520 is too long behind the grippers
		self.assertTrue(studio_production.accepts(press, 320, 370, "short"))
		self.assertTrue(studio_production.accepts({**press, "grip": "short"}, 370, 520, "short"))
		self.assertFalse(studio_production.accepts({**press, "grip": "short"}, 370, 520, "long"))

	def test_a_paper_keeps_the_direction_of_its_grain(self):
		code = self.paper("QA montage grain", "A3", gsm=350, grain="short")
		read = lambda: studio.catalog(self.company, [code])[code]["grain"]
		self.assertEqual(read(), "short")
		self.assertEqual(materials.material_cfg(json.dumps({"grain": "sideways"}))["grain"], "")

	def test_the_roll_machine_keeps_its_margins_too(self):
		before = montage._machine(self.company)
		rows = studio_production.save_studio_press("Montage roll", "roll", 3200, press_id="roll", margins={"top": 20, "bottom": 20, "right": 15, "left": 15})
		self.assertEqual(rows[0]["margins"]["left"], 15)
		montage.save_montage_machine("Montage roll", 3100)
		self.assertEqual(montage._machine(self.company), {**before, "name": "Montage roll", "width_mm": 3100, "margins": rows[0]["margins"]})
		self.assertEqual(rows[0]["id"], "roll")
		self.assertNotIn("id", montage._machine(self.company))

	def test_one_usual_machine_per_technique_and_a_stopped_one_comes_back(self):
		save = studio_production.save_studio_press
		first = save("Montage A", "digital", 330, 488, main=1)[-1]["id"]
		second = save("Montage B", "digital", 330, 488, main=1)[-1]["id"]
		mains = [p["id"] for p in studio_production.presses(self.company) if p["kind"] == "digital" and p.get("main")]
		self.assertEqual(mains, [second])
		row = lambda: next(p for p in studio_production.presses(self.company) if p["id"] == second)
		studio_production.manage_studio_option("archive", press_id=second)
		self.assertTrue(row()["archived"])
		self.assertFalse(row().get("main"))
		studio_production.manage_studio_option("restore", press_id=second)
		self.assertNotIn("archived", row())
		self.assertTrue(first)

	def test_methods_and_ready_jobs_belong_to_the_workshop(self):
		rows = simple.save_list("print_methods", json.dumps([{"name": "بطاقات", "engine": "sheet", "unit": "قطعة", "bleed": 2, "gap": 0},
			{"name": "لافتات", "engine": "roll", "press": "roll", "unit": "م²", "bleed": ""}], ensure_ascii=False))
		self.assertEqual((rows[0]["bleed"], rows[0]["gap"]), (2, 0))
		self.assertNotIn("bleed", rows[1])
		# the line picker does not know these two values: its save keeps them
		rows = simple.save_list_item("print_methods", "بطاقات", json.dumps({"name": "بطاقات زيارة", "engine": "sheet", "press": "", "unit": "قطعة"}, ensure_ascii=False))
		self.assertEqual((rows[0]["name"], rows[0]["bleed"], rows[0]["gap"]), ("بطاقات زيارة", 2, 0))
		job = {"name": "بطاقة", "engine": "sheet", "way": "بطاقات زيارة", "width": 90, "height": 50, "qty": 0, "faces": 2, "pages": 9}
		saved = simple.save_list("montage_jobs", json.dumps([job, {**job, "name": "كتيّب", "engine": "book"}], ensure_ascii=False))
		self.assertEqual(saved[0], {"name": "بطاقة", "engine": "sheet", "way": "بطاقات زيارة", "width": 90, "height": 50, "qty": 1, "faces": 2})
		self.assertEqual(saved[1]["pages"], 9)
		simple.save_list_item("print_methods", "بطاقات زيارة", json.dumps({"name": "Cartes"}))
		self.assertEqual({x["way"] for x in simple.lists()["montage_jobs"]}, {"Cartes"})

	def test_a_paper_the_studio_cannot_use_says_why(self):
		good = self.paper("QA montage SRA3+", "A3+", gsm=350)
		none = self.paper("QA montage no size", "", gsm=250)
		odd = self.paper("QA montage odd size", "grand", gsm=250)
		loose = self.paper("QA montage loose", "SRA3", unit="م²", gsm=300)
		frappe.db.set_value("UOM", "م²", "must_be_whole_number", 0)
		tool = materials.add_material("QA montage cutter", "قطعة", family="count")
		data = montage.montage_data()
		self.assertEqual(next((m["width_mm"], m["height_mm"]) for m in data["media"] if m["item_code"] == good), (329, 483))
		why = {h["item_code"]: h["why"] for h in data["hidden"]}
		self.assertIn("بلا مقاس", why[none])
		self.assertIn("grand", why[odd])
		self.assertIn("م²", why[loose])
		self.assertFalse({good, tool} & set(why))

	def test_prices_come_in_one_query_and_match_the_plan(self):
		data = montage.montage_data()
		for m in data["media"]:
			last = montage._purchase(m["item_code"], self.company)
			self.assertEqual(m.get("rate"), frappe.utils.flt(last.rate) if last else None)

	def test_a_stated_shortfall_is_the_only_one_accepted(self):
		raw = {"kind": "digital", "designs": [[90, 50, 100]], "runs": 1, "state": {},
			"pieces": [[0, 90 * (i % 10), 50 * (i // 10), 90, 50, 0, 0, False] for i in range(98)]}
		with self.assertRaises(frappe.ValidationError):
			studio._geometry(raw, 1000, 600)
		self.assertEqual(studio._geometry({**raw, "shortfall": 0.02}, 1000, 600)[0], (90, 50, 100))
		with self.assertRaises(frappe.ValidationError):
			studio._geometry({**raw, "shortfall": 0.01}, 1000, 600)
		with self.assertRaises(frappe.ValidationError):
			studio._geometry({**raw, "shortfall": 0.5}, 1000, 600)
