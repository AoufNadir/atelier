"""أمثلة المطبعة: كل رقم محسوب يدويًا، من الحاسبة حتى الطلب وبطاقة التكلفة."""
import unittest

import frappe
from frappe.utils import nowdate

from atelier import api, calculator, costing
from atelier.materials import store_for


def line(description, qty, rate, cost_type="Autre", source="manual", **kw):
	return dict(description=description, qty=qty, rate=rate, cost_type=cost_type, source=source, **kw)


class TestCalculatorExamples(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("calc_examples")
		self.addCleanup(lambda: frappe.db.rollback(save_point="calc_examples"))
		costing._store_archive(costing._storage(), [costing._empty()])
		group = frappe.db.get_value("Item Group", {"is_group": 0})
		self.area_uom = "Square Meter"
		if not frappe.db.exists("UOM", self.area_uom):
			frappe.get_doc(dict(doctype="UOM", uom_name=self.area_uom)).insert()

		def item(code, uom, stock):
			return frappe.get_doc(dict(doctype="Item", item_code=code, item_name=code, item_group=group,
				stock_uom=uom, is_stock_item=stock, is_sales_item=0 if stock else 1)).insert().name

		self.banner = item("مثال لافتة باش", self.area_uom, 0)
		self.cards = item("مثال بطاقات زيارة", "Nos", 0)
		self.vinyl = item("مثال باش 440", self.area_uom, 1)
		entry = frappe.get_doc(dict(doctype="Stock Entry", stock_entry_type="Material Receipt", company=api._company(),
			items=[dict(item_code=self.vinyl, qty=100, basic_rate=420, t_warehouse=store_for(api._company()))]))
		entry.insert()
		entry.submit()
		# طابعة 1,200,000 دج تعمل 4 ساعات × 24 يومًا، وكراء 40,000
		doc = costing._empty()
		doc.update(rev=costing._load()["rev"], places=[dict(id="p1", name="طابعة اللفّة", price=1200000,
			bought=nowdate()[:7], perDay=4, fund=None, buys=[])], costs=[dict(id="c1", name="الكراء", amount=40000,
			to="all", freq="m", every=1, cat="k1", account="")])
		saved = costing.save(doc)
		# a machine gives no hour price to jobs before the manager approves the proposed one
		self.assertEqual(costing.place_rates(), [])
		costing.approve(saved, {"p1": costing._result(saved)["next"]["places"]["p1"]["rate"]})

	def machine(self, minutes):
		rate = round(costing.place_rates()[0]["rate"], 2)
		return line("طابعة اللفّة", minutes / 60, rate, "Machine", "place", place="p1", min=minutes)

	def draft(self, item, qty, lines, width=0, height=0, waste=5):
		return dict(item_code=item, title="مثال", qty=qty, width=width, height=height, waste_percent=waste,
			margins={"Individual": 40, "Company": 30}, lines=lines)

	def preview(self, draft):
		return calculator.pricing_preview(frappe.as_json(draft))

	def test_hour_of_the_printer(self):
		# 20,000 ثمن + 10,000 صندوق + 40,000 كراء = 70,000 على 96 ساعة
		self.assertAlmostEqual(costing.place_rates()[0]["rate"], 70000 / 96, places=2)
		rates = calculator.calc_data()
		self.assertEqual(rates["places"][0]["name"], "طابعة اللفّة")
		self.assertEqual(next(m for m in rates["materials"] if m.item_code == self.vinyl).rate, 420)

	def test_banner_for_final_and_subcontract_client(self):
		# لافتتان 3×1 م: باش 6×420×1.05 = 2,646 · 25 دقيقة × 729.17 = 303.82 · حلقات 300
		draft = self.draft(self.banner, 2, [line("باش", 6, 420, "Matière", "stock", item=self.vinyl),
			self.machine(25), line("حلقات وتثبيت", 1, 300)], 3, 1)
		out = self.preview(draft)
		self.assertEqual(out["cost"], 3249.82)
		self.assertEqual(out["units"], 6)
		self.assertEqual(out["tiers"]["Individual"]["unit"], 902.73)
		self.assertEqual(out["tiers"]["Individual"]["total"], 5416.38)
		self.assertEqual(out["tiers"]["Company"]["unit"], 773.77)
		self.assertEqual(out["tiers"]["Company"]["total"], 4642.62)
		self.assertFalse(out["materialsOnly"])

	def test_work_done_outside_is_not_wasted_or_timed(self):
		# 500 بطاقة عند ورشة خارجية: 500×4 = 2,000 + نقل 200 + تصميم 500، والتلف لا يمسها
		draft = self.draft(self.cards, 500, [line("طباعة أوفست — مطبعة النور", 500, 4, "Sous-traitance"),
			line("نقل", 1, 200), line("تصميم", 1, 500, "Main d'œuvre")])
		out = self.preview(draft)
		self.assertEqual(out["cost"], 2700)
		self.assertEqual(out["tiers"]["Individual"], dict(unit=9.0, total=4500.0, target=40.0, profit=1800.0))
		self.assertEqual(out["tiers"]["Company"]["unit"], 7.72)
		self.assertEqual(out["tiers"]["Company"]["total"], 3860.0)

	def test_saved_calculation_keeps_the_machine_time(self):
		saved = calculator.save_calc(frappe.as_json(dict(self.draft(self.cards, 100, [self.machine(25)]), client="Company")))
		self.assertEqual(calculator.get_calc(saved["id"])["data"]["client"], "Company")
		kept = calculator.get_calc(saved["id"])["data"]["lines"][0]
		self.assertEqual((kept["place"], kept["min"], kept["source"]), ("p1", 25, "place"))
		self.assertAlmostEqual(kept["qty"] * kept["rate"], 303.82, places=2)

	def check_order(self, draft, kind):
		price = self.preview(draft)
		tier = price["tiers"][kind]
		order = calculator.calc_order(frappe.as_json(draft), rate=tier["unit"])
		so = frappe.get_doc("Sales Order", order)
		self.assertAlmostEqual(so.net_total, tier["total"], places=1)
		card = frappe.get_doc("Cost Estimate", {"sales_order": order})
		self.assertAlmostEqual(card.total_cost, price["cost"], places=1)
		self.assertEqual(card.missing_count, 0)
		return so, card

	def test_order_and_card_show_the_same_numbers(self):
		draft = self.draft(self.banner, 2, [line("باش", 6, 420, "Matière", "stock", item=self.vinyl),
			self.machine(25), line("تركيب خارجي", 1, 1500, "Sous-traitance")], 3, 1)
		so, card = self.check_order(draft, "Individual")
		self.assertEqual(so.items[0].qty, 6)
		texts = {l.description: (l.cost_type, l.qty, l.amount) for l in card.lines}
		self.assertEqual(texts["طابعة اللفّة · 25 دقيقة"][1], 1)
		self.assertAlmostEqual(texts["طابعة اللفّة · 25 دقيقة"][2], 303.82, places=2)
		self.assertEqual(texts["تركيب خارجي"][0], "Sous-traitance")

	def test_order_for_a_count_service(self):
		draft = self.draft(self.cards, 500, [line("طباعة خارجية", 500, 4, "Sous-traitance"), self.machine(7)])
		self.check_order(draft, "Company")

	def test_small_area_keeps_its_price(self):
		# 3 قطع 10×15 سم = 0.045 م²
		draft = self.draft(self.banner, 3, [line("باش", 0.045, 420, "Matière", "stock", item=self.vinyl),
			line("قص", 1, 100)], 0.1, 0.15)
		self.check_order(draft, "Individual")

	def test_missing_values_never_become_a_price(self):
		for bad in ([line("سطر بلا سعر", 1, "")], [line("بلا كمية", 0, 50)]):
			self.assertIn("missing", self.preview(self.draft(self.cards, 1, bad)))
		with self.assertRaises(frappe.ValidationError):
			calculator.calc_order(frappe.as_json(self.draft(self.cards, 1, [line("بلا سعر", 1, "")])), rate=10)
