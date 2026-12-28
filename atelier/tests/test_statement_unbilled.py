import json
import unittest

import frappe

from atelier import api, simple


class TestStatementUnbilled(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("st_t")
		self.cust = api.save_customer({"customer_name": "Statement Test ZZ", "mobile_no": "0555123456", "customer_type": "Company"})

	def tearDown(self):
		frappe.db.rollback(save_point="st_t")
		frappe.local.message_log = []

	def test_unbilled_orders_are_listed_and_added_to_the_total(self):
		simple.quick_order(json.dumps({"customer": self.cust, "subject": "Carousel", "lines": [{"text": "a", "qty": 1, "rate": 6000}]}, ensure_ascii=False))
		captured = {}
		import frappe.utils.pdf as pdf

		orig = pdf.get_pdf
		pdf.get_pdf = lambda html, opts=None: captured.setdefault("html", html) and b"%PDF"
		try:
			frappe.form_dict.update({"lang": "fr"})
			api.statement_pdf(self.cust, mode="ledger")
			self.assertNotIn("Carousel", captured.pop("html"))
			api.statement_pdf(self.cust, mode="summary")
			summary = captured.pop("html")
			self.assertNotIn("Carousel", summary)
			self.assertIn("Travaux non encore facturés", summary)
			api.statement_pdf(self.cust)
			self.assertIn("Carousel", captured["html"])
		finally:
			pdf.get_pdf = orig
		html = captured["html"]
		self.assertIn("Travaux non encore facturés", html)
		self.assertIn("Solde dû", html)
		self.assertIn("6\u202f000,00", html)
