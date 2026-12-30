"""The work sheet of an order: how to make it, for the workshop, and never what it is sold at. Every test is rolled back."""
import json
import unittest

import frappe

from atelier import api, materials, simple, studio_production, work_sheet
from atelier.tests import rollback


class TestWorkSheet(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("work_sheet")
		self.company = api._company()
		self.customer = api.save_customer({"customer_name": "Sheet QA", "mobile_no": "0555123459", "customer_type": "Individual"})
		self.paper = materials.add_material("Sheet SRA3", "ورقة", family="count", packs={"size": "32×45"})
		self.offset = studio_production.save_studio_press("Sheet offset", "offset", 520, 370, margins={}, pince=0)[-1]["id"]

	def tearDown(self):
		frappe.form_dict.pop("lang", None)
		rollback("work_sheet")
		frappe.local.message_log = []

	def job(self, **more):
		a = lambda d, x, y=60: [d, x, y, 90, 50, 0, 0, False]
		return {"studio": 1, "kind": "offset", "item_code": self.paper, "sheet_width": 450, "sheet_height": 320, "runs": 100, "designs": [[90, 50, 200], [90, 50, 100]], "sum_designs": 1,
			"pieces": [a(0, 60), a(0, 150), a(1, 300)], "loss": {"sheets": 30, "percent": 2}, "state": {"method": "recto-verso", "raqmi": {"faces": 2}, "stickers": [{"name": "أزرق <b>"}, {}]},
			"execution": {"mode": "inside", "tech": "offset", "press": self.offset}, **more}

	def order(self, *lines, **more):
		return simple.quick_order({"customer": self.customer, "subject": "Cartes QA", "lines": list(lines), **more})["sales_order"]

	def sold(self, qty, montage, **more):
		return {"text": "بطاقات", "qty": qty, "pieces": qty, "unit": "قطعة", "rate": 7331, "material": self.paper, "montage": montage, **more}

	def html(self, order, lang="ar"):
		return work_sheet.work_sheet(order, lang).get_data(as_text=True)

	def settings(self, order, lang="ar", line=0):
		return dict(work_sheet._lines(frappe.get_doc("Sales Order", order), lang)[line].plan.settings)

	def test_it_says_how_to_make_the_job_and_no_price(self):
		so = self.order(self.sold(300, self.job()), description="انتبه إلى اللون")
		for lang in ("ar", "fr"):
			html = self.html(so, lang)
			for text in ("Sheet QA", "Sheet offset", "Sheet SRA3", "أزرق &lt;b&gt;", "انتبه إلى اللون", "<svg", "90 × 50 mm"):
				self.assertIn(text, html, lang)
			for text in ("7,331", "7\u202f331", "2,199,300", "دج", " DA", "0555123459"):
				self.assertNotIn(text, html, lang)
		plain = {k: frappe.utils.strip_html(v) for k, v in self.settings(so).items()}
		self.assertEqual(plain["عدد الأوراق"], "100 + 60 ضبط + 2 تالف")
		self.assertEqual((plain["في الورقة"], plain["الطباعة"], plain["القص"]), ("3", "وجهان، اقلب على الضلع القصير", "قصّة واحدة بين القطع المتلاصقة"))
		first, second = work_sheet._lines(frappe.get_doc("Sales Order", so), "fr")[0].plan.designs
		self.assertEqual((first.poses, first.qty, second.name, second.poses), (2, 200, "Modèle 2", 1))

	def test_a_plan_that_no_longer_fits_the_line_is_not_printed(self):
		so = self.order(self.sold(300, self.job()))
		frappe.db.set_value("Sales Order Item", {"parent": so}, "qty", 400)
		self.assertIsNone(work_sheet._lines(frappe.get_doc("Sales Order", so), "ar")[0].plan)
		self.assertNotIn("<svg", self.html(so))

	def test_several_sheets_and_several_lines(self):
		pieces = self.job()["pieces"]
		forms = self.job(pieces=[], forms=[{"pieces": pieces[:2], "runs": 100}, {"pieces": pieces[2:], "runs": 100}], runs=200)
		so = self.order(self.sold(300, forms), {"text": "Flyers", "qty": 50, "unit": "قطعة", "rate": 7331})
		plan = work_sheet._lines(frappe.get_doc("Sales Order", so), "ar")[0].plan
		self.assertEqual(([d.poses for d in plan.designs], len(plan.drawings), plan.several), (["1", "2"], 2, True))
		html = self.html(so)
		self.assertIn("Flyers", html)
		self.assertEqual(html.count("<svg"), 2)
		self.assertNotIn("7,331", html)

	def test_many_designs_are_told_as_groups(self):
		pieces = [[i, 10 + (i % 10) * 40, 10 + (i // 10) * 60, 40, 60, 0, 0, False] for i in range(30)]
		so = self.order(self.sold(3000, self.job(pieces=pieces, designs=[[40, 60, 100]] * 30, state={"method": "", "raqmi": {"faces": 1}})))
		plan = work_sheet._lines(frappe.get_doc("Sales Order", so), "ar")[0].plan
		self.assertEqual(plan.designs, [])
		self.assertIn("30 تصميمًا", plan.text)
		self.assertIn(">30<", plan.drawings[0].svg)

	def test_a_booklet_and_a_roll(self):
		cover = materials.add_material("Sheet cover", "ورقة", family="count", packs={"size": "32×45", "gsm": 300})
		book = {"studio": 1, "kind": "booklet", "item_code": self.paper, "cover_code": cover, "sheet_width": 320, "sheet_height": 450, "execution": {"mode": "inside", "tech": "offset", "press": self.offset},
			"book": {"pageWidthMm": 148, "pageHeightMm": 210, "copies": 50, "pageCount": 16, "bleedMm": 0, "binding": "right", "margins": {"left": 4, "right": 4, "top": 4, "bottom": 4}}}
		rows = {k: frappe.utils.strip_html(v) for k, v in self.settings(self.order(self.sold(50, book))).items()}
		self.assertEqual((rows["الصفحات"], rows["التجليد"], rows["Sheet SRA3"], rows["Sheet cover"]), ("16", "من اليمين", "150 ورقة", "50 ورقة"))
		roll = materials.add_material("Sheet roll", "م²", family="roll", packs={"width": 1.0, "length": 50})
		raw = {"studio": 1, "kind": "roll", "item_code": roll, "sheet_width": 1000, "sheet_height": 2000, "runs": 1, "designs": [[900, 1000, 2]], "pieces": [[0, 0, 0, 900, 1000, 0, 0, False], [0, 0, 1000, 900, 1000, 0, 0, False]]}
		so = self.order({"text": "Bâche", "qty": 2, "pieces": 2, "width": 0.9, "height": 1, "unit": "م²", "rate": 7331, "material": roll, "montage": raw})
		plan = work_sheet._lines(frappe.get_doc("Sales Order", so), "ar")[0].plan
		self.assertEqual(frappe.utils.strip_html(dict(plan.settings)["طول السحب"]), "2 م")
		self.assertEqual(plan.drawings[0].note, "يظهر أول 1.15 م من 2 م")

	def test_the_tasks_of_the_order_come_before_the_usual_steps(self):
		so = frappe.get_doc("Sales Order", self.order(self.sold(300, self.job())))
		self.assertEqual([s.text for s in work_sheet.steps_of(so, "fr")], simple.doc_settings()["steps"]["fr"])
		settings = simple.doc_settings()
		simple.save_doc_settings(json.dumps({**settings, "steps": {"ar": [" كوي ", ""], "fr": []}}))
		self.assertEqual(([s.text for s in work_sheet.steps_of(so, "ar")], work_sheet.steps_of(so, "fr")), (["كوي"], []))
		simple.save_doc_settings(json.dumps({k: v for k, v in settings.items() if k != "steps"}))  # a caller that does not know them erases nothing
		self.assertEqual(simple.doc_settings()["steps"], {"ar": ["كوي"], "fr": []})
		so.atelier_checklist = json.dumps([{"text": "تأكيد الألوان", "done": 1}])
		self.assertEqual(work_sheet.steps_of(so, "ar"), [{"text": "تأكيد الألوان", "done": 1}])

	def test_the_gripped_edge_is_drawn(self):
		self.assertEqual(work_sheet._held(self.job()), (12, "bottom"))
		self.assertEqual(work_sheet._held(self.job(sheet_width=320, sheet_height=450)), (12, "right"))
		self.assertEqual(work_sheet._held(self.job(execution={"tech": "digital"})), (0, ""))
		self.assertEqual(work_sheet._held(self.job(state={"raqmi": {"grip": "short", "pn": 9}}, sheet_width=320, sheet_height=450)), (9, "bottom"))
