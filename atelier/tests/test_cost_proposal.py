import unittest
from decimal import Decimal as D

import frappe
from frappe.utils import add_months, nowdate

from atelier import api, cost_proposal, costing, labour, quote_chat, simple
from atelier.tests.test_costing import cost, place

MONTH = nowdate()[:7]


class TestRhythm(unittest.TestCase):
	def test_monthly_leaves_the_running_month_out(self):
		out = cost_proposal.rhythm({"2026-10": 40000, "2026-11": 44000, "2026-12": 5000}, "2026-12")
		self.assertEqual((out["amount"], out["every"]), (42000, 1))

	def test_a_bill_covers_the_months_until_the_next(self):
		out = cost_proposal.rhythm({"2026-03": 12000, "2026-06": 12000, "2026-09": 15000}, "2026-10")
		self.assertAlmostEqual(out["amount"], 39000 / 9)
		self.assertEqual((out["every"], out["last"]), (3, "2026-09"))

	def test_one_payment_and_what_the_manager_says_it_covers(self):
		self.assertEqual(cost_proposal.rhythm({"2026-12": 12000}, "2026-12")["amount"], 12000)
		self.assertEqual(cost_proposal.rhythm({"2026-12": 12000}, "2026-12", 3)["amount"], 4000)
		self.assertIsNone(cost_proposal.rhythm({}, "2026-12"))
		self.assertIsNone(cost_proposal.rhythm({"2026-11": -500}, "2026-12"))


