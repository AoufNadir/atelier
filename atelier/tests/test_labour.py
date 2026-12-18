import unittest
from unittest.mock import patch

import frappe

from atelier import api, labour, simple


class TestLabour(unittest.TestCase):
	def setUp(self):
		frappe.db.savepoint("wage_test")
		self.addCleanup(self.rollback)
		labour._store_archive(labour._key("wages",api._company()), [labour.DEFAULTS])
		frappe.local.atelier_wage_key = None
		self.settings = dict(designer=60000, operator=40000, days=20, hours=8, workers=2, productivePct=100)

	def rollback(self):
		frappe.db.rollback(save_point="wage_test")
		frappe.local.atelier_wage_key = None

	def test_design_price_is_separate_from_frozen_hour_cost(self):
		api.work_settings(dict(self.settings, manualHour=425, saleHour=1500))
		customer = frappe.db.get_value("Customer", {"disabled":0}, "name")
		row = dict(text="تصميم", qty=1, rate=3750, unit="قطعة",
			work=dict(service="design", minutes=150, saleHour=1500))
		order = simple.quick_order(dict(customer=customer, lines=[row]))["sales_order"]
		api.work_settings(dict(self.settings, saleHour=2000))
		item = simple.card_cost(order)["work"]["items"][0]
		self.assertEqual((item["hourly"], item["minutes"], item["saleHour"], item["sale"]), (425,150,1500,3750))

	def test_services_survive_reopening(self):
		api.work_settings(self.settings)
		customer = frappe.db.get_value("Customer", {"disabled":0}, "name")
		rows = [dict(text="Vision Com", unit="قطعة", qty=1, rate=2000, service="design", designMinutes=80),
		        dict(text="Impression", unit="قطعة", qty=1, rate=3000, service="print", outside=True)]
		name = simple.quick_order(dict(customer=customer, lines=rows))["sales_order"]
		doc = frappe.get_doc("Sales Order", name)
		lines = simple._card_lines(doc)
		self.assertEqual([i["service"] for i in lines], ["design","print"])
		self.assertTrue(lines[1]["outside"])
		self.assertEqual(labour.record(name)["items"][0]["minutes"],80)

	def test_device_part_and_repair_month_boundaries(self):
		device = dict(name="Printer", amount=2300000, start="2026-12", months=4, print=100,
			components=[dict(name="Head",kind="part",start="2027-01",amount=180000,months=12),
				dict(name="Repair",kind="repair",start="2027-02",amount=3500)])
		config = dict(self.settings, manualHour=0, team=[dict(name="A",count=1,amount=50000)],
			devices=[device])
		config.update(labour.operating_inputs(config))
		for month,expected in [("2026-11",0),("2026-12",575000),("2027-01",590000),
				("2027-02",593500),("2027-03",590000),("2027-04",15000),("2028-01",0)]:
			result = labour.calculate(config,month)
			self.assertEqual(result["shares"]["print"],expected)
			self.assertTrue(result["printConfigured"])
		self.assertEqual(labour.monthly_cost(dict(amount=48000,months=48),"2030-01"),1000)
		with self.assertRaises(frappe.ValidationError):
			labour.device_input(dict(device,start="2027-13"))

	def test_shared_expense_rules_and_override(self):
		config = dict(self.settings,team=[dict(name="A",count=1,amount=50000)],
			expenses=[dict(name=name,amount=2000,admin=100) for name in
				("Électricité","Conection","الكراء","برامج","Other")])
		data = api.work_settings(config)
		self.assertEqual(data["allocated"],dict(design=3500,print=4500,finish=2000))
		self.assertEqual(sum(data["shares"].values()),10000)
		row = config["expenses"][0]
		row.update(admin=0,print=100)
		direct = api.work_settings(config)
		self.assertEqual(direct["adminAmount"],8000)
		row.update(admin=100,print=0,split=dict(design=0,print=100,finish=0))
		custom = api.work_settings(config)
		self.assertEqual(custom["shares"],direct["shares"])
		frappe.local.atelier_wage_key = None
		self.assertEqual(api.work_settings()["shares"],custom["shares"])
		row["split"]["finish"] = 1
		with self.assertRaises(frappe.ValidationError):
			api.work_settings(config)

	def test_admin_split_once(self):
		config = dict(self.settings,team=[dict(name="A",count=1,amount=50000)],
			devices=[dict(name="PC",amount=48000,months=48,design=75,admin=25)],
			expenses=[dict(name="General",amount=10000,admin=100)],
			adminSplit=dict(design=20,print=50,finish=30))
		data = api.work_settings(config)
		self.assertEqual(data["shares"],dict(design=2800,print=5125,finish=3075,admin=0))
		self.assertEqual(data["designRate"],330)
		self.assertEqual(api.work_settings(data)["shares"],data["shares"])
		with self.assertRaises(frappe.ValidationError):
			api.work_settings(dict(config,adminSplit=dict(design=90,print=50,finish=30)))

	def test_remove_expenses_and_keep_wages_only(self):
		config = dict(self.settings, team=[dict(name="A",count=2,amount=50000)])
		api.work_settings(dict(config,expenses=[dict(name="Rent",amount=50000,design=100)]))
		data = api.work_settings(config)
		self.assertEqual(data["designRate"],312.5)
		self.assertTrue(data["detailed"])
		self.assertEqual(sum(data["shares"].values()),0)

	def test_productive_hours_and_design_allocation_snapshot(self):
		config = dict(self.settings, productivePct=62.5, manualHour=0, team=[dict(name="A",count=1,amount=50000)], devices=[dict(name="PC",amount=350000,months=48,design=100)], expenses=[dict(name="Rent",amount=50000,design=40,print=30,finish=20,admin=10)])
		data = api.work_settings(config)
		self.assertAlmostEqual(data["designRate"],785.41666666667)
		self.assertEqual(data["shares"]["print"],17500)
		self.assertAlmostEqual(sum(data["shares"].values()), 50000+350000/48)
		customer = frappe.db.get_value("Customer", {"disabled": 0}, "name")
		work = dict(service="design", product="logo", minutes=150, saleHour=1000, fixed=True)
		row = dict(text="تصميم شعار", qty=1, rate=3500, unit="قطعة", work=work)
		order = simple.quick_order(dict(customer=customer, lines=[row]))["sales_order"]
		updated = api.work_settings(dict(config, productivePct=80, team=[dict(name="A",count=2,amount=50000)]))
		self.assertEqual(updated["productiveHours"], 256)
		item = simple.card_cost(order)["work"]["items"][0]
		self.assertEqual((item["overhead"],item["hourly"],item["sale"]), (0,data["designRate"],3500))
		self.assertTrue(item["fixed"])
		for invalid in ({"productivePct":0}, {"productivePct":101}, {"expenses":config["expenses"]*2},
				{"expenses":[dict(name="rent",amount=10,design=90,print=11)]}):
			with self.assertRaises(frappe.ValidationError):
				api.work_settings(dict(config, **invalid))

	def test_rates(self):
		data = api.work_settings(self.settings)
		self.assertEqual(data["designRate"], 375)
		self.assertEqual(data["printRate"], 500)
		from atelier.quote_chat import _hourly
		self.assertEqual(_hourly("printRate"), 500)
		for field in ("days", "hours", "workers"):
			with self.assertRaises(frappe.ValidationError):
				api.work_settings({**self.settings,field:0})

	def test_time_and_revision(self):
		api.work_settings(self.settings)
		customer = frappe.db.get_value("Customer",{"disabled":0},"name")
		row = dict(text="تصميم",qty=1,rate=3000,unit="قطعة",work=dict(minutes=120))
		order = simple.quick_order(dict(customer=customer,lines=[row]))["sales_order"]
		work = simple.card_cost(order)["work"]
		line = work["items"][0]
		self.assertEqual(line["minutes"],120)
		api.work_settings({**self.settings,"designer":80000})
		with patch.object(labour,"time") as clock:
			clock.time.return_value = 1000
			api.line_time(order,dict(work,start=line["row"]))
			clock.time.return_value = 4600
			labour.pause(order)
		updated = simple.card_cost(order)["work"]["items"][0]
		self.assertEqual(updated["seconds"],3600)
		self.assertEqual(updated["hourly"],375)
		with self.assertRaises(frappe.ValidationError):
			api.line_time(order,work)


class TestLedgerClock(unittest.TestCase):
	def test_issue_after_clock_correction(self):
		from datetime import datetime, timedelta
		from atelier.materials import _issue_timestamp

		t = datetime(2026,12,18,10,15,2)
		with patch.object(frappe.db,"sql",return_value=[(t,)]), patch("time.sleep") as wait, patch(
			"frappe.utils.now_datetime", side_effect=[t-timedelta(seconds=2),t+timedelta(milliseconds=2)]
		):
			self.assertGreater(_issue_timestamp("roll","store"),t)
			wait.assert_called_once()
