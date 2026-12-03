import json
import unittest

import frappe
from frappe.utils import flt

from atelier import api, returns, simple


class TestPaymentCancelEffect(unittest.TestCase):
	"""The cancel form shows what will change before anything is done, and changes nothing itself."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("pce_t")
		self.cust = api.save_customer({"customer_name": "Cancel Effect ZZ", "customer_type": "Company", "mobile_no": "0555000111"})

	def tearDown(self):
		frappe.db.rollback(save_point="pce_t")
		frappe.local.message_log = []

	def test_effect_lists_debt_and_box_before_and_after(self):
		so = simple.quick_order(json.dumps({"customer": self.cust, "subject": "أثر", "lines": [{"text": "x", "qty": 1, "rate": 3000}],
			"advance": 1000, "mode": "Cash"}, ensure_ascii=False))["sales_order"]
		pe = frappe.get_all("Payment Entry", {"party": self.cust, "docstatus": 1}, pluck="name")
		self.assertEqual(len(pe), 1, so)
		e = returns.payment_cancel_effect(pe[0])
		self.assertIsNone(e["blocked"])
		self.assertEqual(flt(e["amount"]), 1000)
		debt = next(r for r in e["rows"] if r["up"] and not r.get("doc"))
		self.assertAlmostEqual(debt["after"] - debt["before"], 1000)
		box = next(r for r in e["rows"] if not r["up"])
		self.assertAlmostEqual(box["before"] - box["after"], 1000)
		# reading the effect changes nothing
		self.assertEqual(frappe.db.get_value("Payment Entry", pe[0], "docstatus"), 1)

	def test_a_cancelled_payment_is_reported_blocked(self):
		simple.quick_order(json.dumps({"customer": self.cust, "subject": "أثر", "lines": [{"text": "x", "qty": 1, "rate": 3000}],
			"advance": 500, "mode": "Cash"}, ensure_ascii=False))
		pe = frappe.get_all("Payment Entry", {"party": self.cust, "docstatus": 1}, pluck="name")[0]
		returns.cancel_payment(pe, "اختبار")
		self.assertTrue(returns.payment_cancel_effect(pe)["blocked"])
