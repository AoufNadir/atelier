"""Editing a recorded movement, and small purchases that are not assets. Test site only; every test is rolled back."""
import json
import unittest
from uuid import uuid4

import frappe
from frappe.utils import add_days, flt, nowdate

from atelier import api, capital, costing, expense_edit, expenses, founding, gear, payments, returns, simple
from atelier.tests import test_expense_kinds as kinds

balance = kinds._balance


class TestExpenseEdit(unittest.TestCase):
	book = kinds.TestExpenseKinds.book
	row = kinds.TestExpenseKinds.row

	def setUp(self):
		frappe.set_user("Administrator")
		gear.setup(api._company())
		frappe.db.commit()
		kinds.TestExpenseKinds.setUp(self)
		frappe.db.set_default(gear.FROM_KEY, "30000")
		frappe.db.set_default(gear._kept_key(self.company), "[]")
		self.tools = gear.tools(self.company)

	tearDown = kinds.TestExpenseKinds.tearDown

	def edit(self, journal, **more):
		old = expense_edit._read(self.company, journal)
		args = dict(token=str(uuid4()), description=old.description, amount=old.amount, account=old.account, source=old.source, date=old.date, kind=old.kind,
			partner=old.partner, mode=old.mode, sales_order=old.order, no_receipt=old.reason)
		args.update(more)
		return expense_edit.edit(journal, **args)

	def line(self, journal):
		return next((r for r in capital.page()["rows"] if r["id"] == journal), None)

	def test_amount_moves_only_the_difference(self):
		cash, month = balance(self.cash), expenses.month()["total"]
		old = self.book(4500)
		new = self.edit(old, amount=4800, description="الصحيح")
		self.assertEqual((balance(self.cash), expenses.month()["total"]), (cash - 4800, month + 4800))
		self.assertEqual(frappe.db.get_value("Journal Entry", old, "docstatus"), 2)
		self.assertEqual(frappe.db.get_value("Journal Entry", new, "amended_from"), old)
		self.assertEqual((self.line(new)["title"], self.line(new)["can_edit"], self.line(old)), ("الصحيح", True, None))
		self.assertTrue(self.line(new)["edited"])

	def test_the_box_must_hold_only_what_is_added(self):
		have = int(balance(self.cash))
		old = self.book(have)
		new = self.edit(old, amount=have - 1)  # the box is empty, yet less is taken out of it
		self.assertRaises(frappe.ValidationError, self.edit, new, amount=have + 100)
		self.assertEqual(frappe.db.get_value("Journal Entry", new, "docstatus"), 1)
		self.assertEqual(len([r for r in expenses._live(self.company) if r.journal == new]), 1)

	def test_the_box_is_todays_when_the_movement_is_old(self):
		"""The window sends the date of the movement; the box it is checked against is the box as it stands now."""
		api.ensure_funds(self.cash, 500)
		sent, frappe.local.form_dict = frappe.local.form_dict, frappe._dict(date="2000-01-01", party="x", party_type="Customer")
		try:
			api.ensure_funds(self.cash, 500)
			with self.assertRaises(frappe.ValidationError):
				api.ensure_funds(self.cash, 10**12)
			self.assertEqual(frappe.form_dict.party, "x")
		finally:
			frappe.local.form_dict = sent

	def test_same_request_twice_corrects_once(self):
		cash, token = balance(self.cash), str(uuid4())
		old = self.book(100)
		new = self.edit(old, amount=120, token=token)
		again = expense_edit.edit(old, token=token, description="قيد اختبار", amount=120, account=self.expense, source="cash", date=nowdate())
		self.assertEqual((again, balance(self.cash)), (new, cash - 120))
		self.assertRaises(frappe.ValidationError, self.edit, old)

	def test_every_source_can_be_corrected(self):
		cash, owed = balance(self.cash), balance(expenses.partner_payable(self.company))
		new = self.edit(self.book(300), source="due", partner="finance")
		self.assertEqual((balance(self.cash), balance(expenses.partner_payable(self.company))), (cash, owed - 300))
		new = self.edit(new, source="capital", partner="work", amount=250)
		self.assertEqual(balance(expenses.partner_payable(self.company)), owed)
		new = self.edit(new, source="cash")
		self.assertEqual(balance(self.cash), cash - 250)
		new = self.edit(new, kind="asset", account=self.asset, amount=400)
		self.assertEqual((self.row(new)["kind"], balance(self.cash)), ("asset", cash - 400))
		self.assertRaises(frappe.ValidationError, self.edit, new, kind="advance", account=self.advance)
		self.assertRaises(frappe.ValidationError, self.edit, new, source="refund")
		self.assertRaises(frappe.ValidationError, self.edit, new, date=add_days(nowdate(), 1))

	def test_settled_or_repaid_says_what_to_undo(self):
		due = self.book(700, "due")
		refund = self.book(700, "refund", original=frappe.db.get_value(expenses.TABLE, {"journal": due}))
		self.assertIn("الردّ", self.line(due)["why"])
		self.assertRaises(frappe.ValidationError, self.edit, due, amount=10)
		self.assertFalse(self.line(refund)["can_edit"])
		given = self.book(1000, account=self.advance, kind="advance")
		token = frappe.db.get_value(expenses.TABLE, {"journal": given})
		spent = self.book(600, "advance", original=token)
		self.assertIn("التسوية", self.line(given)["why"])
		self.assertRaises(frappe.ValidationError, self.edit, spent, amount=1001)
		self.assertEqual(expense_edit.entry(spent)["advance"]["left"], 1000)
		spent = self.edit(spent, amount=900)
		self.assertEqual(self.line(given)["left"], 100)
		expenses.cancel(spent, "خطأ")
		self.edit(given, amount=800)
		frappe.db.set_value("Journal Entry", self.book(20), "clearance_date", nowdate())
		cleared = frappe.db.get_value("Journal Entry", {"clearance_date": nowdate(), "docstatus": 1})
		self.assertIn("البنك", self.line(cleared)["why"])
		self.assertRaises(frappe.ValidationError, self.edit, cleared, amount=5)

	def test_untracked_expense_can_be_corrected(self):
		cash = balance(self.cash)
		old = api.record_expense(self.expense, 90, "Cash", "قديم")["name"]
		frappe.db.delete(expenses.TABLE, {"journal": old})
		self.edit(old, amount=70)
		self.assertEqual(balance(self.cash), cash - 70)

	def test_receipt_reason_choice_and_costs_follow(self):
		old = self.book(300)
		expenses.save_receipt("Journal Entry", old, "bon.png", b"picture of a receipt")
		said = capital._choices(self.company)
		capital.same(old, 0)
		doc = costing._load()
		doc["places"].append(dict(id="px", name="آلة اختبار", role="", price=300, asset=old, life=None, bought=nowdate()[:7], perDay=8, fund=None, to=None, split=None, pieces=[],
			buys=[dict(id="b1", date=nowdate(), journal=old, name="قطعة", amount=300)]))
		costing._keep(doc)
		new = self.edit(old, amount=350)
		place = next(p for p in costing._load()["places"] if p["id"] == "px")
		self.assertEqual((place["asset"], place["price"], place["buys"][0]["journal"], place["buys"][0]["amount"]), (new, 350, new, 350))
		self.assertEqual(len(self.line(new)["files"]), 1)
		self.assertEqual(capital._choices(self.company), {**said, new: 0})
		other = self.book(40, no_receipt="ضاع")
		self.assertEqual(self.line(self.edit(other, amount=41))["reason"], "ضاع")

	def test_small_asset_becomes_a_cost_only_with_consent(self):
		small, big = self.book(900, account=self.asset, kind="asset"), None
		left = self.book(800, account=self.asset, kind="asset")
		mine = self.book(700, account=self.asset, kind="asset", keep=1)
		self.assertEqual([bool(self.line(x).get("small")) for x in (small, left, mine)], [True, True, False])
		money, month, cash = capital.page()["money"], expenses.month()["total"], balance(self.cash)
		self.assertEqual(expense_edit.reclass(json.dumps([small, "لا وجود له"]), json.dumps([left])), 1)
		after = capital.page()["money"]
		self.assertAlmostEqual(after["assets"], money["assets"] - 900, 2)
		self.assertAlmostEqual(after["expenses"], money["expenses"] + 900, 2)
		self.assertEqual((expenses.month()["total"], balance(self.cash), after["left"]), (month + 900, cash, money["left"]))
		self.assertFalse([r for r in capital.page()["rows"] if r.get("small") and r["id"] in (left, mine)])
		self.assertEqual(expense_edit.reclass(json.dumps([small])), 0)
		self.assertFalse(big)
		# an edit keeps the manager's word on it
		self.assertFalse(self.line(self.edit(left, description="اسم آخر")).get("small"))

	def test_threshold_is_the_managers_and_keeps_his_value(self):
		gear.save_asset_from(500)
		gear.setup(self.company)
		self.assertEqual(gear.asset_from(), 500)
		gear.save_asset_from(0)
		gear.setup(self.company)
		self.assertEqual((gear.asset_from(), expenses.options()["asset_from"]), (0, 0))
		for bad in ("", "x", -1, "NaN", 10**10):
			self.assertRaises(frappe.ValidationError, gear.save_asset_from, bad)
		old = self.book(50)
		role = simple._is_manager
		try:
			simple._is_manager = lambda *a: False
			for run in (lambda: gear.save_asset_from(1), lambda: expense_edit.reclass("[]"), lambda: expense_edit.entry(old), lambda: self.edit(old, amount=51)):
				self.assertRaises(frappe.PermissionError, run)
		finally:
			simple._is_manager = role

	def test_kinds_list_is_the_workshops(self):
		rows = simple.custom_list("gear_kinds")
		self.assertEqual(len(gear.kinds(self.company)), 4)
		out = simple.save_list("gear_kinds", json.dumps([*rows[:2], {"name": "معدات التركيب", "words": "سلم، مثقاب"}]))
		found = gear.kinds(self.company)
		self.assertEqual([k["label"] for k in found], [rows[0]["name"], rows[1]["name"], "معدات التركيب"])
		self.assertEqual(found[2]["words"], ["سلم", "مثقاب"])
		first = out[0]["account"]
		simple.save_list("gear_kinds", json.dumps([dict(out[0], name="آلات"), *out[1:]]))
		self.assertEqual(gear.kinds(self.company)[0]["name"], first)
		journal = self.book(40000 if balance(self.cash) > 40000 else 20, account=found[2]["name"], kind="asset")
		self.assertEqual(self.line(journal)["label"], "معدات التركيب")
		gear.setup(self.company)
		self.assertEqual(len(gear.kinds(self.company)), 3)

	def test_capital_and_loan_can_be_corrected(self):
		cash, before = balance(self.cash), capital.page()["money"]
		new = expense_edit.edit_capital(capital.add(str(uuid4()), "finance", 1000, self.cash, nowdate()), str(uuid4()), "work", 1500, self.cash, nowdate())
		now = capital.page()["money"]
		self.assertEqual((balance(self.cash), round(now["capital"] - before["capital"], 2)), (cash + 1500, 1500))
		self.assertEqual(self.line(new)["payer"], "الشريك بالعمل")
		loan = capital.add(str(uuid4()), "كريم", 200, self.cash, nowdate(), loan=1)
		loan = expense_edit.edit_capital(loan, str(uuid4()), "كريم", 300, self.cash, nowdate(), loan=1)
		capital.repay(str(uuid4()), frappe.db.get_value(expenses.TABLE, {"journal": loan}), 50, self.cash, nowdate())
		self.assertFalse(self.line(loan)["can_edit"])
		self.assertRaises(frappe.ValidationError, expense_edit.edit_capital, loan, str(uuid4()), "كريم", 400, self.cash, nowdate(), 1)
		self.book(int(balance(self.cash)) - 100)
		self.assertRaises(frappe.ValidationError, expense_edit.edit_capital, new, str(uuid4()), "work", 1, self.cash, nowdate())

	def test_supplier_payment_keeps_its_invoice(self):
		supplier = frappe.get_doc(dict(doctype="Supplier", supplier_name="مورد تعديل " + uuid4().hex[:6], supplier_group=frappe.db.get_value("Supplier Group", {"is_group": 0}))).insert().name
		bill = simple._create_supplier_invoice(supplier, description="ورق", amount=1000, account=self.expense)
		bill = bill["invoice"] if isinstance(bill, dict) else bill
		cash = balance(self.cash)
		old = payments.pay_party("Supplier", supplier, 600, "Cash", json.dumps([dict(kind="invoice", name=bill, amount=600, left=1000)]))
		left = lambda: flt(frappe.db.get_value("Purchase Invoice", bill, "outstanding_amount"))
		self.assertEqual(left(), 400)
		self.assertTrue(self.line(old)["can_edit"])
		day = add_days(nowdate(), -2)
		new = returns.correct_supplier_payment(old, 700, "Cash", day)
		self.assertEqual((left(), balance(self.cash), str(frappe.db.get_value("Payment Entry", new, "posting_date"))), (300, cash - 700, day))
		new = returns.correct_supplier_payment(new, 200, "Cash", nowdate())
		self.assertEqual((left(), balance(self.cash)), (800, cash - 200))
		self.assertRaises(frappe.ValidationError, returns.correct_supplier_payment, old, 5, "Cash", nowdate())
		self.assertRaises(frappe.ValidationError, returns.correct_supplier_payment, new, 5, "Cash", add_days(nowdate(), 1))
		self.assertEqual(expense_edit.entry(new, "Payment Entry")["supplier"], supplier)

	def test_founding_line_and_its_twin_move_together(self):
		for name in frappe.get_all(founding.TABLE, pluck="name"):
			frappe.delete_doc(founding.TABLE, name, force=True)
		founding.store(founding.read(kinds.workbook()), self.company, True)
		line = next(x for x in capital.page()["founding"] if x.get("small") and flt(x.amount) == 200)
		journal = self.book(200, account=self.asset, kind="asset", date=str(line.posting_date))
		before = capital.page()["money"]
		line = next(x for x in capital.page()["founding"] if x.name == line.name)
		self.assertEqual(line.twin, journal)
		expense_edit.reclass(json.dumps([line.name]))
		after = capital.page()
		self.assertEqual(round(before["assets"] - after["money"]["assets"], 2), 200)
		self.assertEqual(next(x for x in after["founding"] if x.name == line.name).kind, "ex")
		self.assertEqual(frappe.db.get_value("Journal Entry", journal, "docstatus"), 2)
