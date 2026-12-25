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
