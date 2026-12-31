"""Units say what a line is about; print methods say how it is printed. Both lists belong to the workshop."""
import json
import unittest

import frappe
from frappe.defaults import _clear_cache

from atelier import api, labour, offers, simple


class TestOrderLineLists(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("line_lists")
		self.addCleanup(self.rollback)
		self.customer = frappe.db.get_value("Customer", {"disabled": 0}, "name") or api._save_customer(
			{"customer_name": "عميل اختبار البنود", "customer_type": "Individual", "relation": "final"})

	def rollback(self):
		frappe.db.rollback(save_point="line_lists")
		_clear_cache("__default")  # the lists are read through the defaults cache

	def order(self, *lines):
		name = simple.quick_order({"customer": self.customer, "lines": list(lines)})["sales_order"]
		return frappe.get_doc("Sales Order", name)

	def test_old_units_get_a_kind_and_nothing_is_lost(self):
		old = [{"name": "قطعة", "calc": "count", "whole": 1}, {"name": "م²", "calc": "area", "scale": "m"}, {"name": "خدمة", "calc": "count"}]
		frappe.db.set_default("atelier_units", json.dumps(old, ensure_ascii=False))
		frappe.db.set_default("atelier_unit_kinds", None)
		simple.add_design_units()
		rows = {u["name"]: u for u in simple.units()}
		self.assertEqual(list(rows)[:3], ["قطعة", "م²", "خدمة"])
		self.assertEqual([rows[n]["kind"] for n in list(rows)[:3]], ["print", "print", "other"])
		self.assertEqual((rows["ساعة"]["kind"], rows["ساعة"]["hour"], rows["ساعة"]["calc"]), ("design", 1, "count"))
		self.assertEqual((rows["تصميم كامل"]["kind"], rows["تصميم كامل"]["hour"]), ("design", 0))
		# deleted by the workshop: a later migrate does not bring it back
		simple.delete_list_item("units", "تصميم كامل")
		simple.add_design_units()
		self.assertNotIn("تصميم كامل", [u["name"] for u in simple.units()])

	def test_unit_kind_and_hours_are_kept(self):
		simple.save_list_item("units", "", json.dumps({"name": "ساعة تركيب", "calc": "count", "hour": 1, "kind": "other"}))
		simple.save_list_item("units", "", json.dumps({"name": "ساعة بلا وقت", "calc": "count", "hour": 0, "kind": "print"}))
		# a window opened before the update sends no kind
		simple.save_units(json.dumps([{k: u[k] for k in ("name", "calc", "scale", "whole")} for u in simple.units()]))
		rows = {u["name"]: u for u in simple.units()}
		self.assertEqual((rows["ساعة تركيب"]["kind"], rows["ساعة تركيب"]["hour"]), ("other", 1))
		self.assertEqual((rows["ساعة بلا وقت"]["kind"], rows["ساعة بلا وقت"]["hour"]), ("print", 0))

	def test_print_methods_add_edit_delete(self):
		self.assertIn({"id": "roll", "kind": "roll"}, [{k: p[k] for k in ("id", "kind")} for p in simple.print_presses()])
		simple.save_list_item("print_methods", "", json.dumps({"name": "سيريغرافي", "engine": "sheet", "press": "roll", "unit": "قطعة"}))
		row = next(x for x in simple.lists()["print_methods"] if x["name"] == "سيريغرافي")
		self.assertEqual(row["press"], "")  # a roll machine does not print sheets
		doc = self.order({"text": "أكياس", "unit": "قطعة", "qty": 10, "rate": 20, "way": "سيريغرافي"})
		self.assertEqual(simple._card_lines(doc)[0]["way"], "سيريغرافي")
		simple.save_list_item("print_methods", "سيريغرافي", json.dumps({"name": "شاشة حريرية", "engine": "none"}))
		doc.reload()
		self.assertEqual(doc.items[0].atelier_way, "شاشة حريرية")
		simple.delete_list_item("print_methods", "شاشة حريرية")
		doc.reload()
		self.assertEqual(doc.items[0].atelier_way, "شاشة حريرية")
		with self.assertRaises(frappe.ValidationError):
			simple.save_list("print_methods", "[]")

	def test_way_reaches_edit_invoice_and_offer(self):
		doc = self.order({"text": "بطاقات", "unit": "قطعة", "qty": 10, "rate": 20, "way": "أوفست", "service": "print"})
		row = simple._card_lines(doc)[0]
		simple.update_lines(doc.name, json.dumps([{**row, "way": "رقمي على ورق"}]), simple.card(doc.name)["lines_revision"])
		doc.reload()
		self.assertEqual(doc.items[0].atelier_way, "رقمي على ورق")
		from erpnext.selling.doctype.sales_order.sales_order import make_sales_invoice
		self.assertEqual(make_sales_invoice(doc.name).items[0].atelier_way, "رقمي على ورق")
		offer = offers.save_sales_offer(json.dumps({"customer": self.customer, "lines": [
			{"text": "فلاير", "unit": "قطعة", "qty": 5, "rate": 30, "way": "أوفست", "service": "print", "outside": True}]}))
		self.assertEqual([offer["lines"][0][k] for k in ("way", "service", "outside")], ["أوفست", "print", True])
		order = frappe.get_doc("Sales Order", offers.convert_sales_offer(offer["name"], offer["modified"]))
		line = simple._card_lines(order)[0]
		self.assertEqual([line[k] for k in ("way", "service", "outside")], ["أوفست", "print", True])

	def test_editing_who_does_it_keeps_recorded_time(self):
		doc = self.order({"text": "تصميم شعار", "unit": "تصميم كامل", "qty": 1, "rate": 3000, "service": "design", "designMinutes": 80})
		rec = labour.record(doc.name)
		rec["items"][0]["seconds"] = 600
		labour.save(doc.name, rec)
		row = simple._card_lines(doc)[0]
		self.assertEqual(row["minutes"], 80)
		simple.update_lines(doc.name, json.dumps([{**row, "outside": True}]), simple.card(doc.name)["lines_revision"])
		entry = labour.record(doc.name)["items"][0]
		self.assertEqual((entry["service"], entry["outside"], entry["minutes"], entry["seconds"]), ("design", True, 80, 600))

	def test_editing_an_old_order_states_nothing_new(self):
		doc = self.order({"text": "عمل قديم", "unit": "قطعة", "qty": 1, "rate": 100})
		row = simple._card_lines(doc)[0]
		self.assertIsNone(row["service"])
		simple.update_lines(doc.name, json.dumps([{**row, "rate": 120}]), simple.card(doc.name)["lines_revision"])
		self.assertEqual(labour.record(doc.name)["items"], [])

	def outside_line(self, **more):
		return {"text": "لوحة مضيئة", "unit": "قطعة", "qty": 1, "rate": 48000, "service": "other", "outside": True, "supplier": "مورد لوحات", **more}

	def as_seller(self):
		"""The same user without the manager's cost access."""
		from unittest.mock import patch
		return patch("atelier.simple.cost_admin", return_value=False)

	def test_supplier_and_his_cost_are_kept_with_the_line(self):
		with self.as_seller():
			doc = self.order(self.outside_line(pay=1))
			self.assertNotIn("pay", simple._card_lines(doc)[0])
		row = simple._card_lines(doc)[0]
		self.assertEqual((row["supplier"], row["pay"]), ("مورد لوحات", 0))  # a seller names him, the cost waits for the manager
		simple.update_lines(doc.name, json.dumps([{**row, "supplier": " مورد  ثانٍ ", "pay": 35000}]), simple.card(doc.name)["lines_revision"])
		row = simple._card_lines(doc)[0]
		self.assertEqual((row["supplier"], row["pay"]), ("مورد ثانٍ", 35000))
		with self.as_seller():
			shown = simple._card_lines(doc)[0]
			simple.update_lines(doc.name, json.dumps([{**shown, "rate": 50000, "pay": 5}]), simple.card(doc.name)["lines_revision"])
		self.assertEqual(simple._card_lines(doc)[0]["pay"], 35000)
		copy = frappe.get_doc("Sales Order", simple.copy_card(doc.name))
		self.assertEqual([simple._card_lines(copy)[0][k] for k in ("supplier", "pay")], ["مورد ثانٍ", 35000])
		row = simple._card_lines(doc)[0]
		simple.update_lines(doc.name, json.dumps([{**row, "outside": False, "pay": 0}]), simple.card(doc.name)["lines_revision"])
		entry = labour.record(doc.name)["items"][0]
		self.assertEqual((entry["outside"], entry["supplier"], entry["other"]), (False, "", 0))

	def test_supplier_cost_in_an_offer_reaches_the_order(self):
		offer = offers.save_sales_offer(json.dumps({"customer": self.customer, "lines": [self.outside_line(pay=35000)]}))
		self.assertEqual((offer["lines"][0]["supplier"], offer["lines"][0]["pay"]), ("مورد لوحات", 35000))
		with self.as_seller():
			seen = offers.get_sales_offer(offer["name"])
			self.assertNotIn("pay", seen["lines"][0])
			seen = offers.save_sales_offer(json.dumps({"customer": self.customer, "lines": [{**seen["lines"][0], "rate": 49000}]}), seen["name"], seen["modified"])
			order = offers.convert_sales_offer(seen["name"], seen["modified"])
		line = simple._card_lines(frappe.get_doc("Sales Order", order))[0]
		self.assertEqual((line["supplier"], line["pay"]), ("مورد لوحات", 35000))

	def test_supplier_invoice_replaces_the_expected_cost(self):
		from atelier import materials
		supplier = frappe.get_doc({"doctype": "Supplier", "supplier_name": "مورد لوحات", "supplier_group": frappe.db.get_value("Supplier Group", {}, "name")}).insert().name
		doc = self.order(self.outside_line(), self.outside_line(text="تركيب", rate=5000, supplier="مورد آخر"))
		rows = simple._card_lines(doc)
		simple.update_lines(doc.name, json.dumps([{**rows[0], "pay": 35000}, {**rows[1], "pay": 2000}]), simple.card(doc.name)["lines_revision"])
		self.assertEqual(materials.order_profits(names=[doc.name])[0]["cost"], 37000)
		self.assertTrue(materials.mark_outsourced(doc.name)["known"])
		simple.create_supplier_invoice(supplier, "لوحة", 36000, order=doc.name)
		row = materials.order_profits(names=[doc.name])[0]
		self.assertEqual((row["parts"]["supplier"], row["parts"]["work"], row["cost"]), (36000, 2000, 38000))
