import json
import unittest

import frappe
from frappe.utils import flt

from atelier import projects, returns, simple


class TestPurgeAndArchiveOrder(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("purge_t")
		from atelier import api

		self.cust = api.save_customer({"customer_name": "Purge Test ZZ", "mobile_no": "0555123456", "customer_type": "Company"})

	def tearDown(self):
		frappe.db.rollback(save_point="purge_t")
		frappe.local.message_log = []

	def _order(self, **extra):
		return simple.quick_order(json.dumps({"customer": self.cust, "subject": "طلب بالخطأ", "lines": [{"text": "x", "qty": 1, "rate": 2000}], **extra},
			ensure_ascii=False))["sales_order"]

	def _owes(self):
		from erpnext.accounts.utils import get_balance_on
		from atelier import api

		return flt(get_balance_on(party_type="Customer", party=self.cust, company=api._company()))

	def test_delivered_and_invoiced_order_made_by_mistake_is_gone(self):
		so = self._order()
		simple.move_card(so, simple._deliver_col(simple.get_config()))
		inv = frappe.db.get_value("Sales Invoice Item", {"sales_order": so, "docstatus": 1}, "parent")
		self.assertTrue(inv)
		self.assertEqual(self._owes(), 2000)
		returns.purge_mistaken_order(so)
		self.assertFalse(frappe.db.exists("Sales Order", so))
		self.assertFalse(frappe.db.exists("Sales Invoice", inv))
		self.assertEqual(self._owes(), 0)

	def test_an_order_with_money_taken_is_refused(self):
		so = self._order(advance=500, mode="Cash")
		with self.assertRaises(frappe.ValidationError):
			returns.purge_mistaken_order(so)
		self.assertTrue(frappe.db.exists("Sales Order", so))

	def test_new_order_from_an_archive_card_takes_its_images(self):
		pw = frappe.get_doc({"doctype": "Past Work", "customer": self.cust, "title": "أرشيف", "work_date": "2026-10-01", "is_archive": 1,
			"description": "وصف", "image": "/private/files/c.png", "archive_files": "{}"}).insert(ignore_permissions=True)
		frappe.get_doc({"doctype": "File", "file_name": "a.txt", "content": b"x", "is_private": 1,
			"attached_to_doctype": "Past Work", "attached_to_name": pw.name}).insert(ignore_permissions=True)
		so = self._order(from_archive=pw.name, description="")
		self.assertEqual(frappe.db.get_value("Past Work", pw.name, "moved_to"), so)
		self.assertEqual(frappe.db.get_value("Sales Order", so, ["atelier_description", "atelier_cover"]), ("وصف", "/private/files/c.png"))
		self.assertEqual(frappe.db.count("File", {"attached_to_doctype": "Sales Order", "attached_to_name": so}), 1)
		with self.assertRaises(frappe.ValidationError):
			self._order(from_archive=pw.name)


class TestUndeliver(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("undel_t")
		from atelier import api

		self.cust = api.save_customer({"customer_name": "Undeliver Test ZZ", "mobile_no": "0555123456", "customer_type": "Company"})
		self.cfg = simple.get_config()
		self.work = next(c["id"] for c in self.cfg["columns"] if not c.get("deliver"))

	def tearDown(self):
		frappe.db.rollback(save_point="undel_t")
		frappe.local.message_log = []

	def _owes(self):
		from erpnext.accounts.utils import get_balance_on
		from atelier import api

		return flt(get_balance_on(party_type="Customer", party=self.cust, company=api._company()))

	def _delivered(self, **extra):
		so = simple.quick_order(json.dumps({"customer": self.cust, "subject": "تسليم بالخطأ", "lines": [{"text": "x", "qty": 1, "rate": 3000}], **extra},
			ensure_ascii=False))["sales_order"]
		simple.move_card(so, simple._deliver_col(self.cfg))
		self.assertEqual(flt(frappe.db.get_value("Sales Order", so, "per_delivered")), 100)
		return so

	def test_delivery_is_undone_and_the_card_is_back(self):
		so = self._delivered()
		self.assertEqual(self._owes(), 3000)
		returns.undeliver_order(so, self.work)
		self.assertEqual(flt(frappe.db.get_value("Sales Order", so, "per_delivered")), 0)
		self.assertEqual(frappe.db.get_value("Sales Order", so, "atelier_column"), self.work)
		self.assertEqual(self._owes(), 0)
		simple.move_card(so, simple._deliver_col(self.cfg))  # it can be delivered again
		self.assertEqual(self._owes(), 3000)

	def test_the_advance_stays_on_the_order(self):
		so = self._delivered(advance=1000, mode="Cash")
		returns.undeliver_order(so, self.work)
		self.assertEqual(returns._paid_on(so), 1000)
		self.assertEqual(self._owes(), -1000)

	def test_correct_paid_invoice_and_delivery_keeps_original_advance(self):
		from erpnext.accounts.utils import get_balance_on
		from atelier import api

		cash = api._cash_account("Cash", api._company())
		balance = get_balance_on(cash)
		so = self._delivered(advance=1000, mode="Cash")
		inv = returns._invoice_of(so)
		dn = frappe.db.get_value("Delivery Note Item", {"against_sales_order": so, "docstatus": 1}, "parent")
		pe = api.record_payment(self.cust, 2000, "Cash", sales_order=so)
		review = api.correction_preview("sales_invoice", inv)
		result = api.reverse_mistaken_record("sales_invoice", inv, review["token"], "تسليم سُجّل بالخطأ")
		self.assertEqual(result["cancelled"], [pe, inv, dn])
		self.assertEqual(frappe.db.get_value("Sales Order", so, "per_delivered"), 0)
		self.assertEqual(frappe.db.get_value("Sales Order", so, "docstatus"), 1)
		self.assertEqual(returns._paid_on(so), 1000)
		self.assertEqual(self._owes(), -1000)
		self.assertEqual(get_balance_on(cash), balance + 1000)

	def test_correct_entire_paid_order_restores_funds_and_selected_stock(self):
		from erpnext.accounts.utils import get_balance_on
		from atelier import api, materials

		cash = api._cash_account("Cash", api._company())
		balance = get_balance_on(cash)
		code = materials.add_material("Undo Order Stock ZZ", "قطعة", family="count")
		materials.stock_count(code, 10, rate=20)
		so = self._delivered(advance=1000, mode="Cash")
		inv = returns._invoice_of(so)
		pe = api.record_payment(self.cust, 2000, "Cash", sales_order=so)
		issue = materials.issue_order_materials(so, [{"item_code": code, "qty": 4}])[0]
		review = api.correction_preview("sale", so, {"stock": True})
		self.assertIn((6, 10), [(row["before"], row["after"]) for row in review["rows"]])
		result = api.reverse_mistaken_record("sale", so, review["token"], "كامل العملية سُجلت بالخطأ", {"stock": True})
		self.assertTrue({pe, inv, so, issue}.issubset(result["cancelled"]))
		self.assertEqual(frappe.db.get_value("Sales Order", so, "docstatus"), 2)
		self.assertEqual(frappe.db.get_value("Sales Invoice", inv, "docstatus"), 2)
		self.assertEqual(self._owes(), 0)
		self.assertEqual(get_balance_on(cash), balance)
		self.assertEqual(materials._on_hand(code, materials.store_for(api._company())), 10)

	def test_shared_payment_requires_review_for_partial_delivery(self):
		from atelier import api

		so = simple.quick_order({"customer": self.cust, "subject": "تسليم جزئي", "lines": [{"text": "x", "qty": 2, "rate": 1000}]})["sales_order"]
		row = frappe.get_doc("Sales Order", so).items[0].name
		first = simple.partial_deliver(so, {row: 1})
		second = simple.partial_deliver(so, {row: 1})
		pe = api.record_payment(self.cust, 2000, "Cash", sales_order=so)
		with self.assertRaisesRegex(frappe.ValidationError, "مشتركة"):
			api.correction_preview("delivery_note", second["delivery_note"])

		review = api.correction_preview("payment", pe)
		api.reverse_mistaken_record("payment", pe, review["token"], "قبض سُجل بالخطأ")
		self.assertEqual(frappe.db.get_value("Sales Invoice", first["invoice"], "outstanding_amount"), 1000)
		review = api.correction_preview("delivery_note", second["delivery_note"])
		api.reverse_mistaken_record("delivery_note", second["delivery_note"], review["token"], "عكس التسليم الثاني")
		self.assertEqual(frappe.db.get_value("Sales Order", so, "per_delivered"), 50)
		self.assertEqual(frappe.db.get_value("Delivery Note", first["delivery_note"], "docstatus"), 1)
		self.assertEqual(frappe.db.get_value("Sales Invoice", first["invoice"], "docstatus"), 1)
		self.assertEqual(frappe.db.get_value("Sales Invoice", second["invoice"], "docstatus"), 2)
