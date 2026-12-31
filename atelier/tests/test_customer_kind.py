"""One choice about a customer: final client or مناولة. Person or company is read from the legal numbers."""

import base64
import json
import unittest

import frappe

from atelier import api, importer, offers, printing, projects, simple
from atelier.tests import rollback

FINAL, SUB = api.PRICE_LISTS["Individual"], api.PRICE_LISTS["Company"]


def _dumps(data):
	return json.dumps(data, ensure_ascii=False)


class TestCustomerKind(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("customer_kind")

	def tearDown(self):
		rollback("customer_kind")

	def card(self, name):
		return frappe.db.get_value("Customer", name, ["customer_type", "default_price_list", "tax_id", "atelier_rc", "atelier_nis", "atelier_ai"], as_dict=True)

	def save(self, name=None, **more):
		return simple.save_customer2(_dumps({"name": name, "customer_name": more.pop("customer_name", "زبون النوع ZZ"), "mobile_no": "0555123456", **more}))

	def test_a_new_customer_needs_only_a_name_and_a_phone(self):
		card = self.card(self.save())
		self.assertEqual((card.customer_type, card.default_price_list), ("Individual", FINAL))
		self.assertEqual(self.card(self.save(customer_name="مطبعة ZZ", relation="subcontract")).default_price_list, SUB)

	def test_any_legal_number_makes_a_company_and_prints_it(self):
		for key, field in (("rc", "atelier_rc"), ("nif", "tax_id"), ("nis", "atelier_nis"), ("ai", "atelier_ai")):
			name = self.save(customer_name=f"مؤسسة {key} ZZ", **{key: "123 ZZ"})
			card = self.card(name)
			self.assertEqual((card.customer_type, card[field]), ("Company", "123 ZZ"))
			self.assertEqual(printing._party(frappe._dict(doctype="Sales Order", customer=name))[{"nif": "tax_id"}.get(key, key)], "123 ZZ")

	def test_a_person_becomes_a_company_and_a_company_stays_one(self):
		name = self.save(relation="subcontract")
		self.save(name, relation="subcontract", rc="RC-1", nif="N-1")
		card = self.card(name)
		self.assertEqual((card.customer_type, card.atelier_rc, card.tax_id, card.default_price_list), ("Company", "RC-1", "N-1", SUB))
		# an existing company without numbers, or whose numbers are emptied, is not turned into a person
		self.save(name, relation="subcontract")
		self.assertEqual((self.card(name).customer_type, self.card(name).atelier_rc), ("Company", None))

	def order(self, **new):
		return simple.quick_order(_dumps({"new_customer": {"name": "زبون داخل الطلب ZZ", "phone": "0555123456", **new}, "subject": "عمل ZZ",
			"lines": [{"text": "بطاقات", "qty": 1, "rate": 1000}]}))["sales_order"]

	def test_the_order_window_keeps_the_choice(self):
		so = frappe.get_doc("Sales Order", self.order(relation="subcontract"))
		self.assertEqual((so.selling_price_list, self.card(so.customer).default_price_list, self.card(so.customer).customer_type), (SUB, SUB, "Individual"))

	def test_the_order_window_without_a_choice_is_a_final_client(self):
		self.assertEqual(frappe.db.get_value("Sales Order", self.order(), "selling_price_list"), FINAL)

	def test_a_quote_keeps_the_choice(self):
		offer = offers.save_sales_offer({"new_customer": {"name": "زبون داخل العرض ZZ", "phone": "0555123456", "relation": "subcontract"},
			"subject": "عرض ZZ", "lines": [{"text": "بطاقات", "qty": 1, "rate": 1000}]})
		self.assertEqual(offer["customer"]["price_kind"], "Company")
		self.assertEqual(frappe.db.get_value("Quotation", offer["name"], "selling_price_list"), SUB)

	def test_past_works_keep_the_choice(self):
		projects.save_past_works(_dumps([{"customer": f"عميل سابق {r} ZZ", "phone": "0555123456", "relation": r, "title": "عمل", "amount": 1000, "state": "active"}
			for r in ("final", "subcontract")]))
		self.assertEqual([frappe.db.get_value("Customer", {"customer_name": f"عميل سابق {r} ZZ"}, "default_price_list") for r in ("final", "subcontract")], [FINAL, SUB])

	def test_the_recent_customers_know_their_kind(self):
		name = self.save(relation="subcontract")
		self.assertEqual({r.name: r.relation for r in api.customers()}[name], "subcontract")

	def test_merge_keeps_the_legal_numbers(self):
		person, company = self.save(customer_name="بطاقة بلا أرقام ZZ"), self.save(customer_name="بطاقة بأرقام ZZ", rc="RC-9", nif="N-9")
		simple.merge_customers(company, person)
		card = self.card(person)
		self.assertEqual((card.customer_type, card.atelier_rc, card.tax_id), ("Company", "RC-9", "N-9"))
		self.assertFalse(frappe.db.exists("Customer", company))

	def test_two_different_companies_do_not_merge(self):
		a, b = self.save(customer_name="مؤسسة أ ZZ", nif="N-1"), self.save(customer_name="مؤسسة ب ZZ", nif="N-2")
		with self.assertRaises(frappe.ValidationError):
			simple.merge_customers(a, b)
		self.assertTrue(frappe.db.exists("Customer", a))

	def import_file(self, header, rows):
		from frappe.utils.xlsxutils import make_xlsx

		return importer.import_run("customers", base64.b64encode(make_xlsx([header] + rows, "x").getvalue()).decode())

	def test_the_customers_file_old_and_new(self):
		self.import_file(["الاسم", "الهاتف", "نوع العميل (نهائي/مناولة)", "RC"], [["استيراد مناولة ZZ", "0555900001", "مناولة", ""], ["استيراد بسجل ZZ", "0555900002", "", "RC-5"]])
		self.import_file(["الاسم", "الهاتف", "النوع (فرد/مؤسسة)"], [["استيراد قديم ZZ", "0555900003", "مؤسسة"]])
		got = {n: self.card(frappe.db.get_value("Customer", {"customer_name": n})) for n in ("استيراد مناولة ZZ", "استيراد بسجل ZZ", "استيراد قديم ZZ")}
		self.assertEqual([(c.customer_type, c.default_price_list) for c in got.values()], [("Individual", SUB), ("Company", FINAL), ("Company", FINAL)])
