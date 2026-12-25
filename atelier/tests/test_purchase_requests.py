"""Internal buying requests and their transition to actual purchase orders."""

import unittest
from uuid import uuid4

import frappe

from atelier import api, materials, purchase_requests, simple
from atelier.tests import rollback


class TestPurchaseRequests(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("purchase_requests")
		self.item = materials.add_material("PR Roll ZZ", "م²", family="roll",
			packs='{"width":1,"length":50,"pack":"لفّة","pack_qty":50}')
		self.supplier = simple.save_supplier('{"supplier_name":"PR Supplier ZZ"}')
		self.designer = simple.save_user("pr-designer@example.test", "PR Designer", "designer")["name"]
		self.printer = simple.save_user("pr-printer@example.test", "PR Printer", "printer")["name"]
		self.reviewer = simple.save_user("pr-reviewer@example.test", "PR Reviewer", "designer", purchase_reviewer=1)["name"]

	def tearDown(self):
		frappe.set_user("Administrator")
		rollback("purchase_requests")
		frappe.local.message_log = []

	def test_reviewer_converts_only_after_review_and_retries_do_not_duplicate(self):
		frappe.set_user(self.designer)
		self.assertIn(self.item, [item["name"] for item in api.purchase_request_form()])
		token = str(uuid4())
		request = api.submit_purchase_request(self.item, 3, "لفّة", token, reason="طلب للطباعة")
		self.assertEqual(api.submit_purchase_request(self.item, 3, "لفّة", token), request)
		row = api.purchase_requests()["rows"][0]
		self.assertEqual((row.name, row.status, row.qty, row.uom), (request, "Pending", 3, "لفّة"))
		self.assertIsNone(row.purchase_order)
		with self.assertRaises(frappe.PermissionError):
			api.review_purchase_request(request, "order", supplier=self.supplier, rate=1200)
		with self.assertRaises(frappe.PermissionError):
			api.purchase_requests(view="review")
		with self.assertRaises(frappe.PermissionError):
			api.purchase_request_suppliers()

		frappe.set_user(self.printer)
		self.assertEqual(api.purchase_requests()["rows"], [])

		frappe.set_user(self.reviewer)
		self.assertFalse(frappe.has_permission("GL Entry", "read"))
		self.assertFalse(frappe.has_permission("Purchase Order", "create"))
		self.assertIn(request, [row.name for row in api.purchase_requests(view="review")["rows"]])
		api.review_purchase_request(request, "clarify", note="ما نوع اللفّة؟")

		frappe.set_user(self.designer)
		row = api.purchase_requests()["rows"][0]
		self.assertEqual((row.status, row.review_note), ("Needs Details", "ما نوع اللفّة؟"))
		api.clarify_purchase_request(request, "لاصق أبيض")

		frappe.set_user(self.reviewer)
		result = api.review_purchase_request(request, "order", supplier=self.supplier, rate=1200)
		self.assertEqual(api.review_purchase_request(request, "order", supplier=self.supplier, rate=1200), result)
		po = frappe.get_doc("Purchase Order", result["purchase_order"])
		self.assertEqual((po.docstatus, po.items[0].qty, po.items[0].stock_qty), (1, 3, 150))
		self.assertFalse(frappe.db.exists("GL Entry", {"voucher_type": "Purchase Order", "voucher_no": po.name}))
		self.assertEqual(materials._on_hand(self.item, materials.store_for(api._company())), 0)
		self.assertIn(request, [row.name for row in api.purchase_requests(view="history")["rows"]])

		frappe.set_user(self.designer)
		row = api.purchase_requests()["rows"][0]
		self.assertEqual((row.status, row.purchase_order), ("Ordered", po.name))

		frappe.set_user("Administrator")
		materials.purchase_bill(self.supplier, [
			{"item_code": self.item, "qty": 1, "uom": "لفّة", "rate": 1200, "po_detail": po.items[0].name},
		], paid=0, purchase_order=po.name)
		self.assertEqual(materials._on_hand(self.item, materials.store_for(api._company())), 50)
		self.assertEqual(frappe.db.get_value("Purchase Order Item", po.items[0].name, "received_qty"), 1)

	def test_figures_count_their_lists_and_show_only_what_the_account_may_see(self):
		from frappe.utils import add_days, nowdate

		low = materials.add_material("PR Low ZZ", "قطعة", min_qty=5)
		frappe.set_user(self.designer)
		before = api.purchase_request_counts()
		self.assertNotIn("pending", before)
		one = api.submit_purchase_request(self.item, 2, "لفّة", str(uuid4()), needed_by=add_days(nowdate(), 3), reason="100%_عاجل")
		api.submit_purchase_request(low, 5, "قطعة", str(uuid4()), needed_by=add_days(nowdate(), 30))
		after = api.purchase_request_counts()
		self.assertEqual((after["mine_open"] - before["mine_open"], after["soon"] - before["soon"]), (2, 1))
		rows = api.purchase_requests(view="mine_open")["rows"]
		self.assertEqual(rows[0].name, one)  # the nearest date first
		self.assertNotIn("available", rows[0])  # a designer does not read the stock
		self.assertEqual([r.name for r in api.purchase_requests(view="mine_open", q="100%_")["rows"]], [one])
		self.assertEqual(api.purchase_requests(view="mine_open", q="100_%")["rows"], [])
		form = next(m for m in api.purchase_request_form() if m["name"] == low)
		self.assertNotIn("have", form)
		self.assertEqual(form["request"]["qty"], 5)
		with self.assertRaises(frappe.PermissionError):
			api.purchase_request_last(self.item)
		with self.assertRaises(frappe.ValidationError):
			api.purchase_requests(view="mine", only="nope")

		frappe.set_user(self.printer)
		with self.assertRaises(frappe.PermissionError):
			api.purchase_request(one)
		self.assertIsNone(next(m for m in api.purchase_request_form() if m["name"] == low)["request"]["name"])

		frappe.set_user(self.reviewer)
		counts = api.purchase_request_counts()
		for key, view, only in (("pending", "review", "pending"), ("soon", "review", "soon"), ("ask", "review", "ask"), ("review", "review", None), ("history", "history", None), ("mine", "mine", None)):
			rows, start = [], 0
			while True:
				page = api.purchase_requests(view=view, only=only, start=start)
				rows += page["rows"]
				start += 30
				if not page["more"]:
					break
			self.assertEqual(len(rows), counts[key], key)
		form = next(m for m in api.purchase_request_form() if m["name"] == low)
		self.assertEqual((form["low"], form["have"], form["min"]), (True, 0, 5))

	def test_last_purchase_and_arrival(self):
		self.assertIsNone(api.purchase_request_last(self.item))
		request = api.submit_purchase_request(self.item, 2, "لفّة", str(uuid4()))
		po = frappe.get_doc("Purchase Order", api.review_purchase_request(request, "order", supplier=self.supplier, rate=1200)["purchase_order"])
		coming = lambda: next(m for m in api.purchase_request_form() if m["name"] == self.item)["coming"]
		self.assertEqual(coming(), 100)
		row = api.purchase_request(request)
		self.assertEqual((row.received, row.supplier, row.total), (0, self.supplier, 2400))
		materials.purchase_bill(self.supplier, [{"item_code": self.item, "qty": 2, "uom": "لفّة", "rate": 1200, "po_detail": po.items[0].name}],
			paid=0, purchase_order=po.name)
		last = api.purchase_request_last(self.item)
		self.assertEqual(last.supplier, self.supplier)
		self.assertAlmostEqual(last.rate * 50, 1200, 2)  # kept per stock unit, shown per pack
		self.assertEqual(api.purchase_request(request).received, 100)
		self.assertEqual(coming(), 0)

	def test_manager_can_reject_and_remove_delegation(self):
		frappe.set_user(self.printer)
		request = api.submit_purchase_request(self.item, 1, "لفّة", str(uuid4()))
		frappe.set_user("Administrator")
		api.review_purchase_request(request, "reject", note="المادة متوفرة")
		simple.save_user(self.reviewer, "PR Reviewer", "designer", purchase_reviewer=0)
		frappe.set_user(self.reviewer)
		with self.assertRaises(frappe.PermissionError):
			api.purchase_requests(view="review")
		frappe.set_user(self.printer)
		row = api.purchase_requests()["rows"][0]
		self.assertEqual((row.status, row.review_note), ("Rejected", "المادة متوفرة"))
