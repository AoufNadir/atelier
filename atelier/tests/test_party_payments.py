"""One payment over several jobs or invoices, and the credit left with a party."""
import json
import unittest
from unittest.mock import patch

import frappe
from frappe.utils import add_days, flt, nowdate

from atelier import api, payments, returns, simple
from atelier.tests.test_finance_paths import _customer, _deliver, _order


class TestPartyPayments(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("party_pay")
		self.docs = simple.doc_settings()
		self.c = _customer()

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback(save_point="party_pay")
		simple.save_doc_settings(json.dumps(self.docs))
		frappe.clear_cache()

	# ------------------------------------------------------------ helpers
	def info(self, kind="Customer", party=None):
		return payments.payment_info(kind, party or self.c)

	def pick(self, amounts, kind="Customer", party=None):
		docs = {d["name"]: d for d in self.info(kind, party)["docs"]}
		return json.dumps([{"kind": docs[n]["kind"], "name": n, "left": docs[n]["left"], "amount": a} for n, a in amounts.items()])

	def left(self, kind="Customer", party=None):
		return {d["name"]: d["left"] for d in self.info(kind, party)["docs"]}

	def supplier(self, *bills):
		name = frappe.get_doc({"doctype": "Supplier", "supplier_name": "PP " + frappe.generate_hash(length=8),
			"supplier_group": frappe.db.get_value("Supplier Group", {"is_group": 0})}).insert().name
		expense = frappe.db.get_value("Account", {"company": api._company(), "root_type": "Expense", "is_group": 0, "account_type": ["in", ["", None]]})
		item = frappe.get_doc({"doctype": "Item", "item_code": "PP " + frappe.generate_hash(length=8), "is_stock_item": 0,
			"item_group": frappe.db.get_value("Item Group", {"is_group": 0}), "stock_uom": "Nos"}).insert().name
		made = []
		for amount, days in bills:
			pi = frappe.get_doc({"doctype": "Purchase Invoice", "supplier": name, "company": api._company(), "set_posting_time": 1,
				"posting_date": add_days(nowdate(), min(days, 0) - 1), "due_date": add_days(nowdate(), days),
				"items": [{"item_code": item, "qty": 1, "rate": amount, "expense_account": expense}]}).insert()
			pi.submit()
			made.append(pi.name)
		return name, made

	def funds(self, amount=100000):
		order = _order(amount)
		api.record_payment(self.c, amount, "Cash", order)

	def assertSame(self):
		"""The customer page, the list and the money page give one figure, and the lines add up to it."""
		page = api.customer(self.c)
		row = next(r for r in simple.customers2()["rows"] if r.name == self.c)
		money = next((d for d in simple.money3()["debtors"] if d.get("customer") == self.c), None)
		info = self.info()
		total = page["commercial"]["total"]
		self.assertAlmostEqual(row.balance, total, 2)
		self.assertAlmostEqual(info["total"], total, 2)
		self.assertAlmostEqual(money["amount"] if money else 0, max(0, total), 2)
		self.assertAlmostEqual(sum(d["left"] for d in info["docs"]) - info["credit"], total, 2)
		self.assertAlmostEqual(row.credit, info["credit"], 2)
		return total

	# ------------------------------------------------------------ customer
	def test_one_payment_over_delivered_and_running_jobs(self):
		start = self.assertSame()
		running, done = _order(1000), _order(500)
		_deliver(done)
		names = [d["name"] for d in self.info()["docs"]]
		self.assertLess(names.index(done), names.index(running))  # delivered work is settled first
		name = payments.pay_party("Customer", self.c, 900, "Cash", self.pick({done: 500, running: 400}))
		pe = frappe.get_doc("Payment Entry", name)
		self.assertEqual(flt(pe.paid_amount), 900)
		self.assertEqual({r.reference_doctype for r in pe.references}, {"Sales Invoice", "Sales Order"})
		self.assertFalse(pe.get("atelier_order"))
		left = self.left()
		self.assertNotIn(done, left)
		self.assertEqual(left[running], 600)
		self.assertAlmostEqual(self.assertSame(), start + 600, 2)
		# the job's own page shows its share only
		self.assertEqual(api._order_rows({"name": running})[0].paid, 400)
		# invoicing the running job uses its share and leaves 600 due
		inv = _deliver(running)
		self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount")), 600, 2)
		self.assertAlmostEqual(self.assertSame(), start + 600, 2)

	def test_job_with_its_own_advance_and_a_share(self):
		order, other = _order(1000, advance=300), _order(700)
		payments.pay_party("Customer", self.c, 500, "Cash", self.pick({order: 200, other: 300}))
		self.assertEqual(api._order_rows({"name": order})[0].paid, 500)
		self.assertEqual(self.left()[order], 500)
		self.assertEqual(returns._paid_on(order), 500)
		self.assertSame()

	def test_partly_billed_job(self):
		order = _order(1000, qty=10)
		line = simple.partial_info(order)["lines"][0]
		simple.partial_deliver(order, json.dumps({line.get("row") or line.get("name"): 4}))
		self.assertEqual(self.left()[order], 1000)
		other = _order(100)
		payments.pay_party("Customer", self.c, 700, "Cash", self.pick({order: 600, other: 100}))
		self.assertEqual(self.left()[order], 400)
		self.assertEqual(api._order_rows({"name": order})[0].paid, 600)
		self.assertSame()

	def test_credit_lowers_the_debt_then_is_spread_without_new_money(self):
		first, second = _order(400), _order(1000)
		_deliver(first)
		before = self.info()["credit"]
		payments.pay_party("Customer", self.c, 600, "Cash", "[]", credit=600)
		info = self.info()
		self.assertAlmostEqual(info["credit"], before + 600, 2)
		self.assertAlmostEqual(info["usable"], before + 600, 2)
		total = self.assertSame()
		count = frappe.db.count("Payment Entry")
		gl = frappe.db.sql("select sum(debit), count(*) from `tabGL Entry` where is_cancelled=0")[0]
		self.assertEqual(payments.use_credit("Customer", self.c, self.pick({first: 400, second: 200})), 600)
		self.assertEqual(frappe.db.count("Payment Entry"), count)
		self.assertEqual(flt(frappe.db.sql("select sum(debit) from `tabGL Entry` where is_cancelled=0")[0][0]), flt(gl[0]))
		self.assertNotIn(first, self.left())
		self.assertEqual(self.left()[second], 800)
		self.assertAlmostEqual(self.info()["credit"], before, 2)
		self.assertAlmostEqual(self.assertSame(), total, 2)
		inv = _deliver(second)
		self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount")), 800, 2)
		self.assertAlmostEqual(self.assertSame(), total, 2)

	def test_credit_is_not_taken_by_the_next_invoice(self):
		order, other = _order(300), _order(1000)
		payments.pay_party("Customer", self.c, 450, "Cash", self.pick({order: 100, other: 50}), credit=300)
		inv = _deliver(order)
		self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount")), 200, 2)
		self.assertSame()

	def test_credit_cannot_be_used_twice(self):
		order = _order(5000)
		usable = self.info()["usable"]
		payments.pay_party("Customer", self.c, 100, "Cash", "[]", credit=100)
		with self.assertRaises(frappe.ValidationError):
			payments.use_credit("Customer", self.c, self.pick({order: usable + 101}))

	def test_cancelled_shared_payment_gives_back_every_debt(self):
		a, b = _order(400), _order(600)
		_deliver(a)
		total = self.assertSame()
		name = payments.pay_party("Customer", self.c, 1000, "Cash", self.pick({a: 400, b: 600}))
		effect = returns.payment_cancel_effect(name)
		self.assertFalse(effect["blocked"])
		returns.cancel_payment(name, "خطأ")
		self.assertEqual((self.left()[a], self.left()[b]), (400, 600))
		self.assertAlmostEqual(self.assertSame(), total, 2)

	def test_correcting_a_shared_payment_keeps_its_jobs(self):
		a, b = _order(400), _order(600)
		_deliver(a)
		name = payments.pay_party("Customer", self.c, 700, "Cash", self.pick({a: 400, b: 300}))
		returns.correct_customer_payment(name, self.c, 900, "Cash")
		self.assertNotIn(a, self.left())
		self.assertEqual(self.left()[b], 100)
		self.assertSame()

	def test_refusals(self):
		order = _order(500)
		parts = self.pick({order: 200})
		payments.pay_party("Customer", self.c, 200, "Cash", parts)
		for args in ((200, "Cash", parts), (200, "Cash", "[]"), (900, "Cash", self.pick({order: 900})), (0, "Cash", "[]"),
				(-5, "Cash", "[]", -5), (50, "Cheque", "[]", 50), (100, "Cash", self.pick({order: 50}))):
			with self.assertRaises(frappe.ValidationError, msg=str(args)):
				payments.pay_party("Customer", self.c, *args)
		self.assertEqual(self.left()[order], 300)

	def test_cheque_keeps_its_number(self):
		order = _order(500)
		with patch("atelier.api._require_payment_mode"):
			name = payments.pay_party("Customer", self.c, 200, "Cheque", self.pick({order: 200}), reference_no="CH-77", reference_date=nowdate())
		self.assertEqual(frappe.db.get_value("Payment Entry", name, "reference_no"), "CH-77")

	def test_retry_records_once(self):
		order = _order(500)
		token = frappe.generate_hash(length=32)
		token = "".join(ch if ch in "0123456789abcdef" else "a" for ch in token)
		payload = json.dumps({"party_type": "Customer", "party": self.c, "amount": 200, "mode_of_payment": "Cash", "parts": self.pick({order: 200})})
		first = api.save_once("pay_party", payload, token)
		self.assertEqual(api.save_once("pay_party", payload, token), first)
		self.assertEqual(self.left()[order], 300)

	def test_seller_takes_the_payment_but_pays_no_supplier(self):
		order = _order(500)
		parts = self.pick({order: 200})
		seller = frappe.db.get_value("Has Role", {"role": "Sales User", "parenttype": "User", "parent": ["not in", ["Administrator", "Guest"]]}, "parent")
		if not seller:
			self.skipTest("no seller on this site")
		with patch("atelier.simple.app_role", return_value="sales"):
			frappe.set_user(seller)
			payments.pay_party("Customer", self.c, 200, "Cash", parts)
			with self.assertRaises((frappe.PermissionError, frappe.ValidationError)):
				payments.payment_info("Supplier", frappe.db.get_value("Supplier", {}))
		frappe.set_user("Administrator")
		self.assertEqual(self.left()[order], 300)

	# ------------------------------------------------------------ supplier
	def test_supplier_payment_over_invoices_and_advance(self):
		self.funds()
		s, (late, soon, far) = self.supplier((24000, -10), (10000, 3), (6000, 40))
		self.assertEqual([d["name"] for d in self.info("Supplier", s)["docs"]], [late, soon, far])
		owed = simple.supplier2(s)["owe"]
		name = payments.pay_party("Supplier", s, 30000, "Cash", self.pick({late: 24000, soon: 6000}, "Supplier", s))
		self.assertEqual(len(frappe.get_doc("Payment Entry", name).references), 2)
		self.assertEqual(self.left("Supplier", s), {soon: 4000, far: 6000})
		self.assertEqual(simple.supplier2(s)["owe"], owed - 30000)
		# 5,000 more, left as an advance: it lowers what we owe, the nearest invoice first
		payments.pay_party("Supplier", s, 5000, "Cash", "[]", credit=5000)
		page, row = simple.supplier2(s), next(r for r in simple.suppliers2()["rows"] if r.name == s)
		self.assertEqual((page["owe"], row.owe, page["credit"].usable), (5000, 5000, 5000))
		self.assertEqual(sum(p.amount for p in simple.money3()["payables"] if p.supplier == s), 5000)
		self.assertEqual(row.week, 0)
		payments.use_credit("Supplier", s, self.pick({soon: 4000, far: 1000}, "Supplier", s))
		self.assertEqual(self.left("Supplier", s), {far: 5000})
		self.assertEqual(simple.supplier2(s)["owe"], 5000)
		self.assertEqual(self.info("Supplier", s)["credit"], 0)

	def test_supplier_advance_beyond_every_invoice(self):
		self.funds()
		s, (only,) = self.supplier((1000, 5))
		payments.pay_party("Supplier", s, 1500, "Cash", self.pick({only: 1000}, "Supplier", s), credit=500)
		row = next(r for r in simple.suppliers2()["rows"] if r.name == s)
		self.assertEqual((row.owe, row.credit), (0, 500))
		self.assertEqual(self.info("Supplier", s)["total"], -500)

	def test_supplier_payment_beyond_the_fund_is_refused(self):
		s, (only,) = self.supplier((900000000, 5))
		with self.assertRaises(frappe.ValidationError):
			payments.pay_party("Supplier", s, 900000000, "Cash", self.pick({only: 900000000}, "Supplier", s))
