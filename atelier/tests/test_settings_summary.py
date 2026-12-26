"""«الإعدادات»: the value shown beside each section is the one saved in that section. Rolled back."""
import json
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import cint

from atelier import api, setup_wizard, simple
from atelier.tests import rollback


class TestSettingsSummary(IntegrationTestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("settings_summary")
		self.commit = patch.object(frappe.db, "commit", lambda *a, **k: None)
		self.commit.start()

	def tearDown(self):
		frappe.set_user("Administrator")
		self.commit.stop()
		rollback("settings_summary")
		frappe.local.atelier_wage_key = None

	def test_values_follow_what_is_saved(self):
		cfg = simple.get_config()
		before = simple.settings()["summary"]
		self.assertEqual([before["columns"], before["statuses"], before["labels"]],
			[len(cfg["columns"]), len(cfg["statuses"]), len(cfg["labels"])])
		cfg["labels"] = cfg["labels"] + [{"name": "وسم للاختبار", "color": "#2E90FA"}]
		simple.save_board(json.dumps(cfg))
		simple.save_calendar(9, json.dumps([6]))
		after = simple.settings()["summary"]
		self.assertEqual(after["labels"], before["labels"] + 1)
		self.assertEqual(after["calendar"], {"day_limit": 9, "off_days": [6]})
		status = setup_wizard.setup_status()
		self.assertEqual(after["setup"], [status["done"], len(status["steps"])])

	def test_monthly_cost_is_the_sum_of_the_running_costs(self):
		api.work_settings({"designer": 60000, "operator": 40000, "days": 20, "hours": 8, "workers": 2, "productivePct": 100,
			"team": [{"name": "مصمم", "count": 1, "amount": 60000}], "devices": [],
			"expenses": [{"name": "كهرباء", "amount": 16000, "period": 2, "design": 0, "print": 0, "finish": 0, "admin": 100}],
			"adminSplit": {"design": 25, "print": 50, "finish": 25}})
		self.assertEqual(simple.settings()["summary"]["wages"], 60000 + 2 * 40000 + 8000)

	def test_cost_is_hidden_without_the_permission(self):
		with patch.object(simple, "can_manage_operating_costs", return_value=False):
			got = simple.settings()
		self.assertFalse(got["can_manage_costs"])
		self.assertIsNone(got["summary"]["wages"])
		self.assertIsNone(got["summary"]["ai"])

	def test_backup_age(self):
		import os
		import tempfile
		import time
		with tempfile.TemporaryDirectory() as top:
			folder = os.path.join(top, "backups")
			os.mkdir(folder)
			for name, days in (("20261201_1-x-database.sql.gz", 8), ("20261209_1-x-private-files.tar", 0)):
				path = os.path.join(folder, name)
				open(path, "w").close()
				os.utime(path, (time.time() - days * 86400 - 60,) * 2)
			with patch.object(frappe, "get_site_path", return_value=folder):
				rows = simple._backups()
		self.assertEqual([(r["kind"], r["days"]) for r in rows], [("private", 0), ("data", 8)])
		self.assertEqual(cint(rows[1]["size"]), 0)

	def test_old_name_of_a_renamed_fund_can_be_used_again(self):
		first = simple.add_fund("صندوق فحص الاسم", "Cash")
		simple.rename_fund(first, "صندوق فحص آخر")
		second = simple.add_fund("صندوق فحص الاسم", "Cash")
		self.assertNotEqual(first, second)
		names = {f["name"]: f["account_name"] for f in simple.settings()["funds"]}
		self.assertEqual([names[first], names[second]], ["صندوق فحص آخر", "صندوق فحص الاسم"])
