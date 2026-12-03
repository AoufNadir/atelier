import json
import unittest

import frappe
from frappe.utils import flt

from atelier import api, simple



class TestPriceBackToLater(unittest.TestCase):
	"""A confirmed order (nothing invoiced or delivered) can have a line's price put back to «later», then priced again."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("later_t")
		self.cust = api.save_customer({"customer_name": "Later Test ZZ", "mobile_no": "0555123456", "customer_type": "Company"})

	def tearDown(self):
		frappe.db.rollback(save_point="later_t")
		frappe.local.message_log = []

	def test_unprice_then_price_again(self):
		so = simple.quick_order(json.dumps({"customer": self.cust, "subject": "سعر", "lines": [
			{"text": "a", "qty": 1, "rate": 2000}, {"text": "b", "qty": 2, "rate": 500}]}, ensure_ascii=False))["sales_order"]
		self.assertEqual(frappe.db.get_value("Sales Order", so, "docstatus"), 1)
		lines = simple._card_lines(frappe.get_doc("Sales Order", so))
		lines[1]["rate"] = None
		simple.update_lines(so, json.dumps(lines, ensure_ascii=False))
		doc = frappe.get_doc("Sales Order", so)
		self.assertEqual(doc.docstatus, 1)
		self.assertEqual([i.atelier_price_pending for i in doc.items], [0, 1])
		self.assertEqual(flt(doc.grand_total), 2000)
		api.price_order(so, json.dumps({doc.items[1].name: 700}))
		doc.reload()
		self.assertEqual([i.atelier_price_pending for i in doc.items], [0, 0])
		self.assertEqual(flt(doc.grand_total), 3400)
