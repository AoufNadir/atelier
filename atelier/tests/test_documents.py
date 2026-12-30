"""The documents a client receives: one number, the rows add up, conditions the workshop wrote, no place to sign unless asked."""

import json
import re
import time
import unittest

import frappe
from frappe.utils import add_days, flt, formatdate, nowdate

from atelier import api, materials, printing, quotes, simple
from atelier.tests.test_finance_paths import _customer, _deliver, _order


def _html(doctype, name, lang="fr"):
	frappe.form_dict.lang = lang
	return frappe.get_print(doctype, name, f"{api.PRINT_FORMAT} — {doctype}")


class TestDocuments(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("docs")
		self.settings = simple.doc_settings()

	def tearDown(self):
		frappe.form_dict.pop("lang", None)
		frappe.db.rollback(save_point="docs")
		frappe.clear_cache()

	def save(self, **changes):
		return simple.save_doc_settings(json.dumps({**self.settings, **changes}))

	def test_one_short_number(self):
		for name, paper in (("SAL-ORD-2026-00057", "2026-00057"), ("ACC-SINV-2026-00003", "2026-00003"),
				("ACC-SINV-RET-2026-00003", "RET-2026-00003"), ("7", "7"), (None, "")):
			self.assertEqual(printing.short_ref(name), paper)
		so = _order(1000, advance=400)
		pay = frappe.db.get_value("Payment Entry Reference", {"reference_name": so}, "parent")
		html = _html("Payment Entry", pay)
		self.assertIn(f">{printing.short_ref(so)}<", html)
		self.assertNotIn(so, html)

	def test_receipt_tells_what_is_left(self):
		so = _order(1000, advance=400)
		pay = frappe.db.get_value("Payment Entry Reference", {"reference_name": so}, "parent")
		c = printing.print_context(frappe.get_doc("Payment Entry", pay))
		self.assertEqual([flt(r.amount) for r in c["settled"]], [400])
		self.assertEqual(c["left_after"], 600)
		# the rest is paid on the invoice: the first receipt, printed again, and the order both say so
		api.record_payment(frappe.db.get_value("Sales Order", so, "customer"), 250, "Cash", sales_order=so)
		self.assertEqual(printing.print_context(frappe.get_doc("Payment Entry", pay))["left_after"], 350)
		inv = _deliver(so)
		self.assertEqual(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount"), 350)
		api.record_payment(frappe.db.get_value("Sales Order", so, "customer"), 350, "Cash", sales_order=so)
		self.assertEqual(printing.print_context(frappe.get_doc("Payment Entry", pay))["left_after"], 0)
		self.assertEqual(printing.print_context(frappe.get_doc("Sales Order", so))["paid"], 1000)

	def test_a_supplier_receives_an_order_and_a_voucher(self):
		supplier = simple.save_supplier({"supplier_name": "Papeterie QA", "phone": "0555000111"})
		self.save(terms={"po": {"fr": ["Rappeler ce numéro"], "ar": ["اذكر رقم الأمر"]}})
		paper = materials.add_material("Papier QA", "ورقة", family="count")
		goods = materials.create_material_po(supplier, json.dumps([{"item_code": paper, "qty": 500, "rate": 22, "uom": "ورقة"}]), add_days(nowdate(), 3))
		html = printing.supplier_order(goods).get_data(as_text=True)
		for text in ("Commande fournisseur", printing.short_ref(goods), "Papeterie QA", formatdate(add_days(nowdate(), 3), "dd/MM/yyyy"), "À l’atelier", "11\u202f000,00", "Rappeler ce numéro"):
			self.assertIn(text, html)
		self.assertNotIn("Accord du fournisseur", html)
		work = simple.create_purchase_order(supplier, "Tirage offset <b>5000</b>", 38000)
		self.save(sign=1)
		html = printing.supplier_order(work, "ar").get_data(as_text=True)
		self.assertIn("قبول المورد", html)
		self.assertIn("خدمة", html)
		self.assertNotIn("في المطبعة", html)  # work done at the supplier is not delivered to our store
		frappe.get_doc("Purchase Order", work).cancel()
		self.assertRaises(frappe.PermissionError, printing.supplier_order, work)

		_order(6000, advance=5000)  # the fund can pay
		bill = simple.create_supplier_invoice(supplier, "Papier", 4500, bill_no="F-118")
		simple.pay_supplier(bill if isinstance(bill, str) else bill["invoice"], "Cash", 2000)
		pay = frappe.db.get_value("Payment Entry", {"party": supplier}, "name")
		self.save(two_receipts=1, sign=1)
		frappe.form_dict.lang = "fr"
		c = printing.print_context(frappe.get_doc("Payment Entry", pay))
		self.assertEqual((c["title"], [r.ref for r in c["settled"]], c["left_after"], c["party_label"]), ("Bon de paiement", ["F-118"], 2500, "Payé à"))
		html = _html("Payment Entry", pay, "ar")
		for text in ("نسخة المورد", "نسخة المطبعة", "استلمتُ المبلغ", "F-118"):
			self.assertIn(text, html)
		self.assertNotIn("نسخة العميل", html)

	def test_part_delivery_reads_on_the_note(self):
		from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note

		so = _order(1000, qty=10)
		notes = []
		for qty in (4, 3):
			dn = make_delivery_note(so)
			dn.items[0].qty = qty
			dn.insert()
			dn.submit()
			notes.append(dn.name)
			time.sleep(0.01)
		read = [next(iter(printing.print_context(frappe.get_doc("Delivery Note", n))["delivery"].values())) for n in notes]
		self.assertEqual([(x.ordered, x.before, x.left) for x in read], [(10, 0, 6), (10, 4, 3)])  # a later note does not change an earlier one

	def test_rows_add_up_to_the_total_with_tax_and_discount(self):
		self.save(tva=1, tva_rate=19)
		so = frappe.get_doc("Sales Order", _order(10000))
		self.assertEqual(so.grand_total, 11900)
		api._set_receipt_discount(so, 900)
		inv = frappe.get_doc("Sales Invoice", _deliver(so.name))
		self.assertEqual(inv.grand_total, 11000)
		rows = printing.print_context(inv)["before_total"]
		self.assertEqual(len(rows), 4)  # total, discount, before tax, tax
		self.assertAlmostEqual(rows[0][1] + rows[1][1], rows[2][1], places=2)
		self.assertAlmostEqual(rows[2][1] + rows[3][1], inv.grand_total, places=2)

	def test_conditions_are_the_managers_own(self):
		so = _order(1000)
		quote = quotes.card_quote(so)
		self.save(terms={})
		self.assertNotIn('class="terms"', _html("Quotation", quote))
		saved = self.save(terms={"devis": {"fr": ["Accord <b>écrit</b>", "  "], "ar": ["موافقة مكتوبة"]}, "unknown": {"fr": ["x"]}})
		self.assertEqual(saved["terms"], {"devis": {"ar": ["موافقة مكتوبة"], "fr": ["Accord <b>écrit</b>"]}})
		self.assertIn("Accord &lt;b&gt;écrit&lt;/b&gt;", _html("Quotation", quote))
		self.assertIn("موافقة مكتوبة", _html("Quotation", quote, "ar"))
		self.assertNotIn('class="terms"', _html("Sales Order", so))
		# a screen that does not send them leaves them alone; an emptied list stays empty
		simple.save_doc_settings(json.dumps({"tva": 0, "footer": ""}))
		self.assertEqual(simple.doc_settings()["terms"], saved["terms"])
		self.assertEqual(self.save(terms={"devis": {"fr": [], "ar": []}})["terms"], {})
		self.assertEqual(simple.doc_settings()["terms"], {})

	def test_place_to_sign_only_when_asked(self):
		so = _order(1000, advance=400)
		pay = frappe.db.get_value("Payment Entry Reference", {"reference_name": so}, "parent")
		self.save(sign=0, two_receipts=0)
		for dt, name in (("Sales Order", so), ("Payment Entry", pay)):
			self.assertNotRegex(_html(dt, name), r'class="sign(box)?"')
		self.save(sign=1, two_receipts=1)
		self.assertRegex(_html("Sales Order", so), 'class="sign"')
		html = _html("Payment Entry", pay)
		self.assertEqual((html.count('class="signbox"'), html.count('class="half"')), (2, 2))

	def test_quote_keeps_the_unit_and_size(self):
		so = simple.quick_order(json.dumps({"customer": _customer(), "subject": "x", "lines": [
			{"text": "Bâche", "unit": "م²", "width": 3, "height": 1, "pieces": 2, "rate": 900}]}))["sales_order"]
		name = quotes.card_quote(so)
		self.assertIn("3×1 m · 2 pièces", _html("Quotation", name))
		self.assertIn(">m²<", _html("Quotation", name))
		self.assertEqual(quotes.card_quote(so), name)

	def test_text_of_the_user_is_not_markup(self):
		so = frappe.get_doc("Sales Order", _order(1000))
		frappe.db.set_value("Customer", so.customer, "customer_name", "A & B <script>x</script>")
		html = _html("Sales Order", so.name)
		self.assertNotIn("<script>x", html)
		self.assertIn("A &amp; B", html)

	def test_preview_shows_unsaved_settings(self):
		before = frappe.db.get_default("atelier_docs")
		profile = json.dumps({**simple.workshop_profile(), "name_ar": "مطبعة جديدة", "name_fr": "Imprimerie neuve", "logo": "", "address": "Rue neuve"})
		docs = json.dumps({**self.settings, "tva": 1, "tva_rate": 9, "terms": {"facture": {"fr": ["Ligne neuve"], "ar": []}}})
		for lang in ("fr", "ar"):
			for kind in ("devis", "proforma", "bon", "bl", "facture", "recu", "po"):
				with self.subTest(kind=kind, lang=lang):
					html = printing.doc_preview(kind, lang, profile, docs)
					self.assertIn("Rue neuve", html)
					self.assertIsNone(re.search(r"\{\{|None<|Undefined", html))
					self.assertEqual("Ligne neuve" in html, kind == "facture" and lang == "fr")
		self.assertIn("TVA 9%", printing.doc_preview("facture", "fr", profile, docs))
		self.assertEqual(frappe.db.get_default("atelier_docs"), before)
		self.assertNotIn("atelier_paper", frappe.flags)
		self.assertRaises(Exception, printing.doc_preview, "other", "fr", profile, docs)


if __name__ == "__main__":
	unittest.main()
