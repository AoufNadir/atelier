import unittest

import frappe
from frappe.utils import add_months, nowdate

from atelier import api, costing


def place(id="p1", name="طابعة اللفّة", price=1200000, bought=None, perDay=4, fund=None, buys=()):
	return dict(id=id, name=name, price=price, bought=bought or nowdate()[:7], perDay=perDay, fund=fund, buys=list(buys))


def cost(id="c1", name="الكراء", amount=40000, to="all", freq="m", every=1, cat="k1", account=""):
	return dict(id=id, name=name, amount=amount, to=to, freq=freq, every=every, cat=cat, account=account)


class TestCosting(unittest.TestCase):
	def setUp(self):
		frappe.db.savepoint("cost_test")
		self.addCleanup(lambda: frappe.db.rollback(save_point="cost_test"))
		costing._store_archive(costing._storage(), [costing._empty()])

	def doc(self, **kw):
		d = costing._empty()
		d.update(rev=costing._load()["rev"], **kw)
		return d

	def test_hour_cost_shares_by_hours(self):
		d = self.doc(places=[place(), place("p2", "Xerox", 900000, perDay=8)],
			costs=[cost(), cost("c2", "مصمم", 30000, to=["p2"], cat="k2")])
		out = costing.cost_save(frappe.as_json(d))["calc"]
		first, second = out["places"]["p1"], out["places"]["p2"]
		# 96 and 192 hours: rent goes one third / two thirds
		self.assertAlmostEqual(first["shared"], 40000 / 3)
		self.assertAlmostEqual(second["shared"], 80000 / 3 + 30000)
		self.assertEqual(first["wear"], 20000)
		self.assertEqual(first["fund"], 10000)
		self.assertAlmostEqual(first["rate"], (20000 + 10000 + 40000 / 3) / 96)
		self.assertAlmostEqual(out["total"], 20000 + 10000 + 15000 + 7500 + 70000)

	def test_fund_keeps_the_past_and_counts_purchases(self):
		bought = str(add_months(nowdate(), -5))[:7]
		saved = costing.save(self.doc(places=[place(bought=bought)]))
		self.assertEqual(costing.compute(saved, nowdate()[:7])["places"]["p1"]["saved"], 50000)
		later = str(add_months(nowdate(), 2))[:7]
		# two months later the amount doubles: only the months from then on change
		p = saved["places"][0]
		changed = dict(p, fund=20000)
		changed["created"], changed["fundLog"] = costing.history(changed, p, later)
		self.assertEqual(costing.saved_in_fund(changed, str(add_months(nowdate(), 4))[:7]), 70000 + 40000)
		buys = [dict(id="b1", name="رأس طباعة", amount=90000, date=nowdate(), journal="")]
		d = dict(saved, places=[dict(p, buys=buys)])
		out = costing.cost_save(frappe.as_json(d))["calc"]["places"]["p1"]
		self.assertEqual((out["spent"], out["balance"]), (90000, -40000))

	def test_ended_machine_keeps_a_replacement_share(self):
		d = self.doc(places=[place(price=240000, bought=str(add_months(nowdate(), -61))[:7])])
		out = costing.compute(costing.save(d), nowdate()[:7])["places"]["p1"]
		self.assertTrue(out["ended"])
		self.assertEqual(out["wear"], 1200)

	def test_every_n_months_and_revision(self):
		d = self.doc(places=[place()], costs=[cost(freq="n", every=12, amount=48000)])
		self.assertEqual(costing.cost_save(frappe.as_json(d))["calc"]["costs"]["c1"], 4000)
		with self.assertRaises(frappe.ValidationError):
			costing.cost_save(frappe.as_json(d))  # the revision moved on

	def test_refused_drafts(self):
		for bad in (dict(places=[place(perDay=25)]), dict(places=[place(name="")]),
				dict(places=[place(), place("p2")]), dict(costs=[cost(to=["nobody"])]),
				dict(costs=[cost(cat="zz")]), dict(places=[place(bought="2999-01")])):
			with self.assertRaises(frappe.ValidationError):
				costing.clean(self.doc(**bad))

	def test_average_from_money_leaves_fund_purchases_out(self):
		company = api._company()
		parent = frappe.db.get_value("Account", dict(company=company, root_type="Expense", is_group=1,
			parent_account=["is", "set"]), "name")
		account = frappe.get_doc(dict(doctype="Account", company=company, parent_account=parent,
			account_name="اختبار متوسط التكلفة", is_group=0, root_type="Expense")).insert().name
		box = frappe.db.get_value("Account", dict(company=company, account_type="Cash", is_group=0), "name")

		def spend(amount, months_ago):
			journal = frappe.get_doc(dict(doctype="Journal Entry", company=company, voucher_type="Journal Entry",
				posting_date=add_months(nowdate(), -months_ago), accounts=[
					dict(account=account, debit_in_account_currency=amount,
						cost_center=frappe.db.get_value("Company", company, "cost_center")),
					dict(account=box, credit_in_account_currency=amount)]))
			journal.insert()
			journal.submit()
			return journal.name

		doc = self.doc(places=[place()], costs=[cost(freq="avg", account=account)])
		self.assertEqual(costing._averages(doc)[account], dict(amount=0, months=0))
		spend(9000, 2)
		linked = spend(3000, 1)
		self.assertEqual(costing._averages(doc)[account], dict(amount=6000, months=2))
		doc["places"][0]["buys"] = [dict(id="b1", name="قطعة", amount=1, date=nowdate(), journal=linked)]
		saved = costing.save(doc)
		self.assertEqual(saved["places"][0]["buys"][0]["amount"], 3000)
		self.assertEqual(costing._averages(saved)[account], dict(amount=4500, months=2))
		frappe.get_doc("Journal Entry", linked).cancel()
		self.assertEqual(costing._result(saved)["places"]["p1"]["spent"], 0)

	def test_import_reads_old_settings_and_leaves_them(self):
		old = dict(designer=50000, operator=40000, workers=2, days=20, hours=8,
			team=[dict(name="مصمم", count=2, amount=50000)],
			devices=[dict(name="Printer", amount=600000, start=nowdate()[:7], months=4, reserve=3000)],
			expenses=[dict(name="الكراء", amount=40000, period=1), dict(name="برنامج", amount=48000, period=12)])
		costing._store_archive(costing._key("wages", api._company()), [old])
		self.assertTrue(costing.cost_setup()["canImport"])
		out = costing.cost_import()
		self.assertEqual([c["name"] for c in out["doc"]["costs"]], ["مصمم", "عمال الطباعة", "الكراء", "برنامج"])
		self.assertEqual(out["calc"]["places"]["d0"]["fund"], 3000)
		self.assertAlmostEqual(out["calc"]["total"], 10000 + 3000 + 100000 + 80000 + 40000 + 4000)
		self.assertEqual(costing._old_settings(), old)
		with self.assertRaises(frappe.ValidationError):
			costing.cost_import()

	def test_only_managers(self):
		user = frappe.session.user
		self.addCleanup(frappe.set_user, user)
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			costing.cost_setup()
