"""«الرئيسية»: every job that needs the manager is there once, with nothing cut off, and money that was delivered and
not paid is counted even when its card is archived. Rolled back."""
import json
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_days, flt, nowdate

from atelier import api, home, simple
from atelier.tests import rollback


class TestHomePage(IntegrationTestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("home_page")
		self.commit = patch.object(frappe.db, "commit", lambda *a, **k: None)
		self.commit.start()
		self.c = frappe.get_doc({"doctype": "Customer", "customer_name": "الرئيسية " + frappe.generate_hash(length=6)}).insert().name
		self.before = home.home_today()

	def tearDown(self):
		frappe.set_user("Administrator")
		self.commit.stop()
		rollback("home_page")

	def job(self, title="عمل", rate=1000, due=0, advance=0):
		name = simple.quick_order(json.dumps({"customer": self.c, "subject": title, "advance": advance, "mode": "Cash",
			"lines": [{"text": title, "qty": 1, "rate": rate}]}))["sales_order"]
		simple.update_card(name, json.dumps({"due": add_days(nowdate(), due)}))
		return name

	def row(self, name, page=None):
		return next((r for r in (page or home.home_today())["jobs"] if r["name"] == name), None)

	def test_each_job_by_its_date(self):
		late, today, tomorrow, later = (self.job(due=n) for n in (-3, 0, 1, 9))
		page = home.home_today()
		self.assertEqual([self.row(n, page)["days"] for n in (late, today, tomorrow)], [-3, 0, 1])
		self.assertIsNone(self.row(later, page))  # nothing to do about it yet
		self.assertEqual(page["load"][add_days(nowdate(), 9)] - self.before["load"].get(add_days(nowdate(), 9), 0), 1)

	def test_no_job_is_cut_off_or_counted_twice(self):
		names = [self.job("بلا سعر", None, 20) for _ in range(9)]  # the page used to stop at six
		frappe.db.sql("update `tabSales Order` set creation=%s where name in %s", (add_days(nowdate(), -5), names))
		page = home.home_today()
		mine = [r for r in page["jobs"] if r["name"] in names]
		self.assertEqual((len(mine), all(r["unpriced"] for r in mine)), (9, True))
		self.assertFalse([x for x in page["decisions"] if x["kind"] == "unpriced"])

	def test_ready_job_can_be_delivered(self):
		name = self.job()
		self.assertFalse(self.row(name)["ready"])
		cfg = simple.get_config()
		order = [c["id"] for c in cfg["columns"]]
		simple.move_card(name, order[order.index(simple._deliver_col(cfg)) - 1])
		page = home.home_today()
		self.assertTrue(self.row(name, page)["ready"])
		simple.move_card(name, page["deliver_column"])
		page = home.home_today()
		self.assertIsNone(self.row(name, page))
		self.assertIn(name, [r["name"] for r in page["owed_orders"]])

	def test_delivered_debt_survives_the_archive(self):
		name = self.job(rate=1000, advance=300)
		simple.move(name, "done")
		mine = lambda: next((r for r in home.home_today()["owed_orders"] if r["name"] == name), None)
		self.assertEqual((mine()["left"], mine()["amount"], mine()["since"]), (700, 1000, 0))
		simple.archive_card(name, 1)
		page = home.home_today()
		self.assertIsNotNone(mine())
		self.assertAlmostEqual(page["owed_sum"], self.before["owed_sum"] + 700, 2)
		api.record_payment(self.c, 700, "Cash", name)
		page = home.home_today()
		self.assertIsNone(mine())
		self.assertAlmostEqual(page["owed_sum"], self.before["owed_sum"], 2)

	def test_receipts_add_up_to_the_figure(self):
		self.job(advance=400)
		api.record_payment(self.c, 250, "Cash")
		page = home.home_today()
		self.assertEqual(len(page["receipts"]), len(self.before["receipts"]) + 2)
		self.assertAlmostEqual(sum(r["amount"] for r in page["receipts"]), page["money"]["today"], 2)
		self.assertAlmostEqual(page["money"]["today"], flt(self.before["money"]["today"]) + 650, 2)

	def test_new_date_leaves_the_late_list_and_comes_back(self):
		name = self.job(due=-2)
		old = self.row(name)["due"]
		simple.update_card(name, json.dumps({"due": add_days(nowdate(), 1)}))
		self.assertEqual(self.row(name)["days"], 1)
		simple.update_card(name, json.dumps({"due": old}))
		self.assertEqual(self.row(name)["days"], -2)

	def test_manager_only(self):
		user = "home-seller@example.com"
		simple.save_user(user, "Seller", "sales")
		frappe.set_user(user)
		with self.assertRaises(frappe.PermissionError):
			home.home_today()
