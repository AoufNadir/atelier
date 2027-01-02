"""One figure for what a customer owes and one for what an order brings, whatever the page. Rolled back."""
import json
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_days, flt, nowdate

from atelier import api, assistant, home, materials, opening, payments, profitability, projects, returns, simple
from atelier.tests import rollback
from atelier.tests.test_finance_paths import _order


class TestOneFigure(IntegrationTestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("one_figure")
		self.commit = patch.object(frappe.db, "commit", lambda *a, **k: None)
		self.commit.start()
		self.c = frappe.get_doc({"doctype": "Customer", "customer_name": "رقم واحد " + frappe.generate_hash(length=6)}).insert().name
		self.cash = api._cash_account("Cash", api._company())
		api.record_payment(frappe.get_doc({"doctype": "Customer", "customer_name": "سيولة " + frappe.generate_hash(length=6)}).insert().name, 50000, "Cash")

	def tearDown(self):
		self.commit.stop()
		rollback("one_figure")

	def job(self, qty, rate, advance=0):
		return simple.quick_order(json.dumps({"customer": self.c, "subject": "رقم واحد", "advance": advance, "mode": "Cash",
			"lines": [{"text": "عمل", "qty": qty, "rate": rate}]}))["sales_order"]

	# ------------------------------------------------------------ debt
	def assertOwes(self, expected):
		"""Every page that names a figure for this customer names this one, and every total is the same total."""
		row = next(r for r in simple.customers2()["rows"] if r.name == self.c)
		money = simple.money3()["debtors"]
		mine = next((d.amount for d in money if d.customer == self.c), 0)
		page = api.customer(self.c)
		self.assertAlmostEqual(row.balance, expected, 2)
		self.assertAlmostEqual(page["commercial"]["total"], expected, 2)
		self.assertAlmostEqual(simple.customer_credit(self.c)["owes"], expected, 2)
		self.assertAlmostEqual(simple._client(self.c)["owes"], expected, 2)
		self.assertAlmostEqual(mine, max(0, expected), 2)
		total = payments.owed()
		pj = projects.projects()
		self.assertAlmostEqual(sum(d.amount for d in money), total, 2)
		dues = payments.customer_dues()
		self.assertEqual(set(dues), {d.customer for d in money})
		for d in money:  # the jobs shown beside a debt explain all of it
			told = dues[d.customer]
			self.assertAlmostEqual(sum(j["left"] for j in told["jobs"]) + told["opening"] - told["credit"], d.amount, 2)
		self.assertAlmostEqual(home.home_today()["money"]["owed"], total, 2)
		self.assertAlmostEqual(pj["owed"], total, 2)
		self.assertAlmostEqual(api._money()["receivable"], total, 2)
		for p in pj["customers"]:
			if p["customer"] == self.c:
				self.assertAlmostEqual(p["owed"], max(0, expected), 2)
		return next((d for d in money if d.customer == self.c), None)

	def test_debt_is_the_same_everywhere(self):
		self.assertOwes(0)
		opening.add_opening("Customer", self.c, 5000, add_days(nowdate(), -90), "دين قديم")
		d = self.assertOwes(5000)  # a debt with no invoice was missing from the money page
		self.assertEqual((d.opening, d.unbilled, d.late), (5000, 0, 0))
		so = self.job(10, 1000, 4000)
		d = self.assertOwes(11000)
		self.assertEqual((d.invoices, d.unbilled), (5000, 6000))
		row = simple.partial_info(so)["lines"][0]["row"]
		simple.partial_deliver(so, json.dumps({row: 4}))
		self.assertOwes(11000)
		simple.move(so, "done")
		self.assertOwes(11000)
		returns.create_return(so, json.dumps({returns.return_info(so)["lines"][0]["row"]: 1}))
		self.assertOwes(10000)
		api.record_payment(self.c, 10000, "Cash")
		self.assertOwes(0)
		api.record_payment(self.c, 700, "Cash")
		self.assertOwes(-700)  # his money with us: never taken off what the others owe
		self.assertIn(self.c, payments.receivables([self.c]))

	def test_late_is_what_is_past_its_date_less_his_credit(self):
		so = self.job(1, 1000)
		simple.move(so, "done")
		inv = frappe.db.get_value("Sales Invoice Item", {"sales_order": so, "docstatus": 1}, "parent")
		frappe.db.set_value("Sales Invoice", inv, "due_date", add_days(nowdate(), -40))
		old = simple.morning()["owed_old"]
		d = self.assertOwes(1000)
		self.assertEqual((d.late, d.late_amount, d.old_amount), (40, 1000, 1000))
		api.record_payment(self.c, 300, "Cash")
		d = self.assertOwes(700)
		self.assertAlmostEqual(d.late_amount, 700, 2)
		self.assertAlmostEqual(simple.morning()["owed_old"], old - 300, 2)
		self.assertIn(self.c, "".join(assistant.receivables(payments.receivables([self.c]).values(), "DZD")["lines"]))

	# ------------------------------------------------------------ profit
	def assertProfit(self, so, sale, cost):
		profit = sale - cost if cost else None
		day = nowdate()
		report = next(r for r in materials.profit_report("custom", day, day)["rows"] if r["order"] == so)
		listed = next(r for r in simple.reports2("custom", day, day)["profit"] if r["name"] == so)
		card = simple.card_cost(so)["real"]
		self.assertAlmostEqual(report["sale"], sale, 2)
		self.assertAlmostEqual(report["cost"], cost, 2)
		self.assertEqual((report["profit"], listed["result"], card["profit"]), (profit, profit, profit))
		self.assertEqual((listed["revenue"], card["sale"], card["cost"]), (report["sale"], report["sale"], report["cost"]))
		self.assertAlmostEqual(sum(report["parts"].values()), cost, 2)
		return report

	def test_profit_is_the_same_everywhere(self):
		item = materials.add_material("مادة رقم واحد", "قطعة", family="count")
		materials.stock_count(item, 100, rate=50)
		so = self.job(10, 1000, 4000)
		r = self.assertProfit(so, 10000, 0)
		self.assertIsNone(r["margin"])  # nothing recorded is not a 100% margin
		materials.stock_issue(item, 20, sales_order=so)
		self.assertProfit(so, 10000, 1000)
		materials.outsource_cost(so, 400, None, "طبع")
		self.assertProfit(so, 10000, 1400)
		account = api.expense_options()["accounts"][0].name
		paid = api.record_expense(account, 300, "Cash", "نقل الطلب", so)["name"]
		self.assertProfit(so, 10000, 1700)
		self.assertEqual([(x.name, x.description, x.amount) for x in simple.card_cost(so)["expenses"]], [(paid, "نقل الطلب", 300)])
		api.record_expense(account, 999, "Cash", "مصروف عام")
		self.assertProfit(so, 10000, 1700)
		simple.move(so, "done")
		self.assertProfit(so, 10000, 1700)
		returns.create_return(so, json.dumps({returns.return_info(so)["lines"][0]["row"]: 1}))
		r = self.assertProfit(so, 9000, 1700)
		self.assertEqual((r["price"], r["margin"]), (10000, 81.1))

	def test_wholly_returned_order_is_a_loss(self):
		item = materials.add_material("مادة رقم واحد ب", "قطعة", family="count")
		materials.stock_count(item, 10, rate=50)
		so = self.job(2, 1000)
		materials.stock_issue(item, 4, sales_order=so)
		simple.move(so, "done")
		returns.create_return(so, json.dumps({returns.return_info(so)["lines"][0]["row"]: 2}))
		r = self.assertProfit(so, 0, 200)
		self.assertIsNone(r["margin"])
		report = materials.profit_report("custom", nowdate(), nowdate())
		self.assertGreaterEqual(report["losses"], 1)
		self.assertGreaterEqual(report["under"], 1)

	def test_tax_is_not_profit(self):
		doc = simple.doc_settings()
		simple.save_doc_settings(json.dumps({**doc, "tva": 1, "tva_rate": 19}))
		so = self.job(1, 1000)
		materials.outsource_cost(so, 400, None, "طبع")
		self.assertProfit(so, 1000, 400)

	def test_month_result_keeps_the_cost_of_returned_work(self):
		item = materials.add_material("مادة رقم واحد ج", "قطعة", family="count")
		materials.stock_count(item, 100, rate=50)
		so = self.job(10, 1000)
		materials.stock_issue(item, 20, sales_order=so)
		row = simple.partial_info(so)["lines"][0]["row"]
		simple.partial_deliver(so, json.dumps({row: 4}))
		simple.move(so, "done")
		returns.create_return(so, json.dumps({returns.return_info(so)["lines"][0]["row"]: 1}))
		rows = [r for r in profitability.profitability(nowdate())["current"]["rows"] if r["so"] == so]
		self.assertEqual((sum(r["sale"] for r in rows), sum(r["booked"] for r in rows)), (900000, 100000))

	def test_cost_stays_with_the_manager(self):
		user = "one-figure-sales@example.test"
		simple.save_user(user, "One Figure", "sales")
		so = self.job(1, 1000)
		frappe.set_user(user)
		try:
			for refused in (materials.profit_report, simple.reports2, lambda: simple.card_cost(so)):
				self.assertRaises(frappe.PermissionError, refused)
			self.assertEqual(simple.customer_credit(self.c)["owes"], 1000)
		finally:
			frappe.set_user("Administrator")
