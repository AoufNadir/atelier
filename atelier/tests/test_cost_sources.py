import unittest

import frappe
from frappe.utils import nowdate

from atelier import api, cost_proposal, cost_sources, costing, founding, labour
from atelier.tests.test_costing import cost, place

MONTH = nowdate()[:7]


class TestWhomItServes(unittest.TestCase):
	def setUp(self):
		frappe.db.savepoint("sources_test")
		self.addCleanup(self.rollback)
		self.company = api._company()
		costing._store_archive(costing._storage(), [dict(costing._empty(), open=8)])
		costing._store_archive(costing._key("wages", self.company), [labour.DEFAULTS])
		self.forget()
		frappe.db.delete(founding.TABLE, {"company": self.company})

	def forget(self):
		frappe.local.atelier_order_costs = frappe.local.atelier_wage_key = None

	def rollback(self):
		frappe.db.rollback(save_point="sources_test")
		self.forget()

	def doc(self, **kw):
		return dict(costing._load(), **kw)

	def machines(self):
		return [place(name="LOCOR", price=0, perDay=8), place("p2", "SkyCut", 0, perDay=8), place("p3", "PC", 240000, perDay=8, fund=0),
			place("p4", "PC Operateur", 60000, fund=0)]

	def propose(self, **kw):
		return cost_proposal.propose(self.doc(**kw), MONTH, {})["places"]

	def line(self, title, amount, kind="as", day="2026-10-05", **kw):
		return frappe.get_doc(dict(doctype=founding.TABLE, company=self.company, title=title, amount=amount, kind=kind, posting_date=day, **kw)).insert(ignore_permissions=True).name

	def test_a_serving_machine_goes_only_where_it_is_sent(self):
		rows = self.machines()
		rows[3]["to"] = ["p1", "p2"]
		out = self.propose(places=rows, costs=[cost("c1", "برنامج القص", 6000, to=["p4"])])
		# 1,000 a month of its price and 6,000 of its program, half to each; the design hour carries nothing of it
		self.assertAlmostEqual(out["p1"]["month"], 3500)
		self.assertAlmostEqual(out["p2"]["month"], 3500)
		self.assertAlmostEqual(out["p3"]["month"], 4000)

	def test_written_shares(self):
		rows = self.machines()[:3]
		rows[2]["split"] = {"p3": 70, "all": 30}
		out = self.propose(places=rows)
		hours = 163.2 * 2 + 153.6
		self.assertAlmostEqual(out["p3"]["month"], 2800 + 1200 * 153.6 / hours)
		self.assertAlmostEqual(out["p1"]["month"], 1200 * 163.2 / hours)
		self.assertAlmostEqual(sum(x["month"] for x in out.values()), 4000)
		kinds = {l["kind"]: l["rate"] for l in out["p3"]["lines"]}
		self.assertAlmostEqual(kinds["own"], 2800 / 153.6)
		self.assertAlmostEqual(sum(l["rate"] for l in out["p3"]["lines"]), out["p3"]["rate"], places=2)

	def test_shares_are_checked_and_follow_a_deleted_work(self):
		with self.assertRaises(frappe.ValidationError):
			costing.clean(self.doc(places=self.machines(), costs=[dict(cost(), split={"p1": 50, "all": 20})]))
		saved = costing.clean(self.doc(places=self.machines()[:2], costs=[dict(cost(), split={"p1": 50, "p9": 50}, to=["p1"])]))
		self.assertEqual((saved["costs"][0]["split"], saved["costs"][0]["to"]), (None, ["p1"]))
		self.assertEqual(costing.clean(self.doc(places=[dict(place(), to=["p1"])]))["places"][0]["to"], None)

	def test_a_machine_paid_in_several_times_is_one_machine(self):
		self.line("تسبيق شراء ماكينة قص SKY CUT V48", 100000)
		self.line("تكملة الباقي لمكينة SKY CUT V48", 125000, day="2026-10-20")
		self.line("Câble machin skycut 5m", 9500, day="2026-11-02")
		self.line("Mini PC Lenovo ThinkCentre M710q + écran", 52000)
		self.line("LOCOR EASYJET 1801", 1308800)
		pages = [place(name="locor", price=2300000), place("p2", "SkyCut", 250000), place("p3", "PC", 250000), place("p4", "PC Operateur", 55000)]
		view = costing.cost_save(frappe.as_json(self.doc(places=pages)))
		rows = [r for r in view["suggested"] if r["kind"] in ("machine", "price", "part")]
		self.assertEqual({(r["kind"], r["name"], r["amount"]) for r in rows},
			{("price", "locor", 1308800), ("price", "SkyCut", 234500), ("price", "PC Operateur", 52000)})
		view = costing.cost_accept(view["doc"]["rev"], frappe.as_json([r["key"] for r in rows]))
		self.assertEqual({p["name"]: p["price"] for p in view["doc"]["places"]}, {"locor": 1308800, "SkyCut": 234500, "PC": 250000, "PC Operateur": 52000})
		self.assertFalse([r for r in view["suggested"] if r["kind"] in ("machine", "price", "part")])
		# on a page with no machine yet, both payments still make one
		view = costing.cost_save(frappe.as_json(dict(view["doc"], places=[])))
		self.assertEqual(sorted(r["amount"] for r in view["suggested"] if r["kind"] == "machine"), [52000, 234500, 1308800])

	def test_a_machine_added_twice_is_merged(self):
		piece = lambda k, n, a: [dict(key="founding:" + k, name=n, amount=a)]
		pages = [dict(place("p2", "SkyCut", 109500), pieces=piece("a", "تسبيق شراء ماكينة قص SKY CUT V48", 109500)), place("p3", "PC", 250000), place("p4", "PC Operateur", 55000),
			dict(place("p5", "تكملة الباقي لمكينة SKY CUT V48", 125000), pieces=piece("b", "تكملة", 125000)),
			dict(place("p6", 'Mini PC Lenovo ThinkCentre M710q + écran HP 20"', 52000), pieces=piece("c", "Lenovo", 52000))]
		costs = [cost("w", "أجر المشغّل", 50000, to=["p2", "p5"], cat="k2"), dict(cost("c1", "برنامج", 1000, to=["p5", "p3"]), split={"p5": 40, "p3": 60})]
		view = costing.cost_save(frappe.as_json(self.doc(places=pages, costs=costs)))
		rows = [r for r in view["suggested"] if r["kind"] == "merge"]
		self.assertEqual({r["amount"] for r in rows}, {234500, 52000})
		view = costing.cost_accept(view["doc"]["rev"], frappe.as_json([r["key"] for r in view["suggested"] if r["kind"] in ("merge", "aim")]))
		self.assertEqual({p["name"]: (p["price"], len(p["pieces"])) for p in view["doc"]["places"]}, {"SkyCut": (234500, 2), "PC": (250000, 0), "PC Operateur": (52000, 1)})
		self.assertEqual((view["doc"]["costs"][0]["to"], view["doc"]["costs"][1]["split"]), (["p2"], {"p2": 40, "p3": 60}))
		self.assertEqual(next(p["to"] for p in view["doc"]["places"] if p["id"] == "p4"), ["p2"])
		self.assertFalse([r for r in view["suggested"] if r["kind"] == "merge"])

	def test_questions_until_answered(self):
		self.line("quittance impot", 4500, "ex")
		view = costing.cost_save(frappe.as_json(self.doc(places=self.machines(), costs=[cost("w", "أجر المصمم", 50000, to=["p3"], cat="k2")])))
		ask = {q["key"]: q for q in view["questions"]}
		self.assertEqual(ask["wage:p1,p2"]["names"], ["LOCOR", "SkyCut"])
		self.assertIn("missing:الكهرباء", ask)
		self.assertTrue(view["calc"]["next"]["places"]["p1"]["noWage"])
		with self.assertRaises(frappe.ValidationError):  # its hour would look cheaper than it is
			costing.cost_orders(view["doc"]["rev"], 1, {"p1": view["calc"]["next"]["places"]["p1"]["rate"]})
		view = costing.cost_answer(view["doc"]["rev"], "wage:p1,p2", 46080)
		row = view["calc"]["next"]["places"]["p1"]
		self.assertEqual((row["noWage"], row["wage"]), (False, 300))
		view = costing.cost_answer(view["doc"]["rev"], "missing:الكهرباء", 18000, 3)
		line = next(c for c in view["doc"]["costs"] if c["name"] == "الكهرباء")
		self.assertEqual(view["calc"]["next"]["costs"][line["id"]], 6000)
		with self.assertRaises(frappe.ValidationError):
			costing.cost_answer(view["doc"]["rev"], "missing:الكهرباء", 18000, 3)
		tax = next(r for r in view["suggested"] if r["name"] == "الضرائب")
		view = costing.cost_accept(view["doc"]["rev"], [tax["key"]])
		line = next(c for c in view["doc"]["costs"] if c["name"] == "الضرائب")
		self.assertEqual(view["calc"]["next"]["costs"][line["id"]], 1500)
		view = costing.cost_answer(view["doc"]["rev"], "pay:" + line["id"], every=12)
		self.assertEqual(view["calc"]["next"]["costs"][line["id"]], 375)
		self.assertNotIn("pay:" + line["id"], [q["key"] for q in view["questions"]])

	def test_nobody_works_on_it(self):
		view = costing.cost_save(frappe.as_json(self.doc(places=self.machines()[:2], costs=[cost("w", "أجر", 50000, to=["p1"], cat="k2")])))
		view = costing.cost_skip(view["doc"]["rev"], "wage:p2")
		self.assertFalse(view["calc"]["next"]["places"]["p2"]["noWage"])
		self.assertFalse([q for q in view["questions"] if q["kind"] == "wage"])

	def test_one_press_approves_what_was_shown(self):
		view = costing.cost_save(frappe.as_json(self.doc(places=self.machines(), costs=[cost(), cost("w", "أجر المصمم", 50000, to=["p3"], cat="k2")])))
		rate = view["calc"]["next"]["places"]["p3"]["rate"]
		rows = {r["key"]: r for r in view["orders"]["rows"]}
		self.assertEqual((rows["design"]["offer"], rows["roll"]["offer"], rows["roll"]["lacking"]), (rate, None, ["LOCOR"]))
		old = labour.own_rates()["designRate"]
		self.forget()
		self.assertEqual(labour.rates()["designRate"], old)
		view = costing.cost_orders(view["doc"]["rev"], 1, frappe.as_json({"p3": rate}))
		self.forget()
		self.assertEqual(labour.rates()["designRate"], rate)
		self.assertIn("الكراء", [x["name"] for x in labour.rates()["parts"]])
		costing.cost_orders(view["doc"]["rev"], 0)
		self.forget()
		self.assertEqual(labour.rates()["designRate"], old)

	def test_the_founding_register_is_proposed_once(self):
		self.line("LOCOR EASYJET", 1300000)
		self.line("نقل LOCOR", 8000)
		self.line("bureau Réception", 60000)
		self.line("Clé Wifi", 2000)
		self.line("Flash Disque", 1000)
		self.line("زجاج", 50000, "fit")
		self.line("بلومبي", 30000, "fit", "2026-11-05")
		self.line("كراء المحل", 480000, "pre")
		self.line("GPT PLUS", 5000, "ex", MONTH + "-01")
		self.line("in drive", 3000, "ex", "2026-10-05")
		self.line("In Drive", 5000, "ex", "2026-11-05")
		self.line("CNRC", 9000, "ex")
		self.line("Autocollant", 70000, "mat")
		self.line("مال الشريك", 900000, "fund")
		view = costing.cost_save(frappe.as_json(self.doc(places=[place(name="locor", price=1280000, perDay=8)])))
		rows = {r["name"]: r for r in view["suggested"]}
		self.assertEqual((rows["locor"]["kind"], rows["locor"]["was"], rows["locor"]["amount"]), ("price", 1280000, 1308000))
		self.assertEqual(rows["أدوات صغيرة"]["total"], 3000)
		self.assertEqual((rows["تهيئة المحل"]["total"], rows["تهيئة المحل"]["every"]), (80000, 60))
		self.assertEqual((rows["كراء المحل"]["amount"], rows["التنقلات"]["amount"], rows["مصاريف الانطلاق"]["total"]), (40000, 4000, 9000))
		self.assertEqual(view["outside"], dict(goods=70000, advance=0, fund=900000))
		view = costing.cost_accept(view["doc"]["rev"], [r["key"] for r in view["suggested"]])
		self.assertEqual(view["doc"]["places"][0]["price"], 1308000)
		self.assertEqual([r for r in view["suggested"] if r["kind"] != "aim"], [])
		costs = view["calc"]["next"]["costs"]
		named = {c["name"]: costs[c["id"]] for c in view["doc"]["costs"]}
		self.assertAlmostEqual(named["bureau Réception"], 500)
		self.assertAlmostEqual(named["GPT PLUS"], 5000)
		self.line("câble locor", 2000, day="2026-11-20")  # bought later: it joins the machine
		part = next(r for r in costing.cost_setup()["suggested"] if r["kind"] == "part")
		view = costing.cost_accept(view["doc"]["rev"], [part["key"]])
		self.assertEqual(view["doc"]["places"][0]["price"], 1310000)
		# a deleted item is proposed again, the others are not
		d = view["doc"]
		d["costs"] = [c for c in d["costs"] if c["name"] != "تهيئة المحل"]
		self.assertEqual([r["name"] for r in costing.cost_save(frappe.as_json(d))["suggested"]], ["تهيئة المحل"])

	def test_computers_are_directed(self):
		view = costing.cost_save(frappe.as_json(self.doc(places=self.machines())))
		aims = {r["name"]: r["key"] for r in view["suggested"] if r["kind"] == "aim"}
		self.assertEqual(set(aims), {"PC", "PC Operateur"})
		view = costing.cost_accept(view["doc"]["rev"], list(aims.values()))
		rows = {p["name"]: p for p in view["doc"]["places"]}
		self.assertEqual((rows["PC"]["split"], rows["PC Operateur"]["to"]), ({"p3": 70, "all": 30}, ["p1", "p2"]))

	def test_import_brings_the_equipment_and_directs_the_wages(self):
		old = dict(designer=50000, operator=40000, workers=1, days=24, hours=8, team=[dict(name="المصمم", count=1, amount=50000)], expenses=[],
			devices=[dict(name="PC", amount=250000), dict(name="LOCOR", amount=1000000)])
		doc = costing.clean(costing.from_old_settings(old, nowdate()))
		self.assertEqual([c["to"] for c in doc["costs"]], [["d0"], ["d1"]])

	def test_answers_are_kept_when_hidden_suggestions_return(self):
		view = costing.cost_save(frappe.as_json(self.doc(places=self.machines())))
		ids = [p["id"] for p in view["doc"]["places"]]
		for key in ("hours:" + ",".join([*ids, "zz"]), "hours:" + ids[0], "who:c1", "aim:" + ids[0]):
			view = costing.cost_skip(view["doc"]["rev"], key)
		answered = [*("hours:" + x for x in ids), "who:c1"]
		self.assertEqual(view["doc"]["skip"], [*answered, "aim:" + ids[0]])  # once each, unknown places left out
		view = costing.cost_skip(view["doc"]["rev"])
		self.assertEqual(view["doc"]["skip"], answered)
		self.assertEqual(costing.cost_save(frappe.as_json(view["doc"]))["doc"]["skip"], answered)

	def test_only_managers(self):
		user = frappe.session.user
		self.addCleanup(frappe.set_user, user)
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			costing.cost_answer(0, "x")