class TestProposal(unittest.TestCase):
	def setUp(self):
		frappe.db.savepoint("proposal_test")
		self.addCleanup(self.rollback)
		costing._store_archive(costing._storage(), [dict(costing._empty(), open=8)])
		costing._store_archive(costing._key("wages", api._company()), [labour.DEFAULTS])
		self.forget()

	def forget(self):
		frappe.local.atelier_order_costs = frappe.local.atelier_wage_key = None

	def rollback(self):
		frappe.db.rollback(save_point="proposal_test")
		self.forget()

	def doc(self, **kw):
		d = costing._load()
		d.update(kw)
		return d

	def propose(self, **kw):
		return cost_proposal.propose(self.doc(**kw), MONTH, {})

	def test_productive_hours_and_method(self):
		out = self.propose(places=[place(name="LOCOR", perDay=8), place("p2", "PC", 60000, perDay=8), place("p3", "SkyCut", 0, perDay=4)],
			costs=[cost(amount=30000)])
		roll, design, cut = (out["places"][k] for k in ("p1", "p2", "p3"))
		# 24 days x 8 h: 85% for a machine, 80% for a person; 4 hours written by the manager are already the real ones
		self.assertEqual((roll["hours"], design["hours"], cut["hours"]), (163.2, 153.6, 96))
		self.assertEqual([x["role"] for x in (roll, design, cut)], ["roll", "design", "cut"])
		share = 30000 * 163.2 / (163.2 + 153.6 + 96)
		self.assertAlmostEqual(roll["rate"], (20000 + 10000 + share) / 163.2, places=2)
		self.assertAlmostEqual(sum(x["rate"] for x in roll["parts"]), roll["rate"], places=2)
		self.assertAlmostEqual(out["total"], sum(x["month"] for x in out["places"].values()))

	def test_serving_machine_goes_to_the_others(self):
		out = self.propose(places=[place(name="LOCOR", price=0, perDay=8), place("p2", "Xerox", 0, perDay=4), place("p3", "PC Operateur", 60000)],
			costs=[cost("c1", "برنامج", 6000, to=["p3"])])
		a, b, c = (out["places"][k] for k in ("p1", "p2", "p3"))
		self.assertEqual((c["state"], c["rate"]), ("support", 0))
		self.assertAlmostEqual(a["month"] + b["month"], 1000 + 500 + 6000)
		self.assertAlmostEqual(a["month"] / b["month"], 163.2 / 96)

	def test_whole_hour_of_the_person_on_every_machine(self):
		machines = [place(name="LOCOR", price=0, perDay=8), place("p2", "SkyCut", 0, perDay=8), place("p3", "PC", 0, perDay=8)]
		wages = [dict(cost("w1", "طابعان", 100000, to=["p1", "p2"], cat="k2"), people=2), cost("w2", "مصمم", 60000, to=["p3"], cat="k2")]
		out = self.propose(places=machines, costs=wages)["places"]
		hour = 24 * 8 * .8
		self.assertEqual([out[k]["rate"] for k in ("p1", "p2", "p3")], [round(50000 / hour, 2)] * 2 + [round(60000 / hour, 2)])
		self.assertAlmostEqual(out["p1"]["parts"][0]["rate"], 50000 / hour)
		# both on every machine: one of them runs it, not both
		for w in wages:
			w["to"] = "all"
		self.assertEqual(self.propose(places=machines, costs=wages)["places"]["p1"]["rate"], round(160000 / 3 / hour, 2))

	def test_salaries_moved_before_know_how_many_they_pay(self):
		costing._store_archive(costing._key("wages", api._company()), [dict(labour.DEFAULTS, workers=2, hours=7)])
		costing._store_archive(costing._storage(), [dict(rev=1, life=60, days=24, keep=30, places=[], cats=costing._empty()["cats"],
			costs=[cost(name="عمال الطباعة", amount=100000, cat="k2"), cost("c2", "الكراء")])])
		doc = costing._load()
		self.assertEqual((doc["costs"][0]["people"], doc["open"]), (2, 7))
		self.assertEqual([c["people"] for c in costing.clean(doc)["costs"]], [2, 1])

	def test_own_life_of_a_machine(self):
		p = dict(place(price=120000), life=120)
		self.assertEqual(self.propose(places=[p])["places"]["p1"]["wear"], 1000)
		self.assertEqual(costing.clean(self.doc(places=[p]))["places"][0]["life"], 120)
		with self.assertRaises(frappe.ValidationError):
			costing.clean(self.doc(places=[dict(p, role="zz")]))

	def test_nothing_moves_before_the_approval(self):
		# saved by the previous version: no approval, no price kept
		old = dict(self.doc(places=[place(perDay=8)], costs=[cost()]))
		costing._store_archive(costing._storage(), [old])
		before = costing.compute(old, MONTH)["places"]["p1"]["rate"]
		self.assertEqual(costing.place_rates()[0]["rate"], before)
		old["costs"][0]["amount"] = 90000
		view = costing.cost_save(frappe.as_json(old))
		self.assertEqual(costing.place_rates()[0]["rate"], before)
		row = view["calc"]["next"]["places"]["p1"]
		self.assertEqual((row["now"], row["state"]), (before, "wait"))
		with self.assertRaises(frappe.ValidationError):
			costing.cost_approve(view["doc"]["rev"], {"p1": row["rate"] - 5})
		view = costing.cost_approve(view["doc"]["rev"], {"p1": row["rate"]})
		self.assertEqual(costing.place_rates()[0]["rate"], row["rate"])
		self.assertEqual(view["calc"]["next"]["places"]["p1"]["state"], "ok")
		# a higher rent asks again and changes nothing by itself
		d = view["doc"]
		d["costs"][0]["amount"] = 150000
		view = costing.cost_save(frappe.as_json(d))
		self.assertEqual(view["calc"]["next"]["places"]["p1"]["state"], "changed")
		self.assertEqual(costing.place_rates()[0]["rate"], row["rate"])
		costing.cost_unapprove(view["doc"]["rev"], "p1")
		self.assertEqual(costing.place_rates()[0]["rate"], before)

	def test_new_machine_has_no_price_until_approved(self):
		d = self.doc(places=[dict(place(perDay=8), ok=dict(rate=1))])
		self.assertIsNone(costing.cost_preview(frappe.as_json(d))["next"]["places"]["p1"]["now"])
		view = costing.cost_save(frappe.as_json(d))  # an approval sent by the page is ignored
		self.assertEqual(costing.place_rates(), [])
		rate = view["calc"]["next"]["places"]["p1"]["rate"]
		costing.cost_save(frappe.as_json(view["doc"]), "p1", rate)
		self.assertEqual(costing.place_rates()[0]["rate"], rate)

	def account(self, label, number=None, kind=""):
		company = api._company()
		parent = frappe.db.get_value("Account", dict(company=company, root_type="Expense", is_group=1, parent_account=["is", "set"]), "name")
		return frappe.get_doc(dict(doctype="Account", company=company, parent_account=parent, account_name=label,
			account_number=number, account_type=kind, is_group=0, root_type="Expense")).insert().name

	def pay(self, account, amount, months_ago, remark="دفعة"):
		company = api._company()
		box = frappe.db.get_value("Account", dict(company=company, account_type="Cash", is_group=0), "name")
		center = frappe.db.get_value("Company", company, "cost_center")
		doc = frappe.get_doc(dict(doctype="Journal Entry", company=company, voucher_type="Journal Entry", user_remark=remark,
			posting_date=add_months(nowdate(), -months_ago), accounts=[
				dict(account=account, debit_in_account_currency=amount, cost_center=center),
				dict(account=box, credit_in_account_currency=amount, cost_center=center)]))
		doc.insert()
		doc.submit()
		return doc.name

	def test_books_are_read_and_accepted_with_one_click(self):
		rent, repair = self.account("كراء تجريبي للورشة"), self.account("إصلاح تجريبي", "61599")
		self.pay(rent, 30000, 2)
		self.pay(rent, 30000, 1)
		self.pay(repair, 5000, 1)
		power = self.account("كهرباء تجريبية", "60739", "Cost of Goods Sold")
		self.pay(power, 9000, 4)
		self.pay(power, 9000, 1)
		view = costing.cost_setup()
		keys = [r["key"] for r in view["suggested"]]
		self.assertIn("account:" + rent, keys)
		self.assertNotIn("account:" + repair, keys)  # the machine's fund already covers repairs
		self.assertNotIn("cost", view["suggested"][0])
		self.assertEqual(next(r["amount"] for r in view["suggested"] if r["key"] == "account:" + power), 3000)
		view = costing.cost_accept(view["doc"]["rev"], ["account:" + rent])
		line = next(c for c in view["doc"]["costs"] if c["account"] == rent)
		self.assertEqual(view["calc"]["next"]["costs"][line["id"]], 30000)
		self.assertNotIn("account:" + rent, [r["key"] for r in view["suggested"]])
		self.assertNotIn("الكراء", [m["name"] for m in view["missing"]])

	def test_a_typed_expense_is_replaced_not_doubled(self):
		rent = self.account("كراء تجريبي للورشة")
		self.pay(rent, 42000, 1)
		costing.save(self.doc(costs=[cost(name="كراء المحل", amount=40000)]))
		view = costing.cost_setup()
		row = next(r for r in view["suggested"] if r["key"] == "account:" + rent)
		self.assertEqual((row["kind"], row["was"], row["amount"]), ("replace", 40000, 42000))
		view = costing.cost_accept(view["doc"]["rev"], [row["key"]])
		self.assertEqual(len(view["doc"]["costs"]), 1)
		self.assertEqual(view["calc"]["next"]["costs"]["c1"], 42000)

	def test_first_bill_until_the_books_have_one(self):
		power = self.account("كهرباء تجريبية")
		d = self.doc(costs=[dict(cost(name="الكهرباء", amount=12000, freq="avg", account=power), span=3)])
		view = costing.cost_save(frappe.as_json(d))
		self.assertEqual(view["calc"]["next"]["costs"]["c1"], 4000)
		self.pay(power, 15000, 0)
		self.assertEqual(costing.cost_setup()["calc"]["next"]["costs"]["c1"], 5000)

	def test_two_lines_on_one_account_count_it_once(self):
		read = lambda i, name: cost(i, name, 0, freq="avg", account="E")
		out = cost_proposal.propose(self.doc(costs=[read("c1", "كهرباء"), read("c2", "ماء"), read("c3", "غاز")]), MONTH, {"E": {"2026-10": 9000, "2026-11": 9000}})
		self.assertEqual((out["total"], out["costs"]["c1"]), (9000, 9000))
		power = self.account("كهرباء وماء تجريبية")
		self.pay(power, 9000, 1)
		doc = self.doc(costs=[cost("c1", "كهرباء", 0, freq="avg", account=power), cost("c2", "ماء", 0, freq="avg", account=power)])
		self.assertEqual(costing._averages(doc)[power]["amount"], 9000)
		self.assertEqual(sum(costing.compute(doc, MONTH, costing._averages(doc))["costs"].values()), 9000)

	def test_each_payment_goes_to_its_own_line(self):
		power = self.account("كهرباء وماء وغاز تجريبية")
		doc = costing.save(self.doc(costs=[cost("c1", "الكهرباء", 0, freq="avg", account=power), cost("c2", "الماء", 0, freq="avg", account=power), cost("c3", "الغاز", 1500)]))
		self.pay(power, 6000, 1, "فاتورة الكهرباء")
		self.pay(power, 2000, 1, "تسديد فاتورة وماء ديسمبر")
		self.pay(power, 1500, 1, "الغاز")
		self.pay(power, 500, 1, "تسوية")  # no line is named: what is left goes to the first one, once
		out = costing._result(doc)["next"]
		self.assertEqual(out["costs"], {"c1": 6500, "c2": 2000, "c3": 1500})
		self.assertEqual(out["total"], 10000)
		self.assertEqual((out["last"]["c2"]["amount"], out["last"]["c3"]["amount"]), (2000, 1500))

	def test_a_payment_made_for_a_line_is_read_there(self):
		from uuid import uuid4
		from atelier import expenses
		expenses.install()
		power = self.account("كهرباء وماء وغاز تجريبية")
		doc = costing.save(self.doc(costs=[cost("c1", "الكهرباء", 6000), dict(cost("c2", "الماء", 2000), every=2, freq="n"), cost("w1", "مصمم", 45000, cat="k2"),
			dict(cost("g1", "مكتب", 60000), every=120, freq="n")]))
		usual = {x["id"]: x for x in expenses.options()["usual"]}
		self.assertEqual({k: x["amount"] for k, x in usual.items()}, {"c1": 6000, "c2": 2000, "w1": 45000})  # a desk is not paid again
		self.assertEqual(usual["c2"]["account"], next((a["value"] for a in costing._accounts(doc) if "ماء" in a["label"]), ""))
		book = lambda amount, line, text="دفعة": expenses.book(str(uuid4()), text, amount, power, "due", nowdate(), partner="work", cost=line)
		book(3000, "c2")
		book(20000, "w1", "تسبيق")
		view = costing.cost_setup()
		ask = [r for r in view["suggested"] if r["key"].startswith("paid:")]
		self.assertEqual([(r["name"], r["was"], r["amount"]) for r in ask], [("الماء", 1000, 1500)])  # an advance never changes a wage
		self.assertNotIn("account:" + power, [r["key"] for r in view["suggested"]])
		self.assertEqual(view["calc"]["next"]["costs"], {"c1": 6000, "c2": 1000, "w1": 45000, "g1": 500})
		usual = {x["id"]: x for x in expenses.options()["usual"]}
		self.assertEqual((usual["c2"]["account"], usual["c2"]["paid"]), (power, nowdate()))
		self.assertEqual((usual["w1"]["amount"], usual["w1"]["paid"]), (25000, ""))  # what is left of the wage
		view = costing.cost_accept(view["doc"]["rev"], [ask[0]["key"]])
		self.assertEqual(view["calc"]["next"]["costs"], {"c1": 6000, "c2": 1500, "w1": 45000, "g1": 500})
		journal = book(100, "deleted")  # the line is gone: the payment still stands
		self.assertEqual(frappe.db.get_value("Journal Entry", journal, "docstatus"), 1)
		self.assertEqual(doc["costs"][3]["gear"], True)

	def test_a_payment_that_comes_back_makes_its_own_line(self):
		from uuid import uuid4
		from atelier import expenses
		expenses.install()
		web = self.account("اشتراكات برامج تجريبية")
		costing.save(self.doc(costs=[cost("c1", "الكراء", 40000)]))
		token = str(uuid4())
		book = lambda key=token, text="اشتراك Canva", every=2, account=web, **more: expenses.book(key, text, 2400, account, "due", nowdate(), partner="work", every=every, **more)
		journal = book()
		self.assertEqual(book(), journal)  # pressed twice: one payment and one line
		line = next(c for c in costing._load()["costs"] if c["name"] == "اشتراك Canva")
		self.assertEqual((line["freq"], line["every"], line["amount"], line["to"], line["gear"]), ("n", 2, 2400, "all", False))
		self.assertEqual(costing.cost_setup()["calc"]["next"]["costs"][line["id"]], 1200)
		usual = expenses.options()["usual"]
		self.assertEqual([(x["name"], x["paid"]) for x in usual], [("الكراء", ""), ("اشتراك Canva", nowdate())])  # what is left to pay comes first
		self.assertEqual(usual[1]["account"], web)
		book(str(uuid4()), every=1)  # the same name again: its line, not a second one
		self.assertEqual(len(costing._load()["costs"]), 2)
		for wrong in (dict(every=0.5), dict(every=99), dict(sales_order="x")):
			with self.assertRaises(frappe.ValidationError):
				book(str(uuid4()), "شيء آخر", **wrong)
		repair = self.account("صيانة تجريبية")
		frappe.db.set_value("Account", repair, "account_number", "6159")
		self.assertFalse(expenses.options()["kinds"][repair]["monthly"])
		with self.assertRaises(frappe.ValidationError):
			book(str(uuid4()), "تصليح", account=repair)  # repairs are in the machines already

	def test_furniture_ends_as_a_machine_does(self):
		desk = dict(cost("g1", "مكتب", 60000, freq="n", every=60), gear=True)
		at = lambda month: cost_proposal.propose(self.doc(costs=[dict(desk, bought="2026-01")]), month, {})
		self.assertEqual((at("2030-12")["total"], at("2031-01")["total"]), (1000, 300))
		self.assertEqual(at("2031-01")["over"], ["g1"])
		saved = costing.save(self.doc(costs=[cost("g1", "مكتب", 60000, freq="n", every=120), cost("c1", "كراء سنة", 480000, freq="n", every=12)]))
		self.assertEqual([(c["gear"], c["bought"]) for c in saved["costs"]], [(True, nowdate()[:7]), (False, "")])

	def test_hidden_suggestion_comes_back(self):
		view = costing.cost_setup()
		self.assertIn("الكراء", [m["name"] for m in view["missing"]])
		view = costing.cost_skip(view["doc"]["rev"], "missing:الكراء")
		self.assertNotIn("الكراء", [m["name"] for m in view["missing"]])
		self.assertIn("الكراء", [m["name"] for m in costing.cost_skip(view["doc"]["rev"])["missing"]])

	def test_orders_switch_only_when_asked(self):
		self.assertEqual(labour.rates(), labour.own_rates())
		wages = cost("w", "أجور", 60000, cat="k2")
		view = costing.cost_save(frappe.as_json(self.doc(places=[place(name="LOCOR", perDay=8), place("p2", "PC", 60000, perDay=8)], costs=[wages])))
		with self.assertRaises(frappe.ValidationError):
			costing.cost_orders(view["doc"]["rev"], 1)  # nothing approved yet
		prices = {k: v["rate"] for k, v in view["calc"]["next"]["places"].items()}
		view = costing.cost_approve(view["doc"]["rev"], prices)
		own = labour.own_rates()
		self.assertEqual(labour.rates()["designRate"], own["designRate"])
		customer = frappe.db.get_value("Customer", {"disabled": 0}, "name")
		row = dict(text="تصميم", qty=1, rate=5000, unit="قطعة", work=dict(service="design", minutes=60))
		order = lambda: simple.quick_order(dict(customer=customer, lines=[row]))["sales_order"]
		hourly = lambda name: simple.card_cost(name)["work"]["items"][0]["hourly"]
		earlier = order()
		plan = dict(area=D(14), patterns=[], slots=1, groups=1, cut_m=D(0))
		job = lambda cut=False: quote_chat.workshop_cost(plan, 1, D(14), cut, D(0), D(0), None)[1]
		before, cutting = job(), job(True)
		view = costing.cost_orders(view["doc"]["rev"], 1)
		self.forget()
		new = labour.rates()
		self.assertEqual(new["designRate"], prices["p2"])
		self.assertEqual((hourly(earlier), hourly(order())), (own["designRate"], prices["p2"]))
		self.assertAlmostEqual(sum(x["rate"] for x in new["parts"]), new["designRate"], places=2)
		# one printed hour and half an hour of preparation, the operator counted once
		parts = job()
		self.assertAlmostEqual(float(parts["printing"] + parts["labour"]), prices["p1"] * 1.5, places=2)
		# no approved cutter: cutting keeps the price it had
		now = job(True)
		self.assertAlmostEqual(float(now["cutting"]), float(cutting["cutting"] + cutting["cut_hours"] * D(str(own["printRate"]))), places=4)
		self.assertTrue(labour.work_settings()["unified"])
		costing.cost_orders(view["doc"]["rev"], 0)
		self.forget()
		self.assertEqual(job(), before)

	def test_wages_are_needed_before_orders_switch(self):
		view = costing.cost_save(frappe.as_json(self.doc(places=[place(name="LOCOR", perDay=8)])))
		view = costing.cost_approve(view["doc"]["rev"], {"p1": view["calc"]["next"]["places"]["p1"]["rate"]})
		if view["orders"]["noWages"]:
			with self.assertRaises(frappe.ValidationError):
				costing.cost_orders(view["doc"]["rev"], 1)

	def test_only_managers(self):
		user = frappe.session.user
		self.addCleanup(frappe.set_user, user)
		frappe.set_user("Guest")
		for call in (lambda: costing.cost_approve(0, {}), lambda: costing.cost_unapprove(0, "p1"), lambda: costing.cost_accept(0, []),
				lambda: costing.cost_skip(0, "x"), lambda: costing.cost_orders(0, 1)):
			with self.assertRaises(frappe.PermissionError):
				call()
