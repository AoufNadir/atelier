"""Additions of a line and the delivery of an order: numbers, frozen costs, what the client reads."""
import json
import unittest

import frappe
from frappe.defaults import _clear_cache
from frappe.utils import flt

from atelier import additions, api, labour, materials, offers, printing, simple, work_sheet

RING = {"name": "Anneaux", "by": "step", "minutes": 0.5, "step": 50, "per": 1}
CUT = {"name": "القص", "by": "perimeter", "minutes": 0.5}


class TestAdditions(unittest.TestCase):
	@classmethod
	def setUpClass(cls):
		if not frappe.db.has_column("Sales Order", additions.DELIVERY):  # a column is made outside any savepoint
			simple.line_fields()
			frappe.db.commit()

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("additions")
		self.addCleanup(self.rollback)
		labour._store_archive(labour._key("wages", api._company()), [dict(labour.DEFAULTS, manualHour=600)])
		frappe.local.atelier_wage_key = None
		self.customer = api._save_customer({"customer_name": "عميل الإضافات", "mobile_no": "0550998813", "relation": "final"})
		self.ring = api_item("حلقات تجربة الإضافات", 5)

	def rollback(self):
		frappe.set_user("Administrator")
		frappe.db.rollback(save_point="additions")
		frappe.local.atelier_wage_key = None
		_clear_cache("__default")

	def line(self, *adds, **more):
		return {"text": "لافتة تجربة الإضافات", "unit": "م²", "width": 2, "height": 1.55, "pieces": 1, "qty": 1, "rate": 1100, "service": "print", "additions": list(adds), **more}

	def order(self, *lines, **more):
		return simple.quick_order({"customer": self.customer, "lines": list(lines), **more})["sales_order"]

	def profit(self, name):
		return materials.order_profits(names=[name])[0]

	def test_numbers_come_from_the_size_and_the_pieces(self):
		data, need = additions.quote([self.line({**RING, "item": self.ring}, CUT, pieces=2)])
		rows = data["0"]["rows"]
		self.assertEqual([r["n"] for r in rows], [32, 14.2])
		self.assertEqual([r["minutes"] for r in rows], [16, 7.1])
		self.assertEqual(need, {self.ring: 32})
		self.assertEqual(rows[0]["goods"], 160)

	def test_a_size_in_centimetres_measures_the_same_edges(self):
		line = {"atelier_width": 200, "atelier_height": 155, "atelier_pieces": 1, "atelier_size": "200×155 سم · 1 قطعة"}
		self.assertEqual(additions.number("perimeter", 0, line, None), 7.1)
		self.assertEqual(additions.number("step", 50, line, None), 16)
		self.assertEqual(additions.number("step", 50, {}, 9), 9)
		self.assertEqual(additions.number("hour", 0, line, 2), 2)

	def test_cost_is_frozen_with_the_order_and_follows_a_change(self):
		name = self.order(self.line(CUT))
		bare = self.order(self.line())
		hour = labour.worker_hour() * (1 if labour.rates()["detailed"] else 1 + flt(labour.overhead()) / 100)
		cut = round(7.1 * 0.5 / 60 * hour, 2)
		self.assertGreater(cut, 0)
		entry = labour.record(name)["items"][0]
		self.assertAlmostEqual(additions.frozen(entry), cut, 2)
		self.assertFalse(any("adds" in x for x in labour.record(bare)["items"]))
		self.assertAlmostEqual(self.profit(name)["cost"], cut, 2)
		labour._store_archive(labour._key("wages", api._company()), [dict(labour.DEFAULTS, manualHour=1200, operator=90000)])
		frappe.local.atelier_wage_key = None
		card = simple.card(name)
		same = [{**card["lines"][0], "text": "نص آخر"}]
		card = simple.update_lines(name, json.dumps(same), card["lines_revision"])
		self.assertAlmostEqual(additions.frozen(labour.record(name)["items"][0]), cut, 2)
		card = simple.update_lines(name, json.dumps([{**card["lines"][0], "additions": []}]), card["lines_revision"])
		self.assertEqual(additions.frozen(labour.record(name)["items"][0]), 0)
		self.assertEqual(card["lines"][0]["additions"], [])

	def test_the_hour_is_the_wage_of_who_works_even_when_it_sits_in_a_machine(self):
		from atelier import cost_proposal

		place = lambda name, wage: {"name": name, "ok": {"rate": wage + 90, "hours": 100, "parts": [{"name": cost_proposal.PERSON, "rate": wage}, {"name": "كهرباء", "rate": 90}]}}
		doc = {"orders": {"on": 1}, "places": [place("LOCOR EASYJET", 250), place("SKY CUT V48", 310)]}
		self.assertEqual(cost_proposal.person_hour(doc), 310)
		self.assertEqual(cost_proposal.person_hour({**doc, "places": doc["places"][:1]}), 250)
		self.assertEqual(cost_proposal.person_hour({**doc, "orders": {"on": 0}}), 0)
		labour._store_archive(labour._key("wages", api._company()), [dict(labour.DEFAULTS, operator=0)])
		frappe.local.atelier_wage_key = None
		self.assertEqual(labour.worker_hour(), labour.own_rates()["parts"][0]["rate"])

	def test_rings_are_issued_from_stock_and_not_counted_twice(self):
		name = self.order(self.line({**RING, "item": self.ring}))
		rows = materials.order_materials(name)["rows"]
		self.assertEqual([(r["item_code"], r["need"]) for r in rows], [(self.ring, 16)])
		before = self.profit(name)["cost"]
		materials.issue_order_materials(name, [{"issue_ref": rows[0]["issue_ref"], "item_code": self.ring, "qty": 16}])
		self.assertAlmostEqual(self.profit(name)["cost"], before, 1)

	def test_the_client_reads_only_the_names_that_were_shown(self):
		name = self.order(self.line({**CUT, "show": 1}, {**RING, "item": self.ring}))
		doc = frappe.get_doc("Sales Order", name)
		self.assertEqual(printing.print_context(doc)["additions"], {doc.items[0].name: "القص"})
		html = frappe.get_print("Sales Order", name, "الورشة — عربي — Sales Order", doc=doc)
		self.assertIn("القص", html)
		self.assertNotIn("Anneaux", html)
		self.assertNotIn("perimeter", html)
		note = frappe.get_doc("Delivery Note", api.deliver_order(name))
		self.assertEqual(printing.print_context(note)["additions"], {note.items[0].name: "القص"})
		sheet = work_sheet._lines(doc, "ar")[0]
		self.assertEqual(sheet.adds, "القص 7.1 م · Anneaux 16")

	def test_delivery_on_us_lowers_the_profit_once_and_a_real_expense_replaces_it(self):
		name = self.order(self.line(CUT), delivery=500)
		plain = self.profit(self.order(self.line(CUT)))
		got = self.profit(name)
		self.assertEqual(got["sale"], plain["sale"])
		self.assertAlmostEqual(got["cost"], plain["cost"] + 500, 2)
		booked = [frappe._dict(account="نقل وتوصيل", description="", amount=700)]
		self.assertEqual(additions.carriage({"atelier_delivery": 500}, 0, booked), 0)
		self.assertEqual(additions.carriage({"atelier_delivery": 500}, 0, [frappe._dict(account="كهرباء", description="", amount=700)]), 500)
		self.assertEqual(additions.carriage({}, 400, booked), -400)

	def test_delivery_paid_by_the_client_is_a_line_that_brings_no_profit(self):
		ship = {"text": "توصيل", "unit": "خدمة", "qty": 1, "rate": 400, "service": "other", "delivery": 1}
		name = self.order(self.line(CUT), ship)
		plain, got = self.profit(self.order(self.line(CUT))), self.profit(name)
		self.assertAlmostEqual(got["sale"], plain["sale"] + 400, 2)
		self.assertAlmostEqual(got["profit"], plain["profit"], 2)
		self.assertEqual([l["delivery"] for l in simple.card(name)["lines"]], [False, True])
		self.assertEqual(frappe.db.get_value("Sales Order", name, "atelier_subject"), "لافتة تجربة الإضافات")
		self.assertEqual({frappe.db.get_value("Custom Field", f"{dt}-{f}", "print_hide") for dt, f in (("Sales Order", additions.DELIVERY), ("Sales Order Item", additions.FIELD), ("Sales Invoice Item", additions.FIELD))}, {1})
		self.assertEqual(len(work_sheet._lines(frappe.get_doc("Sales Order", name), "ar")), 1)
		copy = simple.copy_card(name)
		self.assertEqual([l["delivery"] for l in simple.card(copy)["lines"]], [False, True])

	def test_an_offer_carries_its_additions_and_delivery_into_the_order(self):
		offer = offers.save_sales_offer({"customer": self.customer, "delivery": 300, "lines": [self.line({**CUT, "show": 1})]})
		self.assertEqual((offer["delivery"], offer["lines"][0]["additions"][0]["name"]), (300, "القص"))
		doc = frappe.get_doc("Quotation", offer["name"])
		self.assertEqual(printing.print_context(doc)["additions"], {doc.items[0].name: "القص"})
		order = offers.convert_sales_offer(offer["name"], offer["modified"])
		card = simple.card(order)
		self.assertEqual((card["delivery"], card["lines"][0]["additions"][0]["n"]), (300, 7.1))
		self.assertGreater(additions.frozen(labour.record(order)["items"][0]), 0)

	def test_an_offer_keeps_the_delivery_the_client_pays_as_its_line(self):
		ship = {"text": "توصيل", "unit": "خدمة", "qty": 1, "rate": 400, "service": "other", "delivery": 1}
		offer = offers.save_sales_offer({"customer": self.customer, "lines": [self.line(CUT), ship]})
		self.assertEqual([l["delivery"] for l in offer["lines"]], [False, True])
		order = offers.convert_sales_offer(offer["name"], offer["modified"])
		self.assertEqual([l["delivery"] for l in simple.card(order)["lines"]], [False, True])
		self.assertAlmostEqual(self.profit(order)["profit"], self.profit(self.order(self.line(CUT)))["profit"], 2)

	def test_the_list_belongs_to_the_workshop(self):
		self.assertEqual(simple.custom_list("additions")[1]["name"], "Anneaux")
		saved = simple.save_list("additions", [{"name": "تثقيب", "by": "piece", "minutes": 1, "first": 1}])
		self.assertEqual([r["name"] for r in saved], ["تثقيب"])
		self.assertEqual(simple.save_list("additions", []), [])
		self.assertEqual(simple.lists()["additions"], [])

	def test_minutes_and_numbers_from_the_window_are_kept_within_reason(self):
		packed = json.loads(additions.pack([{**CUT, "minutes": -4, "n": "nan"}, {"name": ""}, {**CUT}], {}))
		self.assertEqual([(r["minutes"], r["n"]) for r in packed], [(0, 0)])


def api_item(name, price):
	code = frappe.get_doc({"doctype": "Item", "item_code": name, "item_name": name, "item_group": frappe.db.get_value("Item Group", {"is_group": 0}),
		"stock_uom": "Nos", "is_stock_item": 1}).insert().name
	entry = frappe.get_doc({"doctype": "Stock Entry", "stock_entry_type": "Material Receipt", "company": api._company(), "items": [
		{"item_code": code, "t_warehouse": materials.store_for(api._company()), "qty": 100, "basic_rate": price}]})
	entry.insert()
	entry.submit()
	return code
