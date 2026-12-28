"""The statements: the last balance, the total and the amount at the top are one figure, and a document is told by the number printed on it."""

import json
import re
import unittest
from unittest.mock import patch

import frappe
from frappe.utils import add_days, flt, nowdate

from atelier import api, simple
from atelier.printing import short_ref
from atelier.tests.test_finance_paths import _deliver


def _order(price, advance=0, customer=None):
	"""On a customer of its own: a statement tells everything the account holds."""
	customer = customer or api.save_customer({"customer_name": f"Statement ZZ {frappe.generate_hash(length=6)}", "mobile_no": "0555000111", "customer_type": "Company"})
	return simple.quick_order(json.dumps({"customer": customer, "subject": "Affiches", "lines": [{"text": "Affiches A3", "qty": 1, "rate": price}],
		"advance": advance, "mode": "Cash"}))["sales_order"]


def _text(html):
	html = re.sub(r"<style.*?</style>", "", html, flags=re.S)
	return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html))


class TestStatements(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("statements")
		self.settings = simple.doc_settings()

	def tearDown(self):
		frappe.form_dict.pop("lang", None)
		frappe.db.rollback(save_point="statements")
		frappe.clear_cache()

	def page(self, run, *args, lang="fr", **kwargs):
		"""(what the template was given, the page) — without making the PDF itself."""
		frappe.form_dict.lang = lang
		seen, render = {}, frappe.render_template

		def spy(template, context=None, *a, **k):
			seen.update(context or {})
			return render(template, context, *a, **k)

		with patch.object(frappe, "render_template", spy), patch("frappe.utils.pdf.get_pdf", lambda html, *a, **k: seen.update(html=html) or b"%PDF"):
			run(*args, **kwargs)
		return frappe._dict(seen), _text(seen["html"])

	def test_a_receipt_for_two_invoices_is_one_line(self):
		first = _order(1000)
		who = frappe.db.get_value("Sales Order", first, "customer")
		second = _order(500, customer=who)
		invoices = [_deliver(first), _deliver(second)]
		api.record_payment(who, 1200, "Cash")
		# as ERPNext books a payment made with a reference for each invoice: one entry for each of them
		entry = frappe.get_doc("GL Entry", {"party": who, "voucher_type": "Payment Entry", "is_cancelled": 0})
		entry.db_set({"credit": 1000}, update_modified=False)
		part = frappe.copy_doc(entry)
		part.update({"credit": 200, "name": f"{entry.name}-2"})
		part.db_insert()
		frappe.db.set_value("GL Entry", part.name, "creation", entry.creation, update_modified=False)
		seen, text = self.page(api.statement_pdf, who)
		paid = [r for r in seen.rows if r.voucher_type == "Payment Entry"]
		self.assertEqual([(r.credit, r.balance) for r in paid], [(1200, 300)])
		self.assertEqual((seen.debit, seen.credit, seen.grand), (1500, 1200, ("Solde dû", 300)))
		for name in (*invoices, paid[0].voucher_no):
			self.assertIn(short_ref(name), text)
			self.assertNotIn(name, text)

	def test_the_amount_owed_is_named_for_what_it_covers(self):
		so = _order(1000, advance=400)
		who = frappe.db.get_value("Sales Order", so, "customer")
		full, text = self.page(api.statement_pdf, who)
		self.assertEqual(full.grand, ("Solde dû", 600))
		self.assertEqual([v for _k, v in full.before_total], [-400, 1000])
		self.assertIn("Travaux non encore facturés", text)
		self.assertIn(f"Bon {short_ref(so)}", text)
		books, text = self.page(api.statement_pdf, who, mode="ledger")
		self.assertEqual(books.grand, ("Crédit du client", 400))  # the books alone hold only the advance
		self.assertNotIn("Travaux non encore facturés", text)
		short, _text_ = self.page(api.statement_pdf, who, mode="summary", lang="ar")
		self.assertEqual(short.grand, ("عليه الآن", 600))
		self.assertEqual(sum(v for _k, v in short.before_total[:3]), -400)
		self.assertEqual(short.last_paid.credit, 400)
		_deliver(so)
		past, _text_ = self.page(api.statement_pdf, who, add_days(nowdate(), -30), add_days(nowdate(), -1))
		self.assertEqual((past.grand, past.rows), (("Compte soldé", 0), []))

	def test_opening_balance_is_carried(self):
		so = _order(1000)
		who = frappe.db.get_value("Sales Order", so, "customer")
		inv = _deliver(so)
		frappe.db.set_value("GL Entry", {"voucher_no": inv}, "posting_date", add_days(nowdate(), -40))
		seen, text = self.page(api.statement_pdf, who, add_days(nowdate(), -10), nowdate())
		self.assertEqual((seen.opening, seen.rows, seen.grand), (1000, [], ("Solde dû", 1000)))
		self.assertIn("Solde antérieur", text)
		seen, _t = self.page(api.statement_pdf, who, add_days(nowdate(), -60), add_days(nowdate(), -20))
		self.assertTrue(seen.grand[0].startswith("Solde dû au "))

	def test_supplier_statement_has_the_supplier_number_and_what_is_left(self):
		_order(1000, advance=1000)  # money in the fund to pay with
		sup = simple.save_supplier(json.dumps({"supplier_name": "Statement supplier ZZ", "phone": "0550000009", "address": "Rue Exemple"}))
		inv = simple.create_supplier_invoice(sup, "Papier <b>couché</b>", 900, bill_no="F-118")
		simple.pay_supplier(inv if isinstance(inv, str) else inv["invoice"], "Cash", 250)
		for lang, owed in (("fr", "Reste dû au fournisseur"), ("ar", "الباقي للمورد")):
			seen, text = self.page(api.supplier_statement_pdf, sup, lang)
			self.assertEqual(seen.grand, (owed, 650))
			self.assertEqual([flt(r.balance) for r in seen.rows], [900, 650])
			for part in ("F-118", "0550000009", "Rue Exemple"):
				self.assertIn(part, text)
			self.assertNotIn("<b>couché", seen.html)

	def test_situation_is_one_table_that_adds_up(self):
		first = _order(1000, advance=400)
		who = frappe.db.get_value("Sales Order", first, "customer")
		second = _order(500, customer=who)
		frappe.db.set_value("Sales Order", first, "atelier_subject", "<i>Affiches</i>")
		seen, text = self.page(api.situation_pdf, who, json.dumps([first, second]), "fr")
		self.assertEqual((seen.total, seen.covered), (150000, 40000))
		self.assertEqual(seen.html.count('class="lines"'), 1)
		self.assertNotIn("<i>Affiches", seen.html)
		for name in (first, second):
			self.assertIn(short_ref(name), text)

	def test_no_place_to_sign_unless_asked(self):
		so = _order(1000)
		who = frappe.db.get_value("Sales Order", so, "customer")
		runs = ((api.statement_pdf, who), (api.situation_pdf, who, json.dumps([so]), "fr"))
		for run in runs:
			self.assertNotIn("Cachet et signature", self.page(*run)[1])
		simple.save_doc_settings(json.dumps({**self.settings, "sign": 1}))
		for run in runs:
			self.assertIn("Cachet et signature", self.page(*run)[1])
