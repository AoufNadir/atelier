import unittest

import frappe
from frappe.utils import add_days, getdate, nowdate

from atelier.quick_order import read_order_line as quick_order


class TestQuickOrder(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		from atelier import api

		self.cust = api.save_customer({"customer_name": "Quick Order Client ZZ", "mobile_no": "0555123456", "customer_type": "Company"})

	def tearDown(self):
		frappe.delete_doc("Customer", self.cust, force=1, ignore_permissions=True)
		frappe.db.commit()

	def test_known_customer_qty_total_and_day(self):
		r = quick_order("500 بطاقة لQuick Order Client ZZ غدا 4,500")
		self.assertEqual(r["customer"].name, self.cust)
		self.assertEqual((r["qty"], r["total"]), (500, 4500))
		self.assertEqual(r["due"], str(add_days(getdate(nowdate()), 1)))
		self.assertTrue(r["ready"])

	def test_new_customer_after_the_preposition(self):
		r = quick_order("لافتة 3x1 لمطعم الواحة ZZ بعد 3 أيام")
		self.assertIsNone(r["customer"])
		self.assertEqual(r["new_customer"], "مطعم الواحة ZZ")
		self.assertEqual(r["size"], "3x1")
		self.assertEqual(r["due"], str(add_days(getdate(nowdate()), 3)))

	def test_plain_search_text_is_not_an_order(self):
		self.assertFalse(quick_order("Quick Order").get("ready"))

	def test_order_saving_endpoint_is_not_shadowed(self):
		# the new-order window saves through api.quick_order(data): the line reader must not take its name
		from atelier import api, simple

		self.assertIs(api.quick_order, simple.quick_order)
		self.assertTrue(callable(api.read_order_line))
