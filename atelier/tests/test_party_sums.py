"""The figures of a customer or a supplier must be the same on every page."""
import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_days, flt, nowdate

from atelier import api, simple


class TestPartySums(IntegrationTestCase):
	def setUp(self):
		frappe.set_user("Administrator")

	def test_customer_page_equals_list_and_money(self):
		money = {d.get("customer") or d.get("name"): d for d in simple.money3()["debtors"]}
		for row in simple.customers2()["rows"]:
			if row.balance is None:
				continue
			page = api.customer(row.name)
			c = page["commercial"]
			self.assertAlmostEqual(c["total"], row.balance, 2, row.name)
			self.assertAlmostEqual(page["running_left"], row.unbilled, 2, row.name)
			if row.name in money:
				self.assertAlmostEqual(money[row.name]["amount"], row.balance, 2, row.name)

	def test_supplier_page_equals_list_beyond_the_listed_rows(self):
		company = api._company()
		supplier = frappe.get_doc({"doctype": "Supplier", "supplier_name": "PS " + frappe.generate_hash(length=8),
			"supplier_group": frappe.db.get_value("Supplier Group", {"is_group": 0})}).insert().name
		account = frappe.db.get_value("Account", {"company": company, "account_type": "Payable", "is_group": 0})
		for i in range(103):
			frappe.get_doc({"doctype": "Purchase Invoice", "supplier": supplier, "company": company, "credit_to": account,
				"posting_date": nowdate(), "due_date": add_days(nowdate(), 3), "grand_total": 10, "outstanding_amount": 10,
				"docstatus": 1, "name": f"PS-{supplier}-{i}"}).db_insert()
		listed = next(r for r in simple.suppliers2()["rows"] if r.name == supplier)
		page = simple.supplier2(supplier)
		self.assertEqual(flt(listed.owe), 1030)
		self.assertEqual(page["owe"], 1030)
		self.assertEqual(page["year_bought"], 1030)
