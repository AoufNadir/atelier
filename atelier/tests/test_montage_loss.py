"""What a job spends besides its good sheets: make-ready, spoilage, the two ends of a roll, and offset plates."""
import json
import unittest
from unittest.mock import patch

import frappe

from atelier import api, materials, montage, simple, studio, studio_production
from atelier.tests import rollback


class TestMontageLoss(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("montage_loss")
		self.company = api._company()
		self.store = materials.store_for(self.company)
		self.customer = api.save_customer({"customer_name": "Loss QA", "mobile_no": "0555123457", "customer_type": "Individual"})
		self.supplier = simple.save_supplier({"supplier_name": "Loss QA supplier"})
		self.paper = self.buy(materials.add_material("Loss SRA3", "ورقة", family="count", packs={"size": "32×45"}), 10)
		self.cover = self.buy(materials.add_material("Loss SRA3 cover", "ورقة", family="count", packs={"size": "32×45", "gsm": 300}), 20)
		self.offset = studio_production.save_studio_press("Loss offset", "offset", 520, 370, margins={}, pince=0)[-1]["id"]
		self.digital = studio_production.save_studio_press("Loss digital", "digital", 330, 488)[-1]["id"]

	def tearDown(self):
		rollback("montage_loss")
		frappe.local.message_log = []

	def buy(self, code, rate, qty=1000, uom="ورقة"):
		materials.purchase_bill(self.supplier, [{"item_code": code, "qty": qty, "rate": rate, "uom": uom}], paid=0)
		return code

	def flat(self, press=None, method="", faces=1, **more):
		tech = "digital" if press == self.digital else "offset"
		# two copies of the same face are what a work-and-turn sheet carries
		return {"studio": 1, "kind": tech, "item_code": self.paper, "sheet_width": 450, "sheet_height": 320, "runs": 100, "designs": [[90, 50, 200]],
			"pieces": [[0, 100, 100, 90, 50, 0, 0, False], [0, 260, 100, 90, 50, 0, 0, False]], "state": {"method": method, "raqmi": {"faces": faces}},
			"execution": {"mode": "inside", "tech": tech, "press": press or self.offset}, **more}

	def book(self, press=None, cover=True, **more):
		return {"studio": 1, "kind": "booklet", "item_code": self.paper, **({"cover_code": self.cover} if cover else {}), "sheet_width": 320, "sheet_height": 450,
			"book": {"pageWidthMm": 148, "pageHeightMm": 210, "copies": 50, "pageCount": 16, "bleedMm": 0, "binding": "right", "margins": {"left": 4, "right": 4, "top": 4, "bottom": 4}},
			"execution": {"mode": "inside", "tech": "digital" if press == self.digital else "offset", "press": press or self.offset}, **more}

	def need(self, raw):
		return [r["need"] for r in studio.plan(raw, self.company)["stock"]]

	def line(self, layout, qty):
		return {"text": "بطاقات", "qty": qty, "pieces": qty, "unit": "قطعة", "rate": 40, "material": layout["item_code"], "montage": layout}

	def test_a_machine_keeps_its_losses(self):
		save = studio_production.save_studio_press
		row = save("Loss offset", "offset", 520, 370, self.offset, loss=json.dumps({"sheets": 50, "percent": 2, "start": 9}))[-2]
		self.assertEqual(row["loss"], {"sheets": 50, "percent": 2})  # a sheet press has no ends of a roll
		self.assertEqual(save("Loss offset", "offset", 530, 370, self.offset)[-2]["loss"], row["loss"])  # callers that do not know it erase nothing
		self.assertEqual(save("Loss offset", "offset", 520, 370, self.offset, loss={"sheets": 0, "percent": 0})[-2]["loss"], {"sheets": 0, "percent": 0})
		for bad in ({"sheets": -1}, {"sheets": 1.5}, {"percent": 101}, [5]):
			with self.assertRaises(frappe.ValidationError):
				save("Loss offset", "offset", 520, 370, self.offset, loss=json.dumps(bad))

	def test_sheets_spent_for_each_set_of_plates_and_spoiled(self):
		loss = {"sheets": 30, "percent": 2.5}
		for method, faces, press, total in (("", 1, self.offset, 133), ("recto-verso", 2, self.offset, 163), ("bascule", 2, self.offset, 133),
				("double-pince", 2, self.offset, 133), ("recto-verso", 2, self.digital, 133)):
			self.assertEqual(self.need(self.flat(press, method, faces, loss=loss)), [total], method)
		row, = studio.plan(self.flat(loss=loss), self.company)["stock"]
		self.assertEqual(row["loss"], {"good": 100, "setup": 30, "spoil": 3})
		self.assertEqual(self.need(self.flat(loss={})), [100])
		with self.assertRaises(frappe.ValidationError):
			self.need(self.flat(loss={"percent": 200}))

	def test_every_sheet_of_an_offset_booklet_has_its_own_plates(self):
		loss = {"sheets": 10, "percent": 10}  # 16 pages: 3 inner sheets and the cover, 50 copies
		self.assertEqual(self.need(self.book(loss=loss)), [150 + 10 * 2 * 3 + 15, 50 + 10 * 2 + 5])
		self.assertEqual(self.need(self.book(cover=False, loss=loss)), [200 + 10 * 2 * 4 + 20])
		self.assertEqual(self.need(self.book(self.digital, loss=loss)), [150 + 10 + 15, 50 + 10 + 5])
		self.assertEqual(self.need(self.book()), [150, 50])

	def test_a_roll_loses_its_two_ends(self):
		roll = self.buy(materials.add_material("Loss roll", "م²", family="roll", packs={"width": 1, "length": 50, "pack": "لفّة", "pack_qty": 50}), 5000, 1, "لفّة")
		raw = {"studio": 1, "kind": "roll", "item_code": roll, "sheet_width": 1000, "sheet_height": 2000, "runs": 1, "designs": [[900, 2000, 1]], "pieces": [[0, 0, 0, 900, 2000, 0, 0, False]]}
		plan = montage.calculate_montage({**raw, "loss": {"percent": 5, "start": 500, "end": 300}})["plan"]
		self.assertEqual((plan["length_mm"], plan["ends_mm"], plan["stock"][0]["need"]), (2000, 800, 2.9))  # 2 + 0.8 + 5% of 2
		self.assertEqual((plan["prices"][0]["cost"], plan["prices"][0]["lost"]), (290, 90))
		old = montage.calculate_montage(raw)["plan"]
		self.assertEqual((old["stock"][0]["need"], old["prices"][0]["cost"]), (2, 200))
		self.assertNotIn("ends_mm", old)
		long = {**raw, "sheet_height": 49500, "designs": [[900, 49500, 1]], "pieces": [[0, 0, 0, 900, 49500, 0, 0, False]]}
		self.assertEqual(self.need(long), [49.5])
		with self.assertRaises(frappe.ValidationError):  # the ends no longer fit on the roll
			self.need({**long, "loss": {"start": 600}})

	def test_plates_follow_the_faces_and_stay_private(self):
		api.save_offset_profile(self.offset, {"base": 1500, "plates": 4, "item": "", "rate": 900})
		cost = lambda raw: montage.calculate_montage(raw)["plan"]["plate_cost"]
		one = cost(self.flat(loss={}))
		self.assertEqual((one["plates"], one["cost"]), (4, 5100))
		self.assertEqual(cost(self.flat(method="recto-verso", faces=2, loss={}))["cost"], 1500 + 8 * 900)
		self.assertEqual(cost(self.flat(method="bascule", faces=2, loss={}))["plates"], 4)
		self.assertEqual(cost(self.book(loss={}))["plates"], 4 * 2 * 4)
		self.assertIsNone(cost(self.flat()))  # approved before plates were counted
		self.assertIsNone(cost(self.flat(self.digital, loss={})))
		with patch.object(montage, "can_view_cost", return_value=False):
			plan = montage.calculate_montage(self.flat(loss={}))["plan"]
			self.assertFalse({"plate_cost", "prices"} & set(plan))
			self.assertEqual(montage.montage_data()["plates"], {})

	def test_the_order_takes_and_shows_what_the_job_spends(self):
		plate = materials.add_material("Loss plate", "قطعة", family="count")
		materials.stock_count(plate, 20, 900)
		api.save_offset_profile(self.offset, {"base": 1500, "plates": 4, "item": plate})
		raw = self.flat(method="recto-verso", faces=2, loss={"sheets": 25, "percent": 2})
		cost = api.sales_offer_cost([self.line(raw, 200)])
		self.assertEqual(cost["setup_suggestion"], 1500 + 8 * 900)
		self.assertEqual(sum(x["amount"] for x in cost["materials"]), 1520)
		order = simple.quick_order({"customer": self.customer, "lines": [self.line(raw, 200)]})["sales_order"]
		rows = {r["item_code"]: r for r in materials.order_materials(order)["rows"]}
		self.assertEqual((rows[self.paper]["need"], rows[self.paper]["lost"], rows[plate]["need"]), (152, 52, 8))
		doc = frappe.get_doc("Sales Order", order)
		self.assertEqual([r["amount"] for r in studio_production.order_costs(doc)], [1000, 520, 8700])
		old = simple.quick_order({"customer": self.customer, "lines": [self.line(self.flat(method="recto-verso", faces=2), 200)]})["sales_order"]
		self.assertEqual([r["amount"] for r in studio_production.order_costs(frappe.get_doc("Sales Order", old))], [1000])
		self.assertEqual({r["item_code"]: r["need"] for r in materials.order_materials(old)["rows"]}, {self.paper: 100, plate: 4})

	def test_a_supplier_is_paid_for_good_sheets_only(self):
		info = {"mode": "outside", "tech": "offset", "source": "stock", "supplier": self.supplier, "basis": "sheet", "rate": 3}
		plan = studio.plan(self.flat(execution=info, loss={"sheets": 40, "percent": 10}), self.company)
		self.assertEqual((plan["stock"][0]["need"], plan["supplier_fee"]), (150, 300))

	def test_the_advice_counts_the_losses_of_the_press(self):
		studio_production.save_studio_press("Loss offset", "offset", 520, 370, self.offset, loss={"sheets": 40, "percent": 10})
		ask = lambda press: next(r for r in studio_production.recommend_studio_media(self.paper, press, 200, 140, 100)["choices"] if r["code"] == self.paper)
		plain, lossy = ask(self.digital), ask(self.offset)
		self.assertEqual(plain["need"], plain["good"])
		self.assertEqual(lossy["need"], lossy["good"] + 40 + -(-lossy["good"] // 10))
