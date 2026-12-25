"""One page of expenses and assets, and the capital it adds up to. Test site only; every test is rolled back."""
import io
import unittest
import zipfile
from uuid import uuid4

import frappe
from frappe.utils import add_days, nowdate

from atelier import api, capital, expenses, founding, partnership, simple
from atelier.tests import test_expense_kinds as kinds

DRIVE = "abcdefghijklmnopqrstuvwxyz12"


def _forget_choices():
	"""What the owner said about a journal stays in the cache after a rollback, and the next test reuses its number."""
	frappe.defaults.clear_defaults_cache("__default")


class TestCapital(unittest.TestCase):
	book = kinds.TestExpenseKinds.book

	def setUp(self):
		kinds.TestExpenseKinds.setUp(self)
		for name in frappe.get_all(founding.TABLE, pluck="name"):
			frappe.delete_doc(founding.TABLE, name, force=True)
		# set_default leaves the cache alone when the site already holds the same value, so forget it first
		_forget_choices()
		frappe.db.set_default("atelier_capital_same_" + self.company, "{}")
		self.empty = capital.page()["money"]
		founding.store(founding.read(kinds.workbook()), self.company, True)

	def tearDown(self):
		kinds.TestExpenseKinds.tearDown(self)
		_forget_choices()

	def money(self):
		m = capital.page()["money"]
		self.assertAlmostEqual(m["capital"], m["assets"] + m["expenses"] + m["drawn"] - m["owed"] + m["left"], 2)
		return m

	def moved(self, before):
		return {k: round(v - before[k], 2) for k, v in self.money().items() if abs(v - before[k]) > .005}

	def line(self, journal):
		return next((r for r in capital.page()["rows"] if r["id"] == journal), None)

	def test_founding_file_adds_up(self):
		now, old = self.money(), self.empty
		self.assertAlmostEqual(now["capital"] - old["capital"], 7000, 2)
		self.assertAlmostEqual(now["assets"] - old["assets"], 5400, 2)
		self.assertAlmostEqual(now["expenses"] - old["expenses"], 1250, 2)
		self.assertAlmostEqual(now["left"] - old["left"], 350, 2)

	def test_only_money_from_outside_is_capital(self):
		m = self.money()
		self.book(111, date=nowdate())
		self.assertEqual(self.moved(m), {"expenses": 111, "left": -111})
		m = self.money()
		self.book(222, account=self.asset, kind="asset")
		self.assertEqual(self.moved(m), {"assets": 222, "left": -222})
		m = self.money()
		self.book(333, "capital", account=self.asset, kind="asset", partner="work")
		self.assertEqual(self.moved(m), {"assets": 333, "capital": 333})
		m = self.money()
		due = self.book(444, "due", partner="finance")
		self.assertEqual(self.moved(m), {"expenses": 444, "owed": 444})
		m = self.money()
		token = frappe.db.get_value(expenses.TABLE, {"journal": due})
		self.book(444, "refund", original=token)
		self.assertEqual(self.moved(m), {"owed": -444, "left": -444})
		m = self.money()
		simple.owner_move("withdraw", self.cash, 55, partner="work")
		self.assertEqual(self.moved(m), {"drawn": 55, "left": -55})

	def test_new_money_from_a_partner_or_anyone(self):
		m, cash, month = self.money(), kinds._balance(self.cash), simple.money3()
		token = str(uuid4())
		one = capital.add(token, "finance", 1000, self.cash, nowdate(), note="توسعة")
		self.assertEqual(capital.add(token, "finance", 1000, self.cash, nowdate(), note="توسعة"), one)
		self.assertRaises(frappe.ValidationError, capital.add, token, "finance", 1001, self.cash, nowdate())
		two = capital.add(str(uuid4()), "كريم", 500, self.cash, nowdate())
		self.assertEqual(self.moved(m), {"capital": 1500, "left": 1500})
		self.assertEqual(kinds._balance(self.cash), cash + 1500)
		self.assertEqual((self.line(one)["payer"], self.line(two)["payer"], self.line(two)["kind"]), ("الشريك المالي", "كريم", "fund"))
		self.assertEqual((simple.money3()["income"], simple.money3()["expenses"]), (month["income"], month["expenses"]))
		people = {p["key"]: p for p in partnership.partner_accounts(self.company)["people"]}
		self.assertGreaterEqual(people["outside"]["later"], 500)
		partnership.aggregate(self.company)
		expenses.cancel(two, "اختبار")
		self.assertEqual(self.moved(m), {"capital": 1000, "left": 1000})

	def test_a_loan_is_never_capital(self):
		m, month, spent = self.money(), simple.money3(), expenses.month()["total"]
		mine = lambda: next(p["due"] for p in partnership.partner_accounts(self.company)["people"] if p["key"] == "work")
		due = mine()
		lent = capital.add(str(uuid4()), "work", 70, self.cash, nowdate(), loan=1)
		self.assertEqual(mine(), due + 70)
		expenses.cancel(lent, "اختبار")
		self.assertEqual(mine(), due)
		loan = capital.add(str(uuid4()), "كريم", 900, self.cash, nowdate(), loan=1)
		self.assertEqual(self.moved(m), {"owed": 900, "left": 900})
		row = self.line(loan)
		self.assertEqual((row["kind"], row["left"], row["payer"]), ("loan", 900, "كريم"))
		self.assertRaises(frappe.ValidationError, capital.repay, str(uuid4()), row["token"], 901, self.cash, nowdate())
		self.assertRaises(frappe.ValidationError, capital.repay, str(uuid4()), row["token"], 10, self.cash, add_days(nowdate(), -1))
		token = str(uuid4())
		back = capital.repay(token, row["token"], 400, self.cash, nowdate())
		self.assertEqual(capital.repay(token, row["token"], 400, self.cash, nowdate()), back)
		self.assertEqual(self.moved(m), {"owed": 500, "left": 500})
		self.assertRaises(frappe.ValidationError, expenses.cancel, loan, "اختبار")
		after = simple.money3()
		self.assertEqual((after["income"], after["expenses"]), (month["income"], month["expenses"]))
		self.assertEqual(expenses.month()["total"], spent)
		capital.repay(str(uuid4()), row["token"], 500, self.cash, nowdate())
		self.assertEqual(self.moved(m), {})

	def test_same_payment_in_file_and_books_counts_once(self):
		rent = next(r for r in founding.overview()["rows"] if r.kind == "pre")
		frappe.db.set_value(founding.TABLE, rent.name, dict(posting_date=nowdate(), amount=1234.5))
		m = self.money()
		journal = self.book(1234.5)
		self.assertEqual(self.moved(m), {})
		self.assertIsNone(self.line(journal))
		self.assertEqual(next(r for r in capital.page()["founding"] if r.name == rent.name)["twin"], journal)
		capital.same(journal, 0)
		self.assertEqual(self.moved(m), {"expenses": 1234.5, "left": -1234.5})
		capital.same(journal, 1)
		self.assertEqual(self.moved(m), {})
		# another date: pointed out, never dropped by itself
		frappe.db.set_value(founding.TABLE, rent.name, "posting_date", add_days(nowdate(), -20))
		frappe.db.set_default("atelier_capital_same_" + self.company, "{}")
		self.assertTrue(self.line(journal)["maybe"])
		self.assertEqual(self.moved(m), {"expenses": 1234.5, "left": -1234.5})
		# another amount for the same purchase: the owner says it is in the file
		part = self.book(77)
		capital.same(part, 1)
		self.assertEqual((self.line(part)["count"], self.line(part)["counted"]), (0, "file"))
		self.assertRaises(frappe.ValidationError, capital.same, "nothing", 1)

	def test_cash_left_from_the_founding_is_not_new_capital(self):
		m = self.money()
		journal = simple.owner_move("deposit", self.cash, 300, partner="finance")
		self.assertEqual((self.line(journal)["counted"], self.moved(m)), ("cash", {}))
		capital.same(journal, 0)
		self.assertEqual(self.moved(m), {"capital": 300, "left": 300})

	def test_machine_on_a_supplier_invoice_counts_once(self):
		from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry

		m = self.money()
		item = frappe.get_doc(dict(doctype="Item", item_code="T-" + uuid4().hex[:8], item_group=frappe.db.get_value("Item Group", {"is_group": 0}), stock_uom="Nos", is_stock_item=0)).insert(ignore_permissions=True)
		bill = frappe.get_doc(dict(doctype="Purchase Invoice", company=self.company, supplier=frappe.db.get_value("Supplier", {"disabled": 0}), posting_date=nowdate(), set_posting_time=1, due_date=nowdate(),
			items=[dict(item_code=item.name, qty=1, rate=800, expense_account=self.asset)]))
		bill.insert(ignore_permissions=True)
		bill.submit()
		self.assertEqual(self.moved(m), {"assets": 800, "owed": 800})
		pay = get_payment_entry("Purchase Invoice", bill.name, party_amount=300, bank_account=self.cash)
		pay.reference_no, pay.reference_date = "T", nowdate()
		pay.insert(ignore_permissions=True)
		pay.submit()
		self.assertEqual(self.moved(m), {"assets": 800, "owed": 500, "left": -300})

	def test_receipt_pictures_reach_their_lines(self):
		from PIL import Image

		lines = [r.name for r in founding.overview()["rows"] if r.kind == "as"][:2]
		for name in lines:
			frappe.db.set_value(founding.TABLE, name, "receipt_url", "https://drive.google.com/file/d/" + DRIVE + "/view")
		picture, pack = io.BytesIO(), io.BytesIO()
		Image.new("RGB", (20, 20), "white").save(picture, "JPEG")
		with zipfile.ZipFile(pack, "w") as z:
			z.writestr("x/" + DRIVE + ".jpg", picture.getvalue())
			z.writestr("unknown.jpg", picture.getvalue())
			z.writestr(DRIVE + ".exe", b"no")
		self.assertEqual(capital.store_receipts(pack.getvalue(), self.company), dict(done=2, already=0, unknown=1))
		self.assertEqual(capital.store_receipts(pack.getvalue(), self.company), dict(done=0, already=2, unknown=1))
		self.assertEqual(sum(len(r.files) for r in capital.page()["founding"] if r.name in lines), 2)
		self.assertRaises(frappe.ValidationError, capital.store_receipts, b"no", self.company)

	def test_managers_only_and_bad_values(self):
		for args in (("", 10, self.cash), ("work", 0, self.cash), ("work", "nan", self.cash), ("work", 10, self.expense)):
			self.assertRaises(frappe.ValidationError, capital.add, str(uuid4()), *args, nowdate())
		self.assertRaises(frappe.ValidationError, capital.add, str(uuid4()), "work", 10, self.cash, add_days(nowdate(), 1))
		frappe.set_user("seller@example.com")
		try:
			self.assertRaises(Exception, capital.page)
			self.assertRaises(Exception, capital.add, str(uuid4()), "work", 10, self.cash, nowdate())
		finally:
			frappe.set_user("Administrator")
