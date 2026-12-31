"""Financial paths on a real test site, each test rolled back afterwards.

Run only on a test site (never a real print shop):
    bench --site test-tour.localhost set-config allow_tests true
    bench --site test-tour.localhost run-tests --module atelier.tests.test_finance_paths

Each test checks the books, not the screen: outstanding, unallocated advances, refunds.
"""

import json
import unittest

import frappe
from frappe.utils import flt

from atelier import api, returns, simple
from atelier.printing import short_ref
from atelier.tests import rollback


def _customer():
	name = "اختبار مالي آلي"
	if not frappe.db.exists("Customer", {"customer_name": name}):
		frappe.get_doc({"doctype": "Customer", "customer_name": name, "customer_group": frappe.db.get_value("Customer Group", {"is_group": 0}),
			"territory": frappe.db.get_value("Territory", {"is_group": 0})}).insert(ignore_permissions=True)
	return frappe.db.get_value("Customer", {"customer_name": name})


def _order(price, advance=0, qty=1):
	rate = None if price is None else flt(price) / qty
	res = simple.quick_order(json.dumps({"customer": _customer(), "subject": "اختبار",
		"lines": [{"text": "بند اختبار", "qty": qty, "rate": rate}], "advance": advance, "mode": "Cash"}, ensure_ascii=False))
	return res["sales_order"]


def _deliver(so):
	simple.move(so, "done")
	return returns._invoice_of(so)


def _unallocated(customer):
	return flt(frappe.db.sql("""select sum(unallocated_amount) from `tabPayment Entry`
		where docstatus=1 and party_type='Customer' and party=%s and payment_type='Receive'""", customer)[0][0])


