"""Expenses, assets, advances and partner money, checked in the ledger. Test site only; every test is rolled back."""
import io
import unittest
from uuid import uuid4

import frappe
from frappe.utils import add_days, flt, nowdate

from atelier import api, expense_export, expenses, founding, partnership, simple
from atelier.tests.test_finance_paths import _order


def _balance(account):
	return flt(frappe.db.sql("select sum(debit-credit) from `tabGL Entry` where is_cancelled=0 and account=%s", account)[0][0])


class TestExpenseKinds(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		expenses.install()
		founding.install()
		frappe.db.savepoint("exp_kinds")
		self.company = api._company()
		self.cash = api._cash_account("Cash", self.company)
		_order(5000, advance=5000)
		self.window = expenses.options()
		self.expense = self.window["accounts"][0].name
		self.asset = next(a["name"] for a in self.window["assets"] if a["common"])
		self.advance = next(a["name"] for a in self.window["advances"] if a["common"])

	def tearDown(self):
		frappe.db.rollback(save_point="exp_kinds")
		frappe.local.message_log = []

	def book(self, amount, source="cash", account=None, date=None, **more):
		return expenses.book(str(uuid4()), "قيد اختبار", amount, account or self.expense, source, date or nowdate(), **more)

	def row(self, journal):
		return next((r for r in expenses.month()["rows"] if r["id"] == journal), None)

	def test_machine_is_an_asset_not_a_cost(self):
		before, cash = expenses.month(), _balance(self.cash)
		journal = self.book(900, account=self.asset, kind="asset")
		after = expenses.month()
		self.assertEqual(after["total"], before["total"])
		self.assertEqual((_balance(self.cash), self.row(journal)["kind"]), (cash - 900, "asset"))
		self.assertRaises(frappe.ValidationError, self.book, 10, account=self.expense, kind="asset")
		self.assertRaises(frappe.ValidationError, self.book, 10, account=self.advance, kind="asset")
		self.assertRaises(frappe.ValidationError, self.book, 10, account=self.cash, kind="asset")
		self.assertRaises(frappe.ValidationError, self.book, 10, account=self.asset)

	def test_advance_is_settled_once_and_the_rest_returns(self):
		cash = _balance(self.cash)
		base = expenses.month()["total"]
		journal = self.book(1000, account=self.advance, kind="advance")
		token = frappe.db.get_value(expenses.TABLE, {"journal": journal})
		self.assertEqual(expenses.month()["total"], base)
		spent = self.book(600, "advance", original=token)
		self.assertEqual(expenses.month()["total"], base + 600)
		self.assertEqual(_balance(self.cash), cash - 1000)
		self.assertEqual(self.row(journal)["left"], 400)
		self.assertRaises(frappe.ValidationError, self.book, 401, "advance", original=token)
		self.assertRaises(frappe.ValidationError, expenses.cancel, journal, "خطأ")
		self.book(400, "return", original=token)
		self.assertEqual(_balance(self.cash), cash - 600)
		self.assertFalse([e for e in expenses.open_entries(self.company) if e["id"] == token])
		self.assertEqual(frappe.db.get_value(expenses.TABLE, {"journal": spent}, "sync_status"), "local")

	def test_partner_money_owed_then_repaid(self):
		cash, owed = _balance(self.cash), _balance(expenses.partner_payable(self.company))
		journal = self.book(700, "due", partner="finance")
		token = frappe.db.get_value(expenses.TABLE, {"journal": journal})
		self.assertEqual(_balance(self.cash), cash)
		self.assertEqual(_balance(expenses.partner_payable(self.company)), owed - 700)
		self.assertRaises(frappe.ValidationError, self.book, 300, "refund", original=token)
		refund = self.book(700, "refund", original=token)
		self.assertEqual((_balance(self.cash), _balance(expenses.partner_payable(self.company))), (cash - 700, owed))
		expenses.cancel(refund, "خطأ")
		self.assertEqual(_balance(self.cash), cash)
		self.assertTrue([e for e in expenses.open_entries(self.company) if e["id"] == token])
		self.book(700, "refund", original=token)
		self.assertEqual(_balance(self.cash), cash - 700)

	def test_partner_contribution_is_his_and_never_cash(self):
		before = partnership.aggregate(self.company)
		self.book(500, "capital", partner="finance")
		self.book(200, "capital", partner="work")
		after = partnership.aggregate(self.company)
		self.assertEqual([after["net"][k] - before["net"][k] for k in ("finance", "work", "other")], [500, 200, 0])
		self.assertEqual((after["funded"], after["other"], after["cash"]), (before["funded"], before["other"], before["cash"]))
		simple.owner_move("deposit", self.cash, 300, partner="work")
		self.assertEqual(partnership.aggregate(self.company)["funded"], before["funded"] + 300)

	def test_cancelled_never_counts_and_same_token_never_doubles(self):
		month = expenses.month()
		token = str(uuid4())
		first = expenses.book(token, "ورق", 250, self.expense, "cash", nowdate())
		self.assertEqual(expenses.book(token, "ورق", 250, self.expense, "cash", nowdate()), first)
		self.assertEqual(expenses.month()["total"], month["total"] + 250)
		self.assertTrue(expenses.twins(250, nowdate()))
		self.assertTrue(self.row(first)["missing"])
		expenses.no_receipt(first, "بائع بلا وصل")
		self.assertFalse(self.row(first)["missing"])
		self.assertRaises(frappe.ValidationError, expenses.cancel, first, " ")
		expenses.cancel(first, "مكرر")
		self.assertIsNone(self.row(first))
		self.assertEqual(expenses.month()["total"], month["total"])

	def test_page_agrees_with_the_header(self):
		self.book(150)
		self.book(80, account=self.asset, kind="asset")
		self.book(60, "due")
		page, money = expenses.month(), simple.money3()
		self.assertAlmostEqual(sum(r["amount"] for r in page["rows"] if r["source"] == "fund"), money["expenses"], 2)
		self.assertAlmostEqual(sum(t["amount"] for t in page["types"]) + page["materials"], page["total"], 2)

	def test_every_entry_can_reach_the_sheet(self):
		for more in ({}, {"account": self.asset, "kind": "asset"}, {"account": self.advance, "kind": "advance"}, {"source": "due"}, {"source": "capital"}):
			entry = frappe.get_doc(expenses.TABLE, {"journal": self.book(20, **more)})
			self.assertEqual(len(expense_export.cells(entry)[1]), 11)

	def test_same_picture_on_two_entries_is_noticed(self):
		from PIL import Image

		one, two, out = self.book(11), self.book(12), io.BytesIO()
		Image.new("RGB", (9, 9), "white").save(out, "PNG")
		picture = out.getvalue()
		self.assertIsNone(expenses.save_receipt("Journal Entry", one, "a.png", picture)["twin"])
		second = expenses.save_receipt("Journal Entry", two, "b.png", picture)
		self.assertEqual(second["twin"]["name"], one)
		self.assertFalse(self.row(two)["missing"])
		expenses.detach(second["id"])
		self.assertTrue(self.row(two)["missing"])
		self.assertRaises(frappe.ValidationError, expenses._receipt_owner, "User", "Administrator")

	def test_refuses_bad_values(self):
		for amount, more in ((0, {}), (-5, {}), (1.234, {}), (10, {"source": "bad"}), (10, {"kind": "bad"}), (10, {"date": add_days(nowdate(), 1)}),
				(10, {"source": "due", "partner": "x"}), (10**9, {}), (10, {"mode": "bad"})):
			self.assertRaises(frappe.ValidationError, self.book, amount, **more)


def workbook(extra=False):
	from openpyxl import Workbook

	book = Workbook()
	pay = book.active
	pay.title = "المدفوعات"
	pay.append(["التاريخ", "خرج من الصندوق", "سبب الدفع", "نوع الدفع", "التصنيف", "المستفيد", "ملاحظات", "صورة البون"])
	for line in (["05/12/2026", "1,000.00", "كراء", "مصروف مشروع", "كراء المحل", "", "", "رفع"], ["01/12/2026", 300, "دفعة", "تسبيق لسمير", "تسبيق", "سمير", "التاريخ تقريبي", ""],
			["02/12/2026", 200, "مكبس", "مصروف مشروع", "تجهيزات", "", "", "فتح"], ["02/12/2026", 200, "مكبس", "مصروف مشروع", "تجهيزات", "", "", ""]):
		pay.append(line)
	pay["H4"].hyperlink = "https://drive.google.com/file/d/abc/view"
	pay["H2"].hyperlink = "https://docs.google.com/spreadsheets/d/x"
	money = book.create_sheet("الأموال المستلمة")
	money.append(["التاريخ", "دخل إلى الصندوق", "سبب الاستلام", "مصدر المبلغ", "نوع المبلغ", "ملاحظات", "صورة المستند"])
	money.append(["01/11/2026", 2000, "الدفعة الأولى", "", "تمويل نقدي", "", ""])
	shop = book.create_sheet("تجهيز المحل")
	shop.append(["التاريخ", "سبب المصروف / الدفعة", "صرفه سمير", "دفعناه لسمير", "صورة البون"])
	for line in (["03/12/2026", "خشب", 280, None, ""], ["", "إرجاع", "-30.00", None, ""], ["01/12/2026", "دفعة", None, 300, ""]):
		shop.append(line)
	assets = book.create_sheet("أصول ومعدات المشروع")
	assets.append(["تاريخ الشراء", "الأصل أو المعدة", "المساهم", "السعر أو التقدير", "نوع المساهمة", "مصدر التمويل", "مرجع المستند", "ملاحظات", "المدفوع للمورّد"])
	assets.append(["", "طابعة", "الشريك", 5000, "مساهمة عينية", "مال الشريك الخاص", "", "", 5000])
	assets.append(["02/12/2026", "مكبس", "", 200, "", "", "", "", 200])
	if extra:
		pay.insert_rows(2)
		for i, v in enumerate(["06/12/2026", 100, "نقل", "مصروف مشروع", "نقل وتنقلات"], 1):
			pay.cell(2, i, v)
	out = io.BytesIO()
	book.save(out)
	return out.getvalue()


class TestFounding(unittest.TestCase):
	setUp = TestExpenseKinds.setUp
	tearDown = TestExpenseKinds.tearDown

	def test_workbook_balances_and_can_be_read_again(self):
		ledger = frappe.db.count("GL Entry")
		for name in frappe.get_all(founding.TABLE, pluck="name"):
			frappe.delete_doc(founding.TABLE, name, force=True)
		rows = founding.read(workbook())
		first = founding.store(rows, self.company, False)
		self.assertEqual((first["new"], first["count"], founding.overview()["rows"]), (8, 8, []))
		founding.store(rows, self.company, True)
		page = founding.overview()
		self.assertEqual((page["funds"], page["own"], page["cash"], page["advance"]), (2000, 5000, 300, 50))
		self.assertAlmostEqual(page["funds"] + page["own"], sum(page["kinds"].values()) + page["advance"] + page["cash"], 2)
		self.assertEqual(sum(1 for r in page["rows"] if r.receipt_url), 1)
		rent = next(r for r in page["rows"] if r.kind == "pre")
		founding.update(rent.name, kind="ex", no_receipt="ضاع")
		again = founding.store(founding.read(workbook(extra=True)), self.company, True)
		self.assertEqual((again["new"], again["count"]), (1, 9))
		self.assertEqual(frappe.db.get_value(founding.TABLE, rent.name, ["kind", "no_receipt"]), ("ex", "ضاع"))
		back = founding.store(founding.read(workbook()), self.company, False)
		self.assertEqual(back["gone"], ["نقل"])
		self.assertEqual(frappe.db.count("GL Entry"), ledger)
		self.assertRaises(frappe.ValidationError, founding.read, b"not a workbook")

	def test_a_machine_is_listed_once_and_partners_add_up(self):
		from atelier import partnership

		for name in frappe.get_all(founding.TABLE, pluck="name"):
			frappe.delete_doc(founding.TABLE, name, force=True)
		before = sum(r["amount"] for r in expenses.asset_list()["rows"])
		founding.store(founding.read(workbook()), self.company, True)
		page, listed = founding.overview(), expenses.asset_list()
		self.assertAlmostEqual(sum(r.amount for r in listed["founding"]), page["kinds"]["as"], 2)
		self.assertAlmostEqual(sum(r["amount"] for r in listed["rows"]), before, 2)
		# the same purchase, from the box, also entered in the books
		mine = next(r for r in page["rows"] if r.kind not in ("fund", "adv") and not r.own and not r.via and r.amount > 0)
		founding.update(mine.name, kind="as")
		frappe.db.set_value(founding.TABLE, mine.name, "posting_date", nowdate())
		total = lambda d: sum(r["amount"] for r in d["rows"]) + sum(r.amount for r in d["founding"])
		one = total(expenses.asset_list())
		journal = TestExpenseKinds.book(self, float(mine.amount), account=self.asset, kind="asset")
		again = expenses.asset_list()
		self.assertAlmostEqual(total(again), one, 2)
		self.assertTrue(next(r for r in again["rows"] if r["id"] == journal)["both"])
		# what the partners put in is what the register says it became
		board = partnership.partner_accounts(self.company)
		put = sum(p["cash"] + p["assets"] for p in board["people"])
		self.assertAlmostEqual(put, page["funds"] + page["own"], 2)
		self.assertAlmostEqual(put, sum(board["kinds"].values()) + board["where"]["cash"] + board["where"]["advance"], 2)
		own = next(r for r in page["rows"] if r.own)
		founding.update(own.name, payer="الشريك بالعمل")
		work = next(p for p in partnership.partner_accounts(self.company)["people"] if p["key"] == "work")
		self.assertAlmostEqual(work["assets"], own.amount, 2)

	def test_partner_money_is_split_between_in_out_and_owed(self):
		from atelier import partnership

		get = lambda: next(p for p in partnership.partner_accounts(self.company)["people"] if p["key"] == "work")
		old = get()
		TestExpenseKinds.book(self, 70, "capital")
		TestExpenseKinds.book(self, 40, "due")
		new = get()
		self.assertAlmostEqual(new["later"] - old["later"], 70, 2)
		self.assertAlmostEqual(new["due"] - old["due"], 40, 2)
		self.assertAlmostEqual(new["drawn"], old["drawn"], 2)
