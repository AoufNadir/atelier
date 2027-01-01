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
		self.assertEqual([r["name"] for r in simple.custom_list("additions")[:3]], ["قص يدوي", "قص SkyCut", "Anneaux"])
		saved = simple.save_list("additions", [{"name": "تثقيب", "by": "piece", "minutes": 1, "first": 1}])
		self.assertEqual([r["name"] for r in saved], ["تثقيب"])
		self.assertEqual(simple.save_list("additions", []), [])
		self.assertEqual(simple.lists()["additions"], [])

	def test_every_addition_is_its_number_by_its_price_and_never_under_its_least(self):
		cut = {**CUT, "name": "قص يدوي", "price": 15, "min": 200}
		pack = lambda row, **line: json.loads(additions.pack([row], {"atelier_width": 2, "atelier_height": 1.55, "atelier_pieces": 1, "qty": 3.1, **line}))[0]
		self.assertEqual((pack(cut)["n"], pack(cut)["amount"]), (7.1, 200))  # 106.50 is under the least
		self.assertEqual(pack(cut, atelier_pieces=4, qty=12.4)["amount"], 426)
		own = pack({**cut, "n": 30, "own": 1})
		self.assertEqual((own["n"], own["amount"]), (30, 450))  # what the user wrote wins over the size
		self.assertEqual(pack({**RING, "price": 20, "n": 99})["n"], 16)  # not marked as his: the size says it
		self.assertEqual(pack({**cut, "n": 0, "own": 1})["amount"], 0)
		self.assertNotIn("amount", pack(CUT))  # no price: it stays inside the price of the line, as before
		shaped = pack({**cut, "name": "قص SkyCut", "shaped": 1})
		self.assertEqual((shaped["n"], shaped["shaped"]), (21.3, 1))

	def test_the_unit_price_of_the_print_comes_back_as_it_was_typed(self):
		for qty in (1, 3.1, 7, 200, 1999, 4.65):
			for base in (0, 0.07, 12, 15.35, 1100, 2999.99):
				for sold in (200, 320, 537.45, 1000.01):
					full = round(base + sold / qty, 6)  # as the window sends it
					line = {"rate": full, additions.FIELD: json.dumps([{"amount": sold, "qty": qty}])}
					self.assertEqual(additions.print_rate(line), base, (qty, base, sold))

	def test_the_knife_follows_the_shape_of_the_piece(self):
		import math

		from atelier.montage_files import cut_metres, knife

		c = 0.5522847 / 2
		circle = [["M", 1, .5], ["C", 1, .5 + c, .5 + c, 1, .5, 1], ["C", .5 - c, 1, 0, .5 + c, 0, .5], ["C", 0, .5 - c, .5 - c, 0, .5, 0], ["C", .5 + c, 0, 1, .5 - c, 1, .5], ["Z"]]
		hole = [["M", .25, .25], ["L", .75, .25], ["L", .75, .75], ["L", .25, .75], ["Z"]]
		self.assertEqual(knife(None, 50, 30), 160)
		self.assertAlmostEqual(knife({"k": "ellipse"}, 50, 50), math.pi * 50, 3)
		self.assertAlmostEqual(knife({"k": "round", "r": 5}, 50, 30), 160 - 40 + 10 * math.pi, 3)
		self.assertAlmostEqual(knife({"k": "file", "cut": circle}, 50, 50), math.pi * 50, 0)
		self.assertAlmostEqual(knife({"k": "file", "cut": circle + hole}, 50, 50), math.pi * 50 + 100, 0)
		raw = {"studio": 1, "kind": "roll", "designs": [[50, 50, 300], [100, 200, 100]], "state": {"stickers": [{"cut": {"k": "ellipse"}}, {}]}}
		each = (math.pi * 50 * 300 + 600 * 100) / 400 / 1000
		self.assertAlmostEqual(cut_metres(raw), each, 5)
		line = {"atelier_montage": json.dumps({"input": raw}), "qty": 400}
		self.assertAlmostEqual(additions.number("perimeter", 0, line, 1), each * 400, 1)

	def test_an_addition_with_a_row_is_counted_apart_on_the_paper_and_the_sum_is_the_same(self):
		ring = {**RING, "item": self.ring, "price": 20, "show": 1}
		cut = {**CUT, "name": "قص يدوي", "price": 15, "min": 200}
		# 3.1 m² at 1,100 and 320 + 200 beside it
		name = self.order(self.line(ring, cut, rate=round(1100 + 520 / 3.1, 6)))
		doc = frappe.get_doc("Sales Order", name)
		self.assertEqual(doc.grand_total, 3930)  # not a cent more for dividing the additions over the square metres
		part = additions.split(doc.items[0])
		self.assertEqual([(r["name"], r["n"], r["price"], r["amount"]) for r in part["rows"]], [("Anneaux", 16, 20, 320)])
		self.assertEqual(part["amount"] + 320, doc.grand_total)
		html = frappe.get_print("Sales Order", name, "الورشة — عربي — Sales Order", doc=doc)
		self.assertIn("320", html)
		self.assertNotIn("قص يدوي", html)
		note = frappe.get_doc("Delivery Note", api.deliver_order(name))
		self.assertEqual(printing.print_context(note)["additions"], {note.items[0].name: "Anneaux"})  # a delivery note has no prices
		half = {**doc.items[0].as_dict(), "qty": doc.items[0].qty / 2, "amount": doc.items[0].amount / 2}
		self.assertEqual([(r["n"], r["amount"]) for r in additions.split(half)["rows"]], [(8, 160)])
		back = {**doc.items[0].as_dict(), "qty": -doc.items[0].qty, "amount": -doc.items[0].amount}
		self.assertEqual([(r["n"], r["amount"]) for r in additions.split(back)["rows"]], [(-16, -320)])
		self.assertIsNone(additions.split({**doc.items[0].as_dict(), "amount": 300}))  # sold under its additions: named only
		least = json.loads(additions.pack([{**cut, "show": 1}], {"atelier_width": 2, "atelier_height": 1.55, "atelier_pieces": 1, "qty": 3.1}))
		row = additions.split({"qty": 3.1, "amount": 3610, additions.FIELD: json.dumps(least)})["rows"][0]
		self.assertEqual((row["n"], row["price"], row["amount"]), (1, 200, 200))  # its least price is not 7.1 × 15

	def test_who_sees_no_price_receives_none(self):
		from unittest.mock import patch

		name = self.order(self.line({**CUT, "price": 15, "min": 200}))
		self.assertEqual(simple.card(name)["lines"][0]["additions"][0]["amount"], 200)
		with patch("atelier.simple.is_worker", return_value=True):
			kept = simple._card_lines(frappe.get_doc("Sales Order", name))[0]["additions"][0]
			self.assertEqual((kept["n"], kept.keys() & {"price", "min", "amount"}), (7.1, set()))
			self.assertFalse(any("price" in r for r in simple.lists()["additions"]))

	def test_a_new_price_does_not_work_out_the_cost_again(self):
		name = self.order(self.line({**CUT, "price": 15, "min": 200}))
		before = additions.frozen(labour.record(name)["items"][0])
		labour._store_archive(labour._key("wages", api._company()), [dict(labour.DEFAULTS, manualHour=1200, operator=90000)])
		frappe.local.atelier_wage_key = None
		card = simple.card(name)
		row = card["lines"][0]
		simple.update_lines(name, json.dumps([{**row, "additions": [{**row["additions"][0], "price": 40, "show": 1}]}]), card["lines_revision"])
		self.assertEqual(simple.card(name)["lines"][0]["additions"][0]["amount"], 284)
		self.assertEqual(additions.frozen(labour.record(name)["items"][0]), before)

	def test_the_list_proposes_prices_and_keeps_those_that_were_written(self):
		rows = {r["name"]: r for r in additions.listed(additions.defaults())}
		self.assertEqual({r["cut"] for r in rows.values()}, {"hand", "machine", ""})
		for r in rows.values():
			self.assertGreaterEqual(r["price"] * 0.6 + 0.01, additions.unit_cost(r), r["name"])
		saved = simple.save_list("additions", [{"name": "تثقيب", "by": "piece", "minutes": 1, "price": 7, "min": 0}, {"name": "طيّ", "by": "piece", "minutes": 1, "price": "", "min": ""}])
		self.assertEqual((saved[0]["price"], saved[0]["min"]), (7, 0))
		self.assertGreater(saved[1]["price"], 0)

	def test_an_older_list_receives_prices_once(self):
		from atelier.patches import additions_prices

		key = "atelier_list_additions"
		old = [{"name": "القص", "by": "perimeter", "minutes": 0.5, "first": 1}, {"name": "Anneaux", "by": "step", "step": 50, "minutes": 0.5, "item": self.ring, "per": 1, "first": 1}, {"name": "لحام الحواف", "by": "perimeter", "minutes": 1, "first": 0}]
		frappe.db.set_default(key, json.dumps(old))
		additions_prices.execute()
		once = frappe.db.get_default(key)
		rows = json.loads(once)
		self.assertEqual([r["name"] for r in rows], ["قص يدوي", "قص SkyCut", "Anneaux", "لحام الحواف", "نزع الزوائد والكبس"])
		self.assertEqual((rows[2]["item"], rows[2]["per"], rows[2]["show"]), (self.ring, 1, 1))
		self.assertTrue(all(r["price"] > 0 for r in rows))
		additions_prices.execute()
		self.assertEqual(frappe.db.get_default(key), once)
		frappe.db.set_default(key, "[]")
		additions_prices.execute()
		self.assertEqual(simple.custom_list("additions"), [])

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