class TestFinancePaths(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("fin_test")

	def tearDown(self):
		rollback("fin_test")
		frappe.local.message_log = []

	def test_reverse_mistaken_expense_and_stock_count(self):
		from erpnext.accounts.utils import get_balance_on
		from atelier import materials

		cash = api._cash_account("Cash", api._company())
		# Give this test its own cash float, including on a fresh site.
		_order(120, advance=120)
		balance = get_balance_on(cash)
		expense = api.record_expense(api.expense_options()["accounts"][0].name, 120, "Cash", "مصروف اختباري")["name"]
		review = api.correction_preview("expense", expense)
		api.reverse_mistaken_record("expense", expense, review["token"], "تصحيح")
		self.assertEqual(get_balance_on(cash), balance)

		item = materials.add_material("Correction Count ZZ", "قطعة", family="count")
		warehouse = materials.store_for(api._company())
		materials.stock_count(item, 10, rate=20)
		count = materials.stock_count(item, 7)
		review = api.correction_preview("stock_count", count)
		self.assertIn((7, 10), [(row["before"], row["after"]) for row in review["rows"]])
		api.reverse_mistaken_record("stock_count", count, review["token"], "تصحيح")
		self.assertEqual(materials._on_hand(item, warehouse), 10)

	def test_advance_is_deducted_on_delivery(self):
		so = _order(3000, advance=1000)
		inv = frappe.get_doc("Sales Invoice", _deliver(so))
		self.assertEqual(flt(inv.grand_total), 3000)
		self.assertEqual(flt(inv.outstanding_amount), 2000)

	def test_priced_later_advance_reaches_invoice(self):
		so = _order(None, advance=500)
		row = frappe.get_doc("Sales Order", so).items[0].name
		api.price_order(so, json.dumps({row: 2000}))
		self.assertEqual(frappe.db.get_value("Sales Order", so, "docstatus"), 1)
		inv = frappe.get_doc("Sales Invoice", _deliver(so))
		self.assertEqual(flt(inv.outstanding_amount), 1500)

	def test_prior_credit_does_not_displace_tagged_advance(self):
		customer = _customer()
		credit = api.record_payment(customer, 50000, "Cash")
		so = _order(None, advance=500)
		row = frappe.get_doc("Sales Order", so).items[0]
		api.price_order(so, json.dumps({row.name: 2000}))
		invoice = frappe.get_doc("Sales Invoice", _deliver(so))
		self.assertEqual(invoice.outstanding_amount, 1500)
		self.assertEqual(frappe.db.get_value("Payment Entry", credit, "unallocated_amount"), 50000)
		self.assertEqual(frappe.db.get_value("Payment Entry", {"atelier_order": so}, "unallocated_amount"), 0)

	def test_cancel_keeps_advance_as_credit(self):
		cust = _customer()
		before = _unallocated(cust)
		so = _order(900, advance=300)
		returns.cancel_order(so)
		self.assertEqual(frappe.db.get_value("Sales Order", so, "docstatus"), 2)
		self.assertAlmostEqual(_unallocated(cust) - before, 300, places=2)

	def test_cancel_with_refund_pays_back(self):
		so = _order(900, advance=300)
		res = returns.cancel_order(so, refund_mode="Cash")
		self.assertTrue(res["refund"])
		pe = frappe.get_doc("Payment Entry", res["refund"])
		self.assertEqual((pe.payment_type, flt(pe.paid_amount)), ("Pay", 300))

	def test_full_return_with_refund_settles_everything(self):
		so = _order(3000, advance=1500)
		inv = _deliver(so)
		row = frappe.get_doc("Sales Invoice", inv).items[0].name
		res = returns.create_return(so, json.dumps({row: 1}), refund_mode="Cash")
		self.assertTrue(res["refund"])
		self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount")), 0, places=2)
		self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", res["credit_note"], "outstanding_amount")), 0, places=2)

	def test_partial_return_lowers_debt(self):
		so = _order(3000, qty=3)
		inv = _deliver(so)
		row = frappe.get_doc("Sales Invoice", inv).items[0].name
		returns.create_return(so, json.dumps({row: 1}))
		self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount")), 2000, places=2)

	def test_fraction_refused_on_whole_unit(self):
		so = _order(3000, qty=3)
		inv = _deliver(so)
		item = frappe.get_doc("Sales Invoice", inv).items[0]
		if not frappe.db.get_value("UOM", item.uom, "must_be_whole_number"):
			self.skipTest("unit accepts fractions")
		with self.assertRaises(frappe.ValidationError):
			returns.create_return(so, json.dumps({item.name: 0.75}))

	def test_two_returns_with_advance_refund_the_rest(self):
		so = _order(3000, advance=2000, qty=4)
		inv = _deliver(so)
		row = frappe.get_doc("Sales Invoice", inv).items[0].name
		returns.create_return(so, json.dumps({row: 1}))
		self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount")), 250, places=2)
		res = returns.create_return(so, json.dumps({row: 3}), refund_mode="Cash")
		paid = sum(flt(frappe.db.get_value("Journal Entry", n, "total_debit")) for n in res["refund"].split(", "))
		self.assertAlmostEqual(paid, 2000, places=2)
		for n in [inv] + frappe.get_all("Sales Invoice", filters={"return_against": inv, "docstatus": 1}, pluck="name"):
			self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", n, "outstanding_amount")), 0, places=2)

	def _two_lines(self, advance=0):
		res = simple.quick_order(json.dumps({"customer": _customer(), "subject": "اختبار جزئي", "advance": advance, "mode": "Cash",
			"lines": [{"text": "لافتة", "qty": 1, "rate": 400}, {"text": "بطاقات", "qty": 1, "rate": 600}]}, ensure_ascii=False))
		return res["sales_order"]

	def test_statement_advance_and_partial(self):
		so = self._two_lines(advance=500)
		doc = frappe.get_doc("Sales Order", so)
		def balance():
			return api.customer(doc.customer)["commercial"]
		self.assertEqual(balance()["total"], 500)
		simple.partial_deliver(so, json.dumps({doc.items[0].name: 1}))
		self.assertEqual(balance(), {"ledger": -100, "unbilled": 600, "total": 500, "delivered": 0})
		simple.move(so, "done")
		self.assertEqual(balance()["total"], 500)
		self.assertEqual(balance()["unbilled"], 0)
		yesterday = frappe.utils.add_days(doc.transaction_date, -1)
		self.assertFalse(api._commercial_balance(doc.customer, doc.company, yesterday, 0)[1])
		frappe.db.set_value("Sales Order", so, "transaction_date", yesterday)
		self.assertEqual(api._commercial_balance(doc.customer, doc.company, yesterday, 0)[0]["unbilled"], 1000)

	def test_partial_delivery_bills_only_delivered_and_advance_carries(self):
		so = self._two_lines(advance=500)
		first = frappe.get_doc("Sales Order", so).items[0].name
		r = simple.partial_deliver(so, json.dumps({first: 1}))
		inv1 = frappe.get_doc("Sales Invoice", r["invoice"])
		self.assertEqual(flt(inv1.grand_total), 400)
		self.assertAlmostEqual(flt(inv1.outstanding_amount), 0, places=2)  # 400 of the 500 advance
		self.assertFalse(r["complete"])
		simple.move(so, "done")  # the rest only, no duplicate
		invs = frappe.get_all("Sales Invoice Item", filters={"sales_order": so, "docstatus": 1}, pluck="parent", distinct=True)
		self.assertEqual(len(set(invs)), 2)
		inv2 = frappe.get_doc("Sales Invoice", [i for i in set(invs) if i != inv1.name][0])
		self.assertEqual(flt(inv2.grand_total), 600)
		self.assertAlmostEqual(flt(inv2.outstanding_amount), 500, places=2)  # the remaining 100 of the advance

	def test_stale_forms_cannot_apply_a_second_partial_operation(self):
		order = _order(1000, qty=10)
		row = simple.partial_info(order)["lines"][0]["row"]
		simple.partial_deliver(order, {row: 6}, expected={row: 10})
		with self.assertRaises(frappe.ValidationError):
			simple.partial_deliver(order, {row: 2}, expected={row: 10})
		api.record_payment(_customer(), 100, "Cash", order, expected_balance=1000)
		with self.assertRaises(frappe.ValidationError):
			api.record_payment(_customer(), 100, "Cash", order, expected_balance=1000)
		line = returns.return_info(order)["lines"][0]["row"]
		returns.create_return(order, {line: 1}, expected={line: 6})
		with self.assertRaises(frappe.ValidationError):
			returns.create_return(order, {line: 1}, expected={line: 6})
		self.assertEqual(returns.return_info(order)["lines"][0]["left"], 5)

	def test_customer_receipt_retry_and_stale_window(self):
		customer = _customer()
		token = api.customer(customer)["receipt_revision"]
		args = dict(customer=customer, amount=250, mode_of_payment="Cash", receipt_revision=token,
			request_id=frappe.generate_hash(length=24))
		first = api.record_payment(**args)
		self.assertEqual(api.record_payment(**args), first)
		args["request_id"] = frappe.generate_hash(length=24)
		with self.assertRaises(frappe.ValidationError):
			api.record_payment(**args)
		args["receipt_revision"] = api.customer(customer)["receipt_revision"]
		self.assertNotEqual(api.record_payment(**args), first)

	def test_retry_after_lost_confirmation(self):
		from uuid import uuid4

		token = uuid4().hex
		args = {"data": {"customer": _customer(), "lines": [{"text": "QA", "qty": 10, "rate": 100}]}}
		first = api.save_once("quick_order", args, token)
		self.assertEqual(api.save_once("quick_order", args, token)["sales_order"], first["sales_order"])
		with self.assertRaises(frappe.ValidationError):
			api.save_once("record_expense", {}, token)
		with self.assertRaises(frappe.ValidationError):
			api.save_once("save_user", {}, uuid4().hex)
		order = first["sales_order"]
		row = simple.partial_info(order)["lines"][0]["row"]
		args = {"name": order, "qtys": {row: 2}, "expected": {row: 10}}
		token = uuid4().hex
		receipt = api.save_once("partial_deliver", args, token)
		self.assertEqual(api.save_once("partial_deliver", args, token)["invoice"], receipt["invoice"])
		self.assertEqual(simple.partial_info(order)["lines"][0]["left"], 8)
		args["qtys"][row] = 1
		with self.assertRaises(frappe.ValidationError):
			api.save_once("partial_deliver", args, token)

	def test_card_revision_protects_edits(self):
		order = _order(1000)
		before = simple.card(order)
		first = simple.update_card(order, {"title": "QA one"}, revision=before["meta_revision"])
		with self.assertRaises(frappe.ValidationError):
			simple.update_card(order, {"title": "QA two"}, revision=before["meta_revision"])
		self.assertEqual(simple.card(order)["title"], "QA one")
		self.assertEqual(first["lines_revision"], before["lines_revision"])

	def test_delivery_and_its_undo_keep_the_lines_version(self):
		"""The window that delivered an order, then took it back, can still save its lines."""
		from atelier import corrections

		order = _order(1000)
		before = simple.card(order)
		columns = simple.get_config()["columns"]
		simple.move_card(order, next(c["id"] for c in columns if c.get("deliver")))
		self.assertEqual(simple.card(order)["lines_revision"], before["lines_revision"])
		column = next(c["id"] for c in columns if not c.get("deliver"))
		options = json.dumps({"column": column})
		token = corrections.correction_preview("delivery", order, options)["token"]
		corrections.reverse_mistaken_record("delivery", order, token, "QA undo", options)
		after = simple.card(order)
		self.assertEqual(after["lines_revision"], before["lines_revision"])
		lines = after["lines"]
		lines[0]["text"] = "QA after undo"
		saved = simple.update_lines(order, json.dumps(lines, default=str), before["lines_revision"])
		self.assertNotEqual(saved["lines_revision"], before["lines_revision"])
		with self.assertRaises(frappe.ValidationError):
			simple.update_lines(order, json.dumps(lines, default=str), before["lines_revision"])

	def test_opening_rejects_invalid_amounts_before_posting(self):
		from atelier import opening

		cust = _customer()
		before = opening.opening_info("Customer", cust)
		for amount in ("NaN", "Infinity", -1, 0, "0.001"):
			with self.subTest(amount=amount), self.assertRaises(frappe.ValidationError):
				opening.add_opening("Customer", cust, amount)
		self.assertEqual(opening.opening_info("Customer", cust), before)

	def test_purchase_delegation_does_not_grant_finance(self):
		from atelier import opening

		customer = _customer()
		for role in ("sales", "designer", "printer"):
			user = f"finqa-{role}@example.test"
			for grant in (0, 1, 0):
				with self.subTest(role=role, reviewer=grant):
					simple.save_user(user, "Finance QA", role, purchase_reviewer=grant)
					frappe.set_user(user)
					try:
						can = api.boot()["can"]
						self.assertEqual(can["review_purchase_requests"], bool(grant))
						self.assertEqual(can["payment"], role == "sales")
						for action in (lambda: opening.add_opening("Customer", customer, 50),
								lambda: api.record_expense("", 10, "Cash", "QA"),
								lambda: simple.pay_supplier("QA", "Cash", 10), api.money):
							with self.assertRaises(frappe.PermissionError):
								action()
						if role != "sales":
							with self.assertRaises(frappe.PermissionError):
								api.record_payment(customer, 50, "Cash")
						if not grant:
							with self.assertRaises(frappe.PermissionError):
								api.purchase_requests(view="review")
					finally:
						frappe.set_user("Administrator")

	def test_opening_debt_is_balance_not_sales(self):
		from erpnext.accounts.utils import get_balance_on

		from atelier import opening

		cust = _customer()
		before = flt(get_balance_on(party_type="Customer", party=cust, company=api._company()))
		r = opening.add_opening("Customer", cust, 12500, remark="اختبار")
		self.assertEqual(frappe.db.get_value("Journal Entry", r["journal"], "is_opening"), "Yes")
		self.assertAlmostEqual(flt(get_balance_on(party_type="Customer", party=cust, company=api._company())) - before, 12500, places=2)
		income = frappe.db.sql("""select count(*) from `tabGL Entry` g join `tabAccount` a on a.name=g.account
			where g.voucher_no=%s and a.root_type='Income'""", r["journal"])[0][0]
		self.assertEqual(income, 0)
		back = opening.reverse_opening(r["journal"])
		self.assertEqual(frappe.db.get_value("Journal Entry", back["journal"], "reversal_of"), r["journal"])
		self.assertAlmostEqual(flt(get_balance_on(party_type="Customer", party=cust, company=api._company())), before, places=2)
		with self.assertRaises(frappe.ValidationError):
			opening.reverse_opening(r["journal"])

	def test_repeat_order_same_subject_is_accepted(self):
		a = simple.quick_order(json.dumps({"customer": _customer(), "subject": "بطاقات زيارة", "lines": [{"text": "x", "qty": 1, "rate": 100}]}, ensure_ascii=False))
		b = simple.quick_order(json.dumps({"customer": _customer(), "subject": "بطاقات زيارة", "lines": [{"text": "x", "qty": 1, "rate": 100}]}, ensure_ascii=False))
		self.assertNotEqual(a["sales_order"], b["sales_order"])

	def test_seller_can_deliver(self):
		from atelier.simple import save_user

		so = _order(500)
		save_user("seller-t@test.local", "Seller T", "sales")
		frappe.set_user("seller-t@test.local")
		try:
			simple.move(so, "done")
		finally:
			frappe.set_user("Administrator")
		self.assertEqual(flt(frappe.db.get_value("Sales Order", so, "per_billed")), 100)
		dn = frappe.db.get_value("Delivery Note Item", {"against_sales_order": so}, "parent")
		self.assertEqual(frappe.db.get_value("Delivery Note", dn, "owner"), "seller-t@test.local")

	def test_partial_quantities_and_single_invoice_return(self):
		so = _order(1000, qty=10)
		row = simple.partial_info(so)["lines"][0]["row"]
		for invalid in (-1, "bad", "NaN", "inf", True):
			with self.assertRaises(frappe.ValidationError):
				simple.partial_deliver(so, json.dumps({row: 4, "other": invalid}))
		self.assertEqual(simple.partial_info(so)["lines"][0]["left"], 10)
		simple.partial_deliver(so, json.dumps({row: 4}))
		simple.partial_deliver(so, json.dumps({row: 6}))
		lines = returns.return_info(so)["lines"]
		first, second = sorted(lines, key=lambda line: line["qty"])
		with self.assertRaises(frappe.ValidationError):
			returns.create_return(so, json.dumps({first["row"]: 2, second["row"]: -1}))
		result = returns.create_return(so, json.dumps({first["row"]: 2}))
		self.assertAlmostEqual(result["amount"], 200)
		info = returns.return_info(so)
		self.assertAlmostEqual(info["outstanding"], 800)
		self.assertEqual(sorted(line["left"] for line in info["lines"]), [2, 6])

	def test_return_across_two_invoices_of_a_partial_delivery(self):
		so = self._two_lines(advance=500)
		simple.partial_deliver(so, json.dumps({frappe.get_doc("Sales Order", so).items[0].name: 1}))
		simple.move(so, "done")
		info = returns.return_info(so)
		self.assertEqual(len(info["invoices"]), 2)
		res = returns.create_return(so, json.dumps({l["row"]: l["left"] for l in info["lines"]}), refund_mode="Cash")
		self.assertEqual(len(res["credit_note"].split(", ")), 2)
		for inv in info["invoices"]:
			self.assertAlmostEqual(flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount")), 0, places=2)
		paid = sum(flt(frappe.db.get_value("Journal Entry", n, "total_debit")) for n in (res["refund"] or "").split(", ") if n)
		self.assertAlmostEqual(paid, 500, places=2)  # the 500 advance comes back; the rest was never paid

	def test_credit_note_prints(self):
		from atelier.printing import tafqit

		self.assertIn("أربعمائة", tafqit(-400))
		so = _order(3000, qty=3)
		inv = _deliver(so)
		r = returns.create_return(so, json.dumps({frappe.get_doc("Sales Invoice", inv).items[0].name: 1}))
		# documents open in French unless Arabic is asked for; both name the document and the invoice it corrects
		self.addCleanup(frappe.form_dict.pop, "lang", None)
		for lang, title in ((None, "Avoir"), ("fr", "Avoir"), ("ar", "فاتورة دائنة")):
			frappe.form_dict.pop("lang", None)
			if lang:
				frappe.form_dict.lang = lang
			with self.subTest(lang=lang):
				html = frappe.get_print("Sales Invoice", r["credit_note"], print_format="الورشة — عربي — Sales Invoice")
				self.assertIn(title, html)
				self.assertIn(f">{short_ref(r['credit_note'])}<", html)  # RET-2026-00003: never the number of an invoice
				self.assertIn(f">{short_ref(inv)}<", html)

	def test_return_of_a_paid_part_settles_the_other_invoice(self):
		so = self._two_lines(advance=400)
		first = frappe.get_doc("Sales Order", so).items[0].name
		simple.partial_deliver(so, json.dumps({first: 1}))  # 400, paid by the advance
		simple.move(so, "done")  # 600 open
		info = returns.return_info(so)
		row = next(l["row"] for l in info["lines"] if abs(l["rate"] - 400) < 0.01)
		returns.create_return(so, json.dumps({row: 1}))
		out = {i: flt(frappe.db.get_value("Sales Invoice", i, "outstanding_amount")) for i in info["invoices"]}
		self.assertAlmostEqual(sum(out.values()), 200, places=2)  # 600 − the 400 returned
		o = api._order_rows({"name": so}, limit=1)[0]
		self.assertAlmostEqual(flt(o.grand_total) - flt(o.paid), 200, places=2)

	def test_reports_match_the_books(self):
		before = simple.reports2("month")["now"]
		so = _order(3000, advance=1000, qty=3)
		inv = _deliver(so)
		api.record_payment(_customer(), 2000, "Cash", so)
		returns.create_return(so, json.dumps({frappe.get_doc("Sales Invoice", inv).items[0].name: 1}), refund_mode="Cash")
		after = simple.reports2("month")["now"]
		self.assertAlmostEqual(after["invoiced"] - before["invoiced"], 2000, places=2)  # 3000 sold − 1000 returned
		self.assertAlmostEqual(after["collected"] - before["collected"], 2000, places=2)  # 1000 + 2000 in − 1000 paid back
		self.assertAlmostEqual(after["income"] - before["income"], 2000, places=2)

	def _tva_invoice(self, rate, exempt=False):
		simple.save_doc_settings(json.dumps({**simple.doc_settings(), "tva": 1, "tva_rate": rate}))
		cust = _customer()
		frappe.db.set_value("Customer", cust, "atelier_tva_exempt", 1 if exempt else 0)
		inv = frappe.get_doc("Sales Invoice", _deliver(_order(1000)))
		frappe.db.set_value("Customer", cust, "atelier_tva_exempt", 0)
		return inv

	def test_tva_19_on_its_own_account_and_exempt(self):
		saved = simple.doc_settings()
		try:
			self._tva_checks()
		finally:  # the settings are cached: a rollback alone would leave TVA on for the next tests
			simple.save_doc_settings(json.dumps(saved))
			frappe.clear_cache()

	def _tva_checks(self):
		inv = self._tva_invoice(19)
		self.assertAlmostEqual(flt(inv.grand_total), 1190, places=2)
		self.assertTrue(all("19%" in t.account_head for t in inv.taxes), [t.account_head for t in inv.taxes])
		inv9 = self._tva_invoice(9)
		self.assertAlmostEqual(flt(inv9.grand_total), 1090, places=2)
		self.assertTrue(all("19%" not in t.account_head and "9%" in t.account_head for t in inv9.taxes), [t.account_head for t in inv9.taxes])
		ex = self._tva_invoice(19, exempt=True)
		self.assertAlmostEqual(flt(ex.grand_total), 1000, places=2)

	def test_seller_hands_over_his_box_short_by_50(self):
		from erpnext.accounts.utils import get_balance_on

		from atelier import cashbox
		from atelier.simple import save_user

		save_user("seller-h@test.local", "Seller H", "sales")
		so = _order(500)
		frappe.set_user("seller-h@test.local")
		try:
			api.record_payment(_customer(), 500, "Cash", so)
			box = cashbox.my_box()["account"]
			h = cashbox.hand_over(450, "نقص")
		finally:
			frappe.set_user("Administrator")
		main = cashbox.main_cash()
		before = flt(get_balance_on(main))
		cashbox.confirm_handover(h["id"])
		self.assertAlmostEqual(flt(get_balance_on(box)), 0, places=2)
		self.assertAlmostEqual(flt(get_balance_on(main)) - before, 450, places=2)
		diff_acc = cashbox.cash_diff_account(api._company())
		je = frappe.get_all("Journal Entry", filters={"user_remark": ["like", "%Seller H%"], "docstatus": 1}, pluck="name")
		self.assertTrue(frappe.db.exists("GL Entry", {"voucher_no": je[0], "account": diff_acc, "debit": 50}))

	def test_seller_follows_his_handovers_from_count_to_answer(self):
		from atelier import cashbox
		from atelier.simple import save_user

		for who in ("seller-i", "seller-j"):
			save_user(f"{who}@test.local", who, "sales")
		so = _order(900)
		seller = lambda: frappe.set_user("seller-i@test.local")
		try:
			seller()
			self.assertEqual(cashbox.my_box()["hand"], 0)
			first = api.record_payment(_customer(), 500, "Cash", so)
			box = cashbox.my_box()
			self.assertEqual((box["hand"], box["other"], box["today_total"], box["pending"]), (500, 0, 500, None))
			self.assertEqual((box["moves"][0].voucher_no, box["moves"][0].order, box["moves"][0].amount), (first, so, 500))
			self.assertEqual(cashbox.my_box_order(so)["left"], 400)
			with self.assertRaises(frappe.ValidationError):
				cashbox.hand_over(500, expected=300)  # the box changed while counting
			h = cashbox.hand_over(480, "فكة", expected=500)
			box = cashbox.my_box()
			self.assertEqual((box["hand"], box["moves"], box["today_total"], box["pending"]["counted"]), (0, [], 500, 480))
			self.assertEqual([m.voucher_no for m in cashbox.my_handover(h["id"])], [first])

			frappe.set_user("seller-j@test.local")
			for refused in (cashbox.my_handover, cashbox.withdraw_handover):
				with self.assertRaises(frappe.PermissionError):
					refused(h["id"])
			with self.assertRaises(frappe.PermissionError):
				cashbox.confirm_handover(h["id"])

			seller()
			cashbox.withdraw_handover(h["id"])
			self.assertEqual((cashbox.my_box()["hand"], cashbox.my_box()["handovers"]), (500, []))
			h = cashbox.hand_over(480, expected=500)
			frappe.set_user("Administrator")
			cashbox.reject_handover(h["id"], "أعد العدّ")
			seller()
			box = cashbox.my_box()
			self.assertEqual((box["hand"], box["month_diff"], box["handovers"][0]["status"], box["handovers"][0]["note"]), (500, 0, "rejected", "أعد العدّ"))
			with self.assertRaises(frappe.ValidationError):
				cashbox.withdraw_handover(h["id"])  # already answered

			h = cashbox.hand_over(490, expected=500)
			frappe.set_user("Administrator")
			cashbox.confirm_handover(h["id"])
			with self.assertRaises(frappe.ValidationError):
				cashbox.confirm_handover(h["id"])
			seller()
			box = cashbox.my_box()
			self.assertEqual((box["hand"], box["other"], box["moves"], box["month_diff"], box["handovers"][0]["status"]), (0, 0, [], -10, "done"))
		finally:
			frappe.set_user("Administrator")

	def test_credit_note_has_its_own_series(self):
		so = _order(1000)
		inv = _deliver(so)
		r = returns.create_return(so, json.dumps({frappe.get_doc("Sales Invoice", inv).items[0].name: 1}))
		self.assertIn("RET", r["credit_note"])

	def test_purchase_tva_is_recoverable_not_stock_cost(self):
		from erpnext.stock.utils import get_stock_balance

		from atelier import materials

		supplier = frappe.db.get_value("Supplier", {"disabled": 0, "is_internal_supplier": 0}, "name")
		item = materials.add_material("ورق TVA اختبار", "Nos")
		bill = materials.purchase_bill(supplier, json.dumps([{"item_code": item, "qty": 10, "rate": 800}]), paid=0, tva_rate=19)
		self.assertAlmostEqual(bill["total"], 9520, places=2)
		acc = materials.deductible_tva_account(api._company())
		self.assertAlmostEqual(flt(frappe.db.get_value("GL Entry", {"voucher_no": bill["invoice"], "account": acc, "is_cancelled": 0}, "debit")), 1520, places=2)
		store = materials.store_for(api._company())
		value = flt(frappe.db.get_value("Bin", {"item_code": item, "warehouse": store}, "stock_value"))
		self.assertAlmostEqual(value, 8000, places=2)  # the material is worth its price before tax
