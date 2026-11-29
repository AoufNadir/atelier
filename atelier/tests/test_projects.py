"""Projects page and the jobs that existed before رقمي."""

import json
import unittest

import frappe
from erpnext.accounts.utils import get_balance_on
from frappe.utils import add_days, flt, nowdate

from atelier import api, projects
from atelier.tests.test_finance_paths import _deliver


def _bal(c):
	return flt(get_balance_on(party_type="Customer", party=c, company=api._company()))


class TestProjects(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("proj")

	def tearDown(self):
		frappe.db.rollback(save_point="proj")

	def test_past_works(self):
		old = str(add_days(nowdate(), -60))
		res = projects.save_past_works(json.dumps([
			{"customer": "عميل سابق اختبار", "title": "هوية بصرية", "amount": 45000, "paid": 0, "state": "done", "date": old, "image": "/files/x.png"},
			{"customer": "عميل سابق اختبار", "title": "شعار", "amount": 18000, "paid": 18000, "state": "done", "date": old},
			{"customer": "عميل سابق اختبار", "title": "مطوية", "amount": 7000, "paid": 3000, "state": "active"},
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
				{"customer": "عميل سابق ب", "title": "أ", "amount": 100, "state": "done"},
				{"customer": "عميل سابق ب", "title": "ب", "amount": 100, "paid": 500, "state": "done"}], ensure_ascii=False))
		self.assertEqual(frappe.db.count("Past Work"), before)
