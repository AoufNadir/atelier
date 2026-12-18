"""French documents: title, amount in words, the service's French name; French is the default."""

import unittest

import frappe

from atelier import printing
from atelier.tests.test_finance_paths import _deliver, _order


class TestPrintFr(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("pfr")

	def tearDown(self):
		frappe.form_dict.pop("lang", None)
		frappe.db.rollback(save_point="pfr")

	def test_words(self):
		self.assertIn("mille", printing.tafqit(1500, "fr").lower())
		self.assertIn("6 000,00", printing.dz_money(6000, "fr").replace(" ", " ").replace("\xa0", " "))

	def test_invoice_french(self):
		inv = frappe.get_doc("Sales Invoice", _deliver(_order(1000)))
		frappe.db.set_value("Customer", inv.customer, "atelier_doc_lang", "ar")
		self.assertEqual(printing.doc_lang(inv), "fr")
		frappe.form_dict.lang = "ar"
		self.assertEqual(printing.doc_lang(inv), "ar")
		frappe.form_dict.lang = "fr"
		c = printing.print_context(inv)
		self.assertEqual(c["lang"], "fr")
		self.assertIn("Facture", c["title"])
		self.assertIn("Facture", frappe.get_print("Sales Invoice", inv.name, doc=inv))
		# a real service row shows its French name
		code = inv.items[0].item_code
		frappe.db.set_value("Item", code, "atelier_name_fr", "Carte de visite")
		self.assertEqual(printing.item_name(frappe._dict(item_code=code, item_name="x"), "fr"), "Carte de visite")
		self.assertEqual(printing.item_name(frappe._dict(item_code=code, item_name="x"), "ar"), "x")
