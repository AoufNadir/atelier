"""Several designs spread over more than one sheet: one job, one line, and each sheet its own number of runs."""
import copy
import json
import unittest

import frappe

from atelier import api, ink, materials, montage, montage_saved, simple, studio, studio_production
from atelier.tests import rollback


class TestMontageForms(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("montage_forms")
		self.company = api._company()
		self.customer = api.save_customer({"customer_name": "Forms QA", "mobile_no": "0555123458", "customer_type": "Individual"})
		self.supplier = simple.save_supplier({"supplier_name": "Forms QA supplier"})
		self.paper = materials.add_material("Forms SRA3", "ورقة", family="count", packs={"size": "32×45"})
		materials.purchase_bill(self.supplier, [{"item_code": self.paper, "qty": 5000, "rate": 10, "uom": "ورقة"}], paid=0)
		self.offset = studio_production.save_studio_press("Forms offset", "offset", 520, 370, margins={}, pince=0)[-1]["id"]
		self.digital = studio_production.save_studio_press("Forms digital", "digital", 330, 488)[-1]["id"]

	def tearDown(self):
		rollback("montage_forms")
		frappe.local.message_log = []

	def job(self, press=None, method="", **more):
		tech = "digital" if press == self.digital else "offset"
		a = lambda d, x, y=60: [d, x, y, 90, 50, 0, 0, False]
		# 2 x 500 of the first design; 1 x 100 of each of the other two
		return {"studio": 1, "kind": tech, "item_code": self.paper, "sheet_width": 450, "sheet_height": 320, "pieces": [], "runs": 600,
			"designs": [[90, 50, 1000], [90, 50, 100], [90, 50, 90]], "forms": [{"pieces": [a(0, 60), a(0, 300)], "runs": 500}, {"pieces": [a(1, 60), a(2, 300)], "runs": 100}],
			"state": {"method": method, "raqmi": {"faces": 2 if method else 1}}, "execution": {"mode": "inside", "tech": tech, "press": press or self.offset}, **more}

	def plan(self, raw):
		return montage.calculate_montage(json.dumps(raw))["plan"]

	def test_all_the_sheets_are_taken_and_each_is_made_ready(self):
		loss = {"sheets": 30, "percent": 2}
		self.assertEqual(self.plan(self.job())["stock"][0]["need"], 600)
		for method, press, setup in (("", self.offset, 60), ("recto-verso", self.offset, 120), ("bascule", self.offset, 60), ("recto-verso", self.digital, 60)):
			row, = self.plan(self.job(press, method, loss=loss))["stock"]
			self.assertEqual((row["need"], row["loss"]), (600 + setup + 12, {"good": 600, "setup": setup, "spoil": 12}), method)

	def test_each_sheet_has_its_own_plates(self):
		plate = materials.add_material("Forms plate", "قطعة", family="count")
		api.save_offset_profile(self.offset, {"base": 1500, "plates": 4, "item": "", "rate": 900})
		self.assertEqual(self.plan(self.job(loss={}))["plate_cost"], {"sets": 2, "plates": 8, "item": "", "rate": 900, "base": 1500, "cost": 8700})
		self.assertEqual(self.plan(self.job(method="recto-verso", loss={}))["plate_cost"]["plates"], 16)
		api.save_offset_profile(self.offset, {"base": 0, "plates": 4, "item": plate})
		raw = self.job(loss={})
		line = {"text": "بطاقات", "qty": 1000, "pieces": 1000, "unit": "قطعة", "rate": 40, "material": self.paper, "montage": raw}
		order = simple.quick_order({"customer": self.customer, "lines": [line]})["sales_order"]
		rows = {r["item_code"]: r["need"] for r in materials.order_materials(order)["rows"]}
		self.assertEqual((rows[self.paper], rows[plate]), (600, 8))

	def test_the_quantity_is_met_by_all_the_sheets_together(self):
		both = self.job()
		both["designs"][1][2] = 600  # 500 on the first sheet, 100 on the second
		both["forms"][0]["pieces"][1][0] = 1
		both["designs"][0][2] = 500
		self.assertEqual(self.plan(both)["stock"][0]["need"], 600)
		both["designs"][1][2] = 601
		with self.assertRaises(frappe.ValidationError):
			self.plan(both)
		both["shortfall"] = 0.01
		self.assertEqual(self.plan(both)["stock"][0]["need"], 600)

	def test_a_bad_sheet_is_refused(self):
		def bad(change):
			raw = copy.deepcopy(self.job())
			change(raw)
			with self.assertRaises(frappe.ValidationError):
				self.plan(raw)

		bad(lambda r: r.update(runs=599))
		bad(lambda r: r.update(pieces=r["forms"][0]["pieces"]))
		bad(lambda r: r.update(forms=r["forms"][:1], runs=500))
		bad(lambda r: r.update(forms=None))
		bad(lambda r: r.update(forms={}))
		bad(lambda r: r["forms"].append({"pieces": [], "runs": 1}))
		bad(lambda r: r["forms"][1].update(runs=99.5))
		bad(lambda r: r["forms"][1].update(runs=-100))
		bad(lambda r: r["forms"][1].update(kind="roll"))
		bad(lambda r: r["forms"][1]["pieces"][0].__setitem__(1, 299))  # two pieces on one another
		bad(lambda r: r["forms"][1]["pieces"][0].__setitem__(1, 400))  # out of the sheet
		bad(lambda r: r["forms"][1]["pieces"][0].__setitem__(0, 2))  # one design is on no sheet
		bad(lambda r: r.update(kind="roll"))
		bad(lambda r: r.update(kind="booklet"))

	def test_list_ink_and_supplier_count_every_sheet(self):
		plan = studio.plan(self.job(self.digital, loss={"sheets": 5}), self.company)
		self.assertAlmostEqual(ink.printed_area(plan), 1200 * 0.09 * 0.05)
		info = montage_saved._plan_info(plan)
		self.assertEqual({k: info[k] for k in ("forms", "per", "use", "want", "got", "designs", "waste")}, {"forms": 2, "per": 0, "use": 610, "want": 1190, "got": 1200, "designs": 3, "waste": 93.8})
		out = studio.plan(self.job(item_code="", execution={"mode": "outside", "tech": "offset", "source": "supplier", "supplier": self.supplier, "basis": "sheet", "rate": 3, "media_width": 450, "media_height": 320}), self.company)
		self.assertEqual(out["supplier_fee"], 1800)
