"""Setup wizard: steps detected from data, skip and hide remembered, boot flag follows."""

import unittest
from uuid import uuid4

import frappe

from atelier import setup_wizard


class TestSetupWizard(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("sw")
		# a saved default stays in the cache after a rollback, so forget it before and after
		frappe.defaults.clear_defaults_cache("__default")
		frappe.db.set_default("atelier_setup", "{}")

	def tearDown(self):
		frappe.db.rollback(save_point="sw")
		frappe.defaults.clear_defaults_cache("__default")

	def step(self, key):
		return next(s for s in setup_wizard.setup_status()["steps"] if s["key"] == key)

	def test_services_done_once_one_has_a_price(self):
		frappe.db.sql("update `tabItem Price` set selling=0")
		self.assertFalse(self.step("services")["done"])
		item = frappe.get_doc(dict(doctype="Item", item_code="T-" + uuid4().hex[:8], item_group=frappe.db.get_value("Item Group", {"is_group": 0}),
			stock_uom="Nos", is_stock_item=0, is_sales_item=1)).insert(ignore_permissions=True)
		self.assertFalse(self.step("services")["done"])
		frappe.get_doc(dict(doctype="Item Price", item_code=item.name, price_list=frappe.db.get_value("Price List", {"selling": 1}), price_list_rate=500)).insert(ignore_permissions=True)
		self.assertTrue(self.step("services")["done"])

	def test_status_skip_hide(self):
		frappe.db.sql("update `tabItem Price` set selling=0")  # at least one essential step is left, whatever the site holds
		r = setup_wizard.setup_status()
		self.assertEqual(len(r["steps"]), 8)
		open_ = [s["key"] for s in r["steps"] if not s["done"] and not s["optional"]]
		self.assertIn("services", open_)
		self.assertTrue(setup_wizard.pending())
		for k in open_:
			setup_wizard.setup_skip(k)
		self.assertTrue(self.step("services")["skipped"])
		self.assertFalse(setup_wizard.pending())
		setup_wizard.setup_skip("services", 0)
		self.assertTrue(setup_wizard.pending())
		setup_wizard.setup_hide(1)
		self.assertFalse(setup_wizard.pending())
		with self.assertRaises(frappe.ValidationError):
			setup_wizard.setup_skip("nothing")
