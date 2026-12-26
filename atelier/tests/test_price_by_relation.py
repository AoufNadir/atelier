"""The customer's relation (final client or subcontract) picks the selling price, never whether they are a person or a company."""

import base64
import json
import unittest
from io import StringIO
from contextlib import redirect_stdout

import frappe

from atelier import api, importer, materials, offers, simple
from atelier.tests import rollback

FINAL, SUB = api.PRICE_LISTS["Individual"], api.PRICE_LISTS["Company"]


class TestPriceByRelation(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("price_relation")
		self.company = self.customer("شركة نهائية ZZ", "Company", "final")
		self.person = self.customer("شخص مناولة ZZ", "Individual", "subcontract")
		self.item = api.create_item(json.dumps({"item_name": "خدمة سعرين ZZ", "uom": "قطعة", "price_individual": 100, "price_company": 70}))["item_code"]

	def tearDown(self):
		rollback("price_relation")

	def customer(self, name, kind, relation=None):
		return api.save_customer({"customer_name": name, "mobile_no": "0555123456", "customer_type": kind, **({"relation": relation} if relation else {})})

	def default(self, name):
		return frappe.db.get_value("Customer", name, "default_price_list")

	def test_the_relation_picks_the_list(self):
		self.assertEqual((self.default(self.company), self.default(self.person)), (FINAL, SUB))
		self.assertEqual((api._price_kind(self.company), api._price_kind(self.person)), ("Individual", "Company"))
		# a customer without a stated relation is a final client
		self.assertEqual(self.default(self.customer("بلا علاقة ZZ", "Company")), FINAL)

	def test_changing_the_relation_changes_the_list(self):
		api.save_customer({"name": self.company, "customer_name": "شركة نهائية ZZ", "mobile_no": "0555123456", "customer_type": "Company", "relation": "subcontract"})
		self.assertEqual(self.default(self.company), SUB)
		# saving other fields keeps the relation and its list
		api.save_customer({"name": self.company, "customer_name": "شركة نهائية ZZ", "mobile_no": "0555123457", "customer_type": "Company"})
		self.assertEqual(self.default(self.company), SUB)

	def order(self, customer):
		return api.create_order(json.dumps({"customer": customer, "subject": "عمل ZZ", "confirm": False, "delivery_date": str(frappe.utils.add_days(None, 3)),
			"items": [{"item_code": self.item, "qty": 2, "rate": 100}]}))

	def test_orders_follow_it_and_a_draft_follows_its_new_customer(self):
		name = self.order(self.person)["sales_order"]
		self.assertEqual(frappe.db.get_value("Sales Order", name, "selling_price_list"), SUB)
		simple.update_card(name, json.dumps({"customer": self.company}))
		self.assertEqual(frappe.db.get_value("Sales Order", name, "selling_price_list"), FINAL)

	def test_the_order_window_and_the_picker_know_it(self):
		self.assertEqual(simple.customer_credit(self.person)["price_kind"], "Company")
		self.assertEqual(simple._client(self.company)["price_kind"], "Individual")
		self.assertEqual({r.name: r.relation for r in api.customers(q="مناولة ZZ")}[self.person], "subcontract")

	def test_the_offer_margin_follows_it(self):
		from atelier import calculator

		m = calculator.margins()
		self.assertEqual(offers.sales_offer_cost("[]", "Company")["margin"], m["Company"])
		self.assertEqual(offers.sales_offer_cost("[]", "Individual")["margin"], m["Individual"])

	def test_the_page_gets_both_prices(self):
		row = next(i for i in materials.services_overview()["items"] if i["item_code"] == self.item)
		self.assertEqual((row["price_individual"], row["price_company"], row["cost"]), (100, 70, None))

	def test_the_report_names_only_those_who_change_and_writes_nothing(self):
		before = self.default(self.company)
		out = StringIO()
		with redirect_stdout(out):
			api.price_switch_report()
		text = out.getvalue()
		self.assertIn("شركة نهائية ZZ: مناولة -> زبون نهائي", text)
		self.assertIn("شخص مناولة ZZ: زبون نهائي -> مناولة", text)
		self.assertEqual(self.default(self.company), before)

	def test_an_old_excel_template_still_reads(self):
		from frappe.utils.xlsxutils import make_xlsx

		for heads in (["سعر الأفراد", "سعر المؤسسات"], ["سعر الزبون النهائي", "سعر المناولة"]):
			cols = importer._kind("services")[1]
			row = [c[0] for c in cols]
			row[[c[1] for c in cols].index("price_individual")], row[[c[1] for c in cols].index("price_company")] = heads
			rows = importer._rows("services", base64.b64encode(make_xlsx([row, importer.EXAMPLES["services"]], "x").getvalue()).decode())
			self.assertEqual((float(rows[0]["price_individual"]), float(rows[0]["price_company"])), (15, 12))
