"""Projects page and the jobs that existed before رقمي."""

import json
import unittest

import frappe
from erpnext.accounts.utils import get_balance_on
from frappe.utils import add_days, flt, nowdate

from atelier import api, projects, simple
from atelier.tests import rollback
from atelier.tests.test_finance_paths import _deliver


def _bal(c):
	return flt(get_balance_on(party_type="Customer", party=c, company=api._company()))


class TestProjects(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("proj")

	def tearDown(self):
		rollback("proj")

	def test_past_works(self):
		old = str(add_days(nowdate(), -60))
		frappe.db.set_default("atelier_start_date", str(nowdate()))  # everything before today is from before the program
		self.addCleanup(frappe.db.set_default, "atelier_start_date", None)
		res = projects.save_past_works(json.dumps([
			{"customer": "عميل سابق اختبار", "phone": "0555123456", "customer_type": "Individual", "title": "هوية بصرية", "amount": 45000, "paid": 0, "state": "done", "date": old, "image": "/files/x.png"},
			{"customer": "عميل سابق اختبار", "title": "شعار", "amount": 18000, "paid": 18000, "state": "done", "date": old},
			{"customer": "عميل سابق اختبار", "title": "مطوية", "amount": 7000, "paid": 3000, "mode": projects.OLD_MODE, "state": "active"},
			{"customer": "عميل سابق اختبار", "title": "لافتة", "amount": 12000, "paid": 0, "state": "waiting"},
		], ensure_ascii=False))
		self.assertEqual(res["saved"], 4)
		cust = frappe.db.get_value("Customer", {"customer_name": "عميل سابق اختبار"})
		# only the unpaid delivered job is a debt; the advance on the job in progress is a credit
		self.assertAlmostEqual(_bal(cust), 45000 - 3000, places=2)
		data = projects.projects()
		mine = [p for p in data["projects"] if p["customer"] == cust]
		by = {p["title"]: p for p in mine}
		self.assertEqual(by["هوية بصرية"]["state"], "done")
		self.assertAlmostEqual(by["هوية بصرية"]["owed"], 45000, places=2)
		self.assertAlmostEqual(by["شعار"]["owed"], 0, places=2)
		self.assertEqual(by["مطوية"]["state"], "active")
		self.assertAlmostEqual(by["مطوية"]["paid"], 3000, places=2)
		self.assertEqual(by["لافتة"]["state"], "waiting")
		c = next(x for x in data["customers"] if x["customer"] == cust)
		self.assertEqual((c["active"], c["waiting"], c["done"]), (1, 1, 2))
		# the advance paid before رقمي is deducted when the job is delivered
		inv = frappe.get_doc("Sales Invoice", _deliver(by["مطوية"]["id"]))
		self.assertAlmostEqual(flt(inv.outstanding_amount), 4000, places=2)
		# a payment goes to the oldest debt; deleting the past job reverses its debt
		api.record_payment(cust, 10000, "Cash")
		pw = by["هوية بصرية"]["id"]
		projects.delete_past_work(pw)
		self.assertFalse(frappe.db.exists("Past Work", pw))

	def test_bad_rows_save_nothing(self):
		before = frappe.db.count("Past Work")
		with self.assertRaises(frappe.ValidationError):
			projects.save_past_works(json.dumps([
				{"customer": "عميل سابق ب", "phone": "0555123456", "customer_type": "Individual", "title": "أ", "amount": 100, "state": "done"},
				{"customer": "عميل سابق ب", "title": "ب", "amount": 100, "paid": 500, "state": "done"}], ensure_ascii=False))
		self.assertEqual(frappe.db.count("Past Work"), before)

	def test_options_from_board_and_existing_customer(self):
		data = projects.projects()
		cols = data["stages"]["columns"]
		self.assertTrue(cols)
		self.assertTrue(data["stages"]["waiting"])
		target = cols[-1]["id"]
		cid = api.save_customer({"customer_name": "عميل موجود للأعمال السابقة", "mobile_no": "0555123456", "customer_type": "Individual"})
		res = projects.save_past_works(json.dumps([
			{"customer": "اسم مختلف", "customer_id": cid, "title": "كتيّب", "amount": 5000, "state": "active", "column": target},
			{"customer": "عميل موجود للأعمال السابقة", "title": "ختم", "amount": 1000, "state": "active", "column": "عمود-غير-موجود"}], ensure_ascii=False))
		so1, so2 = res["rows"][0]["id"], res["rows"][1]["id"]
		self.assertEqual(frappe.db.get_value("Sales Order", so1, "customer"), cid)
		self.assertEqual(frappe.db.get_value("Sales Order", so1, "atelier_column"), target)
		# an unknown column falls back to the work column, and the same name reuses the existing customer
		self.assertEqual(frappe.db.get_value("Sales Order", so2, "customer"), cid)
		self.assertIn(frappe.db.get_value("Sales Order", so2, "atelier_column"), [c["id"] for c in cols])
		self.assertEqual(frappe.db.count("Customer", {"customer_name": "عميل موجود للأعمال السابقة"}), 1)

	def test_an_order_without_a_column_shows_the_one_the_board_puts_it_in(self):
		res = projects.save_past_works(json.dumps([{"customer": "عميل بلا عمود", "phone": "0555123456", "customer_type": "Individual",
			"title": "بلا عمود", "amount": 1000, "state": "active"}], ensure_ascii=False))
		name = res["rows"][0]["id"]
		frappe.db.set_value("Sales Order", name, "atelier_column", None)
		cfg = simple.get_config()
		names = {c["id"]: c["name"] for c in cfg["columns"]}
		row = next(p for p in projects.projects()["projects"] if p["id"] == name)
		self.assertTrue(row["column"])
		self.assertEqual(row["column"], names[simple.card(name)["column"]])

	def test_done_project_by_date(self):
		frappe.db.set_default("atelier_start_date", str(add_days(nowdate(), -20)))
		try:
			mode = api.all_modes()[0][0]
			day = str(add_days(nowdate(), -3))
			res = projects.save_past_works(json.dumps([
				{"customer": "عميل مشروع منجز", "phone": "0555123456", "customer_type": "Individual", "title": "مطوية بعد البداية", "amount": 6500, "paid": 3000, "mode": mode, "state": "done", "date": day},
				{"customer": "عميل مشروع منجز", "title": "شعار قبل البداية", "amount": 9000, "paid": 4000, "state": "done", "date": str(add_days(nowdate(), -60))},
				{"customer": "عميل مشروع منجز", "title": "جارٍ مدفوع الآن", "amount": 5000, "paid": 1000, "mode": mode, "state": "active"},
				{"customer": "عميل مشروع منجز", "title": "جارٍ مدفوع سابقًا", "amount": 4000, "paid": 500, "mode": projects.OLD_MODE, "state": "active"},
			], ensure_ascii=False))
			kinds = [r["kind"] for r in res["rows"]]
			self.assertEqual(kinds, ["sale", "past", "order", "order"])
			so = res["rows"][0]["id"]
			self.assertEqual(str(frappe.db.get_value("Sales Order", so, "transaction_date")), day)
			inv = frappe.get_doc("Sales Invoice", frappe.db.get_value("Sales Invoice Item", {"sales_order": so, "docstatus": 1}, "parent"))
			self.assertEqual(str(inv.posting_date), day)
			self.assertAlmostEqual(flt(inv.outstanding_amount), 3500, places=2)
			pe = frappe.db.get_value("Payment Entry", {"atelier_order": so, "docstatus": 1}, "name")
			self.assertEqual(str(frappe.db.get_value("Payment Entry", pe, "posting_date")), day)
			# the advance taken now is a payment; the one taken before the program is not
			live = res["rows"][2]["id"]
			self.assertTrue(frappe.db.exists("Payment Entry", {"atelier_order": live, "docstatus": 1}))
			was = res["rows"][3]["id"]
			self.assertFalse(frappe.db.exists("Payment Entry", {"atelier_order": was, "docstatus": 1}))
			cust = frappe.db.get_value("Customer", {"customer_name": "عميل مشروع منجز"})
			# debts: 3,500 left on the sale + 5,000 old debt; credits: 1,000 + 500 advances
			self.assertAlmostEqual(_bal(cust), 3500 + 5000 - 1000 - 500, places=2)
			self.assertFalse(frappe.flags.get("atelier_backdate"))
			with self.assertRaises(frappe.ValidationError):
				projects.save_past_works(json.dumps([{"customer": "عميل مشروع منجز", "title": "بلا طريقة", "amount": 100, "paid": 50, "state": "done", "date": day}], ensure_ascii=False))
		finally:
			frappe.db.set_default("atelier_start_date", None)
