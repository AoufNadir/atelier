"""What a purchase is, read from its words. Test site only; every test is rolled back."""
import json
import unittest
from uuid import uuid4

import frappe
from frappe.utils import nowdate

from atelier import api, costing, expenses, gear, purchase_kind, simple
from atelier.tests import rollback
from atelier.tests.test_finance_paths import _order


class TestPurchaseKind(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self.company = api._company()
		expenses.install()
		gear.setup(self.company)
		frappe.db.commit()
		frappe.db.savepoint("purchase_kind")
		frappe.db.set_default("atelier_list_purchase_words", "")
		frappe.db.set_default("atelier_list_gear_kinds", "")
		frappe.db.set_default(gear.FROM_KEY, "30000")

	def tearDown(self):
		rollback("purchase_kind")
		frappe.local.message_log = []

	def kind(self, text, amount=5000):
		said = purchase_kind.Reader(self.company).read(text, amount)
		return said and said["kind"]

	def test_the_first_known_word_decides(self):
		for kind, lines in {
			"as": ["ماكينة SKY CUT", "تكملة الباقي لمكينة SKY CUT", "Presse à chaud", "Mini PC + écran", "bureau Réception", "كراسي", "Machne a coudre", "Écran LED"],
			"fit": ["Cable SKY CUT", "Câble machin skycut 5m", "كابل لماكينة القص", "تسبيق تركيب الزجاج", "SPOT LED", "BA13", "2 câbles", "مسطرة", "Caisse à outils", "Clé Wifi", "Flash Disque 16gb"],
			"mat": ["شراء سلعة للطباعة", "Autocollant", "Papier A4 pour imprimante", "ورق للطابعة", "Cartouche imprimante"],
			"ex": ["in drive", "indrive", "Transport machine", "نقل الماكينة", "quittance impot", "غداء", "قفازات", "produits menage"],
			"sub": ["GPT PLUS", "Abonnement Canva", "إنترنت جانفي", "flexy"],
			"pre": ["دفع كراء المحل لسنة كاملة", "loyer"],
		}.items():
			for line in lines:
				self.assertEqual(self.kind(line), kind, line)

	def test_what_the_words_do_not_say_is_left_alone(self):
		for line in ("لوازم", "", "150", "ONE STORE", "Pièce pour machine", "زيت لماكينة", "panier", "تسبيق"):
			self.assertIsNone(self.kind(line), line)

	def test_the_amount_speaks_only_in_doubt(self):
		self.assertEqual([self.kind("Router", n) for n in (9000, 45000)], ["fit", "as"])
		self.assertEqual([self.kind("كرسي", n) for n in (900, 45000)], ["as", "as"])
		self.assertEqual([self.kind("Câble", n) for n in (900, 45000)], ["fit", "fit"])

	def test_the_list_is_the_workshops(self):
		rows = simple.custom_list("purchase_words")
		out = simple.save_list("purchase_words", json.dumps([dict(rows[0], words="câble"), {"name": "هدايا", "kind": "ex", "words": "كرسي هدية"}]))
		self.assertEqual([r["kind"] for r in out], ["fit", "ex"])
		self.assertEqual([self.kind(t) for t in ("câble", "زجاج", "كرسي هدية", "كرسي")], ["fit", None, "ex", "as"])
		simple.save_list("purchase_words", "[]")
		gear.setup(self.company)
		self.assertEqual((simple.custom_list("purchase_words"), self.kind("câble")), ([], None))
		# a list cannot name an account of another kind
		made = simple.save_list("purchase_words", json.dumps([{"name": "x", "kind": "as", "words": "a", "learned": 1, "account": gear.fit(self.company)}]))
		self.assertNotIn("account", made[0])

	def test_a_correction_is_learned_and_can_be_taken_back(self):
		_order(5000, advance=5000)
		fit, tools = gear.fit(self.company), gear.tools(self.company)
		self.assertEqual(purchase_kind.guess("Cable SKY CUT", 500), fit)
		book = lambda text, account: expenses.book(str(uuid4()), text, 50, account, "cash", nowdate())
		before = simple.custom_list("purchase_words")
		book("Cable SKY CUT", fit)
		self.assertEqual(simple.custom_list("purchase_words"), before)  # the guess was right: nothing to learn
		journal = book("Cable SKY CUT 5m", tools)
		self.assertIn(journal, purchase_kind.decided(self.company))
		self.assertEqual([purchase_kind.guess(t, 1) for t in ("cable sky cut", "Cable LED")], [tools, fit])
		book("Cable SKY CUT 7m", tools)  # the phrase stands once
		learned = [r for r in simple.custom_list("purchase_words") if r.get("learned")]
		self.assertEqual([(r["account"], r["words"]) for r in learned], [(tools, "Cable SKY CUT")])
		book("Cable SKY CUT", fit)  # the last word wins: back to what the lists say by themselves
		self.assertEqual(simple.custom_list("purchase_words"), before)
		book("Cable SKY CUT", tools)
		# one line does not turn round a word the lists know
		book("Câble", tools)
		self.assertEqual(purchase_kind.guess("Câble", 1), fit)
		simple.save_list("purchase_words", json.dumps([r for r in simple.custom_list("purchase_words") if not r.get("learned")]))
		self.assertEqual(simple.custom_list("purchase_words"), before)

	def test_fitting_out_is_no_monthly_cost(self):
		self.assertFalse(costing.kinds()[gear.fit(self.company)]["monthly"])
		self.assertNotEqual(gear.fit(self.company), gear.tools(self.company))

	def test_staff_are_offered_only_their_accounts(self):
		manager, role = simple._is_manager, simple.app_role
		try:
			simple._is_manager, simple.app_role = lambda *a: False, lambda *a: "sales"
			self.assertEqual(purchase_kind.guess("ماكينة", 900000), "")
			self.assertEqual(purchase_kind.guess("Câble", 900), gear.fit(self.company))
			words = simple.custom_list("purchase_words")
			self.assertRaises(frappe.PermissionError, simple.save_list, "purchase_words", "[]")
			self.assertEqual(simple.custom_list("purchase_words"), words)
		finally:
			simple._is_manager, simple.app_role = manager, role
