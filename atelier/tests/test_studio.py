import unittest
from unittest.mock import patch

import frappe

from atelier import api, materials, montage, simple, studio, studio_production
from atelier.tests import rollback


class TestRollGrid(unittest.TestCase):
	def test_piece_roll_total_feed(self):
		for width, expected in [(1.06, 19.08), (1.27, 22.86)]:
			with patch.object(simple, "units", return_value=[dict(name="قطعة", calc="count")]), patch.object(
				materials, "_cfg_family", return_value="roll"
			), patch.object(materials, "_cfg_of", return_value=dict(width=width)):
				data = simple._measure(dict(unit="قطعة", material="R", length=18), 7040)
				self.assertNotIn("qty", data)
				self.assertEqual(materials.piece_feed("R", data["atelier_width"]/1000, data["atelier_length"])["need"], expected)

	def test_piece_roll_overrun(self):
		with patch.object(simple, "units", return_value=[dict(name="قطعة", calc="count")]):
			plan = dict(kind="roll", input=dict(item_code="R"), width_mm=39, height_mm=48, qty=7200)
			line = dict(atelier_unit="قطعة", atelier_material="R", atelier_width=39, atelier_height=48, qty=7040)
			self.assertTrue(studio.fits_line(plan, line))
			self.assertFalse(studio.fits_line(plan, dict(line, qty=7201)))

	def test_closed_cut_contours(self):
		path = [["M",0,0],["L",1,0],["C",1,0.5,0.5,1,0,1],["Z"]]
		studio._check_trace(dict(cutShape="trace",trace=path))
		for bad in (path[:-1], [["M",0,0],["L",3,2],["Z"]], [["M",0,0],["S","x"],["Z"]]):
			with patch.object(studio,"_invalid",side_effect=ValueError), self.assertRaises(ValueError):
				studio._check_trace(dict(cutShape="trace",trace=bad))

	def test_local_margin_does_not_relax_neighbour(self):
		cfg = dict(enabled=True, columns=2, lengthMm=200, gapMm=0, paddingMm=15, markOffsetMm=10,
			markLengthMm=10, byBlock={"0":{"paddingMm":10,"markOffsetMm":5,"intraGapMm":3}})
		raw = dict(kind="roll", roll_feed_version=1, block_count=2, designs=[[40,50,2]], runs=1,
			state=dict(margins=dict(left=0,right=0,top=0,bottom=0), rollBlocks=cfg),
			pieces=[[0,x,y,40,50,0,0,False] for x,y in [(15,15),(555,25)]])
		self.assertEqual(studio._roll_feed(raw,1060,200)[1:], (200,1))
		raw["pieces"][1][1] = 545
		with patch.object(studio,"_invalid",side_effect=ValueError), self.assertRaises(ValueError):
			studio._roll_feed(raw,1060,200)

	def test_partial_row_and_reserved_gap(self):
		config = dict(enabled=True, columns=2, lengthMm=480, gapMm=20, acrossGap=6, paddingMm=22, markOffsetMm=10)
		raw = dict(kind="roll", roll_feed_version=1, block_count=3, designs=[[40,50,3]], runs=1,
			state=dict(margins=dict(left=0,right=0,top=0,bottom=0), rollBlocks=config),
			pieces=[[0,x,y,40,50,0,0,False] for x,y in [(32,32),(565,32),(32,532)]])
		self.assertEqual(studio._roll_feed(raw,1060,980)[1:], (980,1))
		raw["pieces"][1][1]=529
		with patch.object(studio,"_invalid",side_effect=ValueError), self.assertRaises(ValueError):
			studio._roll_feed(raw,1060,980)


class TestStudioConsumption(unittest.TestCase):
	def test_stock_sales_and_finishing_follow_quote_without_ink_or_sheet_waste(self):
		from atelier import ink
		bottle = materials.add_material("QA retail ink", "قارورة", family="bottle")
		materials.stock_count(bottle, 5, 450)
		lines = [{"text": "بيع حبر", "material": bottle, "stock_role": "sale", "qty": 2, "rate": 600},
			{"text": "تركيب", "unit": "خدمة", "qty": 1, "rate": 100},
			{"text": "تشطيب", "material": self.paper, "stock_role": "finish", "qty": 4, "rate": 15}]
		cost = api.sales_offer_cost(lines)
		self.assertEqual(sum(x["amount"] for x in cost["materials"]), 940)
		models = ink.rates(self.company)
		offer = api.save_sales_offer({"customer": self.customer, "lines": lines})
		order = api.convert_sales_offer(offer["name"], offer["modified"])
		self.assertEqual(materials._on_hand(bottle, self.store), 5)
		rows = materials.order_materials(order)["rows"]
		self.assertEqual([r["need"] for r in rows], [2, 4])
		self.assertIn(order, [r.name for r in api.workshop_health()["pending"]])
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**rows[0], "qty": 1}])
		materials.issue_order_materials(order, [{**r, "qty": r["need"]} for r in rows])
		self.assertEqual(materials._on_hand(self.paper, self.store), 496)
		self.assertEqual(materials._on_hand(bottle, self.store), 3)
		self.assertEqual(ink.rates(self.company), models)
		report = next(r for r in materials.profit_report()["rows"] if r["order"] == order)
		self.assertEqual(report["stock_estimate"], 940)
		self.assertEqual(report["stock_actual"], 940)
		self.assertEqual(report["stock_variance"], 0)
		self.assertNotIn(order, [r.name for r in api.workshop_health()["pending"]])
		reasons = {r.item_code: r.reason for r in materials.materials_report()["issue_breakdown"]}
		self.assertEqual((reasons[bottle], reasons[self.paper]), ("sale", "finish"))
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**r, "qty": r["need"]} for r in rows])

	def test_operating_settings_and_repeated_finish(self):
		from atelier import calculator
		self.assertEqual(calculator.save_overhead(30), 30)
		self.assertIn("base", calculator.overhead_history())
		line = {"text": "QA", "unit": "قطعة", "qty": 2, "material": self.paper}
		self.assertEqual(api.sales_offer_cost([line])["overhead"], 30)
		with self.assertRaises(frappe.ValidationError):
			api.sales_offer_cost([line, {**line, "stock_role": "finish"}])
		with self.assertRaises(frappe.ValidationError):
			calculator.save_overhead(-1)

	def test_direct_roll_has_no_print_waste(self):
		roll = materials.add_material("QA direct roll", "م²", family="roll", packs={"width": 1.06, "length": 50, "waste": 10})
		materials.stock_count(roll, 53, 100)
		line = {"text": "بيع", "material": roll, "stock_role": "sale", "qty": 1.5, "rate": 200}
		self.assertEqual(api.sales_offer_cost([line])["materials"][0]["amount"], 150)
		offer = api.save_sales_offer({"customer": self.customer, "lines": [line]})
		order = api.convert_sales_offer(offer["name"], offer["modified"])
		row, = materials.order_materials(order)["rows"]
		self.assertEqual(row["need"], 1.5)
		with self.assertRaises(frappe.ValidationError):
			api.sales_offer_cost([{**line, "unit": "قطعة"}])

	def test_catalog_design_and_mixed_order(self):
		lines = [{"text": "Couverture Catalogue", "unit": "قطعة", "qty": 1, "rate": 200},
			{"text": "Intérieure Catalogue", "unit": "قطعة", "qty": 48, "rate": 10}]
		for mixed in (False, True):
			if mixed:
				lines.append({"text": "طباعة", "unit": "قطعة", "qty": 4, "material": self.paper, "rate": 100})
			offer = api.save_sales_offer({"customer": self.customer, "lines": lines})
			order = api.convert_sales_offer(offer["name"], offer["modified"])
			form = materials.order_materials(order)
			self.assertEqual(simple._materials_pending(frappe.get_doc("Sales Order", order)), mixed)
			if not mixed:
				self.assertEqual(form["status"], "none")
				self.assertEqual(form["rows"], [])
				with self.assertRaises(frappe.ValidationError):
					materials.skip_materials(order, "Design")
				self.assertTrue(api.deliver_order(order))
				self.assertFalse(simple._materials_pending(frappe.get_doc("Sales Order", order)))
				self.assertEqual(materials._on_hand(self.paper, self.store), 500)
				continue
			row, = form["rows"]
			self.assertEqual(row["item_code"], self.paper)
			self.assertNotIn("choices", row)
			self.assertEqual(row["need"], 4)
			with self.assertRaises(frappe.ValidationError):
				materials.issue_order_materials(order, [{**row, "qty": 1}])
			materials.issue_order_materials(order, [{**row, "qty": 4}])
			self.assertEqual(materials._on_hand(self.paper, self.store), 496)

	def test_design_by_area_does_not_pick_a_roll(self):
		roll = materials.add_material("QA unused roll", "م²", family="roll", packs={"width": 1.06, "length": 50})
		materials.stock_count(roll, 53, 100)
		unit = next(u["name"] for u in simple.units() if u["calc"] == "area" and u.get("scale") != "cm")
		line = {"text": "Design", "unit": unit, "width": 0.85, "height": 1.8, "qty": 1, "rate": 1200}
		order = simple.quick_order({"customer": self.customer, "lines": [line]})["sales_order"]
		self.assertEqual(materials.order_materials(order)["rows"], [])
		self.assertEqual(materials._on_hand(roll, self.store), 53)
		self.assertTrue(all("atelier_recipe" not in row for row in api.boot()["items"]))

	def test_sheet_prices_use_press_geometry_and_separate_losses(self):
		from atelier import calculator, ink
		calculator.save_overhead(30)
		digital = studio_production.save_studio_press("Sheet QA", "digital", 320, 450)[-1]["id"]
		offset = studio_production.save_studio_press("Offset QA", "offset", 450, 320)[-1]["id"]
		job = {"press_id": digital, "width_mm": 150, "height_mm": 200, "qty": 10, "rotation": "fixed"}
		def preview(**args):
			result = api.sheet_prices({**job, **args})
			return next(r for r in result["rows"] if r["code"] == self.paper)
		self.assertIsNone(preview()["sale"])
		with patch.object(ink, "rates", return_value={p: {"rate": 100, "cycles": 3} for p in (digital, offset)}), patch.object(materials, "target_margin", return_value=40):
			r = preview()
			self.assertEqual((r["need"], r["per_sheet"], r["impressions"]), (3, 4, 12))
			self.assertAlmostEqual(r["ink"], 36)
			self.assertAlmostEqual(r["total"], 85.8)
			self.assertEqual((r["unit"], r["sale"]), (14.3, 143))
			self.assertEqual(preview(side_mm=20)["need"], 5)
			self.assertTrue(preview(qty=3000)["short"])
			job.update(press_id=offset, width_mm=200, height_mm=155)
			self.assertEqual(preview(pince_mm=0)["need"], 3)
			self.assertEqual(preview(pince_mm=12)["need"], 5)
			self.assertIsNone(preview()["sale"])
			with patch.object(materials, "_cycle_allowances", return_value={self.paper: {"percent": 10, "cycles": 4}}):
				r = preview(setup=100)
				self.assertEqual((r["loss"], r["need"]), (5, 5))
				self.assertAlmostEqual(r["total"], (50+5+31+100)*1.3)
				layout = {"studio": 1, "kind": "offset", "item_code": self.paper,
					"sheet_width": 450, "sheet_height": 320, "runs": 5, "designs": [[200,155,10]],
					"pieces": [[0,x,0,200,155,0,0,False] for x in (0,200)],
					"state": {"pinceMm": 12}, "execution": {"mode": "inside", "tech": "offset", "press": offset}}
				line = self.line(layout, 10)
				profile = api.save_offset_profile(offset, {"base": 60, "plates": 4, "item": self.paper})
				self.assertEqual(profile["total"], 100)
				self.assertEqual(preview()["total"], r["total"])
				cost = api.sales_offer_cost([line])
				self.assertEqual(cost["setup_suggestion"], 100)
				self.assertAlmostEqual(sum(x["amount"] for x in cost["materials"]), 86)
				offer = api.save_sales_offer({"customer": self.customer, "lines": [line], "extra": 100})
				order = api.convert_sales_offer(offer["name"], offer["modified"])
				rows = api.order_materials(order)["rows"]
				self.assertEqual(sorted(r["need"] for r in rows), [4, 5])
				self.assertEqual(materials._on_hand(self.paper, self.store), 500)
				api.issue_order_materials(order, [{**r, "qty": r["need"]} for r in rows])
		self.assertEqual(materials._on_hand(self.paper, self.store), 491)
		with patch.object(simple, "app_role", return_value="sales"):
			with self.assertRaises(frappe.PermissionError):
				api.sheet_prices(job)
			with self.assertRaises(frappe.PermissionError):
				api.workshop_health()

	def test_stock_price_preview_separates_sale_and_print(self):
		from atelier import calculator
		calculator.save_overhead(30)
		roll = materials.add_material("QA price roll", "م²", family="roll", packs={"width": 1.06, "length": 50, "waste": 10})
		materials.stock_count(roll, 53, 100)
		with patch.object(materials, "_ink_per_m2", return_value=10), patch.object(materials, "target_margin", return_value=40):
			preview = materials.services_overview()["stock_prices"]
		sale, print_row = [r for r in preview["rows"] if r["item_code"] == roll]
		self.assertEqual(sale["cost"], 130)
		self.assertAlmostEqual(print_row["cost"], 156)
		self.assertEqual(print_row["suggested"], 260)
		preview = materials._stock_prices({"target": 40, "ink_per_m2": 0})
		self.assertIsNone(next(r for r in preview["rows"] if r["item_code"] == roll and r["printing"])["suggested"])
		self.assertEqual(materials._on_hand(roll, self.store), 53)

	def test_single_roll_count_only(self):
		roll = materials.add_material("QA open", "م²", family="roll", packs={"width": 1.06, "length": 50})
		materials.stock_count(roll, 52.5, 100)
		materials._bump_closed(roll, 1)
		with self.assertRaises(frappe.ValidationError):
			materials.set_closed_packs(roll, 0, confirm_single_balance=52)
		before = frappe.db.count("Stock Ledger Entry", {"item_code": roll})
		materials.set_closed_packs(roll, 0, confirm_single_balance=52.5)
		self.assertEqual(materials._cfg_of(roll)["closed"], 0)
		self.assertEqual(materials._on_hand(roll, self.store), 52.5)
		self.assertEqual(frappe.db.count("Stock Ledger Entry", {"item_code": roll}), before)

	def test_switch_roll_preserves_stock_and_cycles(self):
		roll = materials.add_material("QA multi", "م²", family="roll", packs={"width": 1.06, "length": 50})
		materials.stock_count(roll, 63.6, 100, closed_packs=1)
		materials.stock_issue(roll, printer_test=1, test_length_m=2)
		first = materials._cfg_of(roll)["roll_id"]
		r = api.switch_roll(roll, "new", first, 61.48)
		self.assertAlmostEqual(r["length"], 50)
		self.assertAlmostEqual(r["parked"][first], 8.48)
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 61.48)
		with self.assertRaises(frappe.ValidationError):
			materials.stock_issue(roll, printer_test=1, test_length_m=1, expected_roll=first)
		materials.stock_issue(roll, printer_test=1, test_length_m=5)
		resumed = api.switch_roll(roll, first, r["roll_id"], 56.18)
		self.assertAlmostEqual(resumed["length"], 8)
		with self.assertRaises(frappe.ValidationError):
			materials.stock_count(roll, 55, expected_roll=r["roll_id"], expected_balance=56.18)
		press = studio_production.save_studio_press("Roll QA", "roll", 1600, 0)[-1]["id"]
		result = studio_production.recommend_studio_media(roll, press, 850, 9000, 1)
		self.assertEqual(result["length_limited"][0]["max_mm"], 8000)
		self.assertFalse(result["choices"])
		self.assertAlmostEqual(materials.pack_cycle(roll)["used"], 2.12)
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 56.18)
		with self.assertRaises(frappe.ValidationError):
			materials.stock_issue(roll, printer_test=1, test_length_m=9)

	def setUp(self):
		frappe.db.savepoint("studio_test")
		self.company = api._company()
		self.store = materials.store_for(self.company)
		self.customer = api.save_customer({"customer_name": "Studio QA", "mobile_no": "0555123456", "customer_type": "Individual"})
		self.paper = materials.add_material("Studio SRA3", "ورقة", family="count", packs={"size": "SRA3"})
		self.cover = materials.add_material("Studio SRA3 cover", "ورقة", family="count", packs={"size": "32×45"})
		for code in (self.paper, self.cover):
			materials.stock_count(code, 500, 10)

	def tearDown(self):
		rollback("studio_test")
		frappe.local.message_log = []

	def flat(self, kind="digital"):
		return {"studio": 1, "kind": kind, "item_code": self.paper, "sheet_width": 320, "sheet_height": 450,
			"runs": 25, "designs": [[90, 50, 50], [100, 90, 25]],
			"pieces": [[0, 5, 5, 90, 50, 3, 3, False], [0, 5, 65, 90, 50, 3, 3, False],
				[1, 5, 125, 100, 90, 3, 3, False]]}

	def line(self, layout, qty):
		return {"text": "ملصقات", "qty": qty, "pieces": qty, "unit": "قطعة", "rate": 40,
			"material": layout["item_code"], "montage": layout}

	def test_installed_bottles_learn_between_issues_and_reverse(self):
		from atelier import ink, offers

		press = studio_production.save_studio_press("QA ink digital", "digital", 320, 450)[-1]["id"]
		layout = {**self.flat(), "execution": {"mode": "inside", "tech": "digital", "press": press}}
		line = self.line(layout, 50)
		bottle = materials.add_material("Studio ink QA", "قارورة", family="bottle")
		materials.stock_count(bottle, 3, 450)
		materials.stock_issue(bottle, 1, ink_press=press)
		self.assertTrue(offers.sales_offer_cost([line])["ink_pending"])
		order = simple.quick_order({"customer": self.customer, "lines": [line]})["sales_order"]
		row, = materials.order_materials(order)["rows"]
		materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		materials.stock_issue(self.paper, 2, printer_test=1)
		last = materials.stock_issue(bottle, 1, ink_press=press)
		cost = offers.sales_offer_cost([line])
		self.assertFalse(cost["ink_pending"])
		charge, = [r for r in cost["materials"] if r.get("ink")]
		self.assertEqual((charge["qty"], charge["amount"]), (0.45, 450))
		self.assertEqual(materials._on_hand(bottle, self.store), 1)
		self.assertIsNone(ink.estimate({"execution": {"mode": "outside"}}, ink.rates(self.company)))
		frappe.get_doc("Stock Entry", last).cancel()
		self.assertTrue(offers.sales_offer_cost([line])["ink_pending"])
		self.assertEqual(materials._on_hand(bottle, self.store), 2)

	def test_ink_cycles_do_not_mix_presses_or_colors(self):
		from atelier import ink

		events = [("A", 0, "cyan", 100), ("A", 0, "black", 60), ("B", 0, "cyan", 700),
			("A", 10, "paper", 0), ("B", 100, "paper", 0), ("A", 0, "cyan", 300),
			("A", 20, "paper", 0), ("A", 0, "cyan", 450), ("A", 0, "black", 200)]
		models = ink.sample_rates(events)
		self.assertAlmostEqual(models["A"]["rate"], 400 / 30 + 60 / 30)
		self.assertEqual(models["A"]["cycles"], 3)
		self.assertEqual(models["B"]["pending"], 1)

	def test_a_closed_roll_is_opened_by_the_order_when_none_is_open(self):
		"""One closed roll, nothing open: moving the card to «جاهز» opens it instead of refusing the job."""
		roll = materials.add_material("Studio closed roll", "م²", family="roll",
			packs={"width": 1.06, "length": 50, "pack": "لفّة", "pack_qty": 53})
		supplier = simple.save_supplier({"supplier_name": "Studio closed roll QA"})
		materials.purchase_bill(supplier, [{"item_code": roll, "qty": 1, "rate": 10500, "uom": "لفّة"}], paid=0)
		cfg = materials._cfg_of(roll)
		self.assertEqual((cfg["closed"], materials.open_roll_length(cfg, 53)), (1, 0))
		raw = {"studio": 1, "kind": "roll", "item_code": roll, "sheet_width": 1060, "sheet_height": 2050,
			"runs": 1, "designs": [[850, 1800, 1]], "pieces": [[0, 50, 50, 850, 1800, 0, 0, False]],
			"roll_feed_version": 1, "block_count": 0, "execution": {"mode": "inside", "tech": "roll", "press": "roll"},
			"state": {"margins": {"left": 50, "right": 50, "top": 50, "bottom": 200}}}
		unit = next(u["name"] for u in simple.units() if u["calc"] == "area" and u.get("scale") != "cm")
		line = {**self.line(raw, 1), "width": 0.85, "height": 1.8, "unit": unit}
		orders = [simple.quick_order({"customer": self.customer, "lines": [line]})["sales_order"] for _n in range(2)]
		ready = next(c["id"] for c in simple.get_config()["columns"] if simple._ready_column(simple.get_config(), c["id"]) and not c.get("deliver"))
		simple.move_card(orders[0], ready)
		cfg = materials._cfg_of(roll)
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 50.827)
		self.assertEqual(cfg["closed"], 0)
		self.assertAlmostEqual(materials.open_roll_length(cfg, 50.827), 47.95)
		# what is left in an open roll still stops a job it cannot hold
		materials.stock_count(roll, 54, closed_packs=1)
		with self.assertRaisesRegex(frappe.ValidationError, "Studio closed roll"):
			simple.move_card(orders[1], ready)
		self.assertEqual(materials._on_hand(roll, self.store), 54)

	def test_roll_feed_allowances_are_verified_and_issued(self):
		roll = materials.add_material("Studio 106 cm", "م²", family="roll",
			packs={"width": 1.06, "length": 50, "pack": "لفّة", "pack_qty": 53})
		from atelier import offers

		supplier = simple.save_supplier({"supplier_name": "Studio feed cost QA"})
		materials.purchase_bill(supplier, [{"item_code": roll, "qty": 1, "rate": 10500, "uom": "لفّة"}], paid=0)
		materials.open_pack(roll)
		raw = {"studio": 1, "kind": "roll", "item_code": roll, "sheet_width": 1060, "sheet_height": 2050,
			"runs": 1, "designs": [[850, 1800, 1]], "pieces": [[0, 50, 50, 850, 1800, 0, 0, False]],
			"roll_feed_version": 1, "block_count": 0, "execution": {"mode": "inside", "tech": "roll", "press": "roll"},
			"state": {"margins": {"left": 50, "right": 50, "top": 50, "bottom": 200}}}
		plan = studio.plan(raw, self.company)
		self.assertEqual((plan["length_mm"], plan["feed_count"], plan["consumed_m2"]), (2050, 1, 2.173))
		with self.assertRaises(frappe.ValidationError):
			studio.plan({**raw, "sheet_height": 1850}, self.company)
		with self.assertRaises(frappe.ValidationError):
			studio.plan({**raw, "pieces": [[0, 50, 0, 850, 1800, 0, 0, False]]}, self.company)
		material_unit = next(u["name"] for u in simple.units() if u["calc"] == "area" and u.get("scale") != "cm")
		line = {**self.line(raw, 1), "width": 0.85, "height": 1.8, "unit": material_unit}
		cost = offers.sales_offer_cost([line])["materials"][0]
		self.assertEqual((cost["qty"], cost["amount"]), (2.173, 430.50))
		self.assertEqual(montage.calculate_montage(raw)["plan"]["prices"][0]["cost"], cost["amount"])
		offer = api.save_sales_offer({"customer": self.customer, "lines": [line]})
		order = api.convert_sales_offer(offer["name"], offer["modified"])
		row, = materials.order_materials(order)["rows"]
		self.assertEqual(row["need"], 2.173)
		self.assertEqual(materials._on_hand(roll, self.store), 53)
		default = frappe.db.get_default
		def precision(digits):
			return patch.object(frappe.db, "get_default", side_effect=lambda key, *a, **kw:
				digits if key == "float_precision" else default(key, *a, **kw))

		with precision("2"), self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertEqual(materials._on_hand(roll, self.store), 53)
		with precision("6"):
			materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 50.827)
		so = frappe.get_doc("Sales Order",order)
		posted = studio_production.issued_roll_costs(so)
		self.assertEqual(posted[(so.items[0].name,roll)],430.50)

		blocks = {**raw, "sheet_height": 2500, "block_count": 2, "designs": [[850, 900, 2]],
			"pieces": [[0, 50, 50, 850, 900, 0, 0, False], [0, 50, 1300, 850, 900, 0, 0, False]],
			"state": {**raw["state"], "rollBlocks": {"enabled": True, "lengthMm": 1000, "independentFeeds": True}}}
		plan = studio.plan(blocks, self.company)
		self.assertEqual((plan["length_mm"], plan["feed_count"], plan["consumed_m2"]), (2500, 2, 2.65))
		with self.assertRaises(frappe.ValidationError):
			studio.plan({**blocks, "pieces": [blocks["pieces"][0], [0, 50, 1100, 850, 900, 0, 0, False]]}, self.company)

	def test_close_pack_rejects_partial_order(self):
		code = materials.add_material("QA sheet batch", "ورقة", family="count", packs={"pack_qty": 100, "size": "A4"})
		materials.stock_count(code, 110, 10, closed_packs=1)
		line = {"text": "QA Print", "unit": "قطعة", "material": code, "qty": 12, "rate": 40}
		order = simple.quick_order({"customer": self.customer, "lines": [line]})["sales_order"]
		self.assertTrue(any(r["order"] == order for r in materials.pack_cycle(code)["candidates"]))
		for qty in (10,12):
			with self.assertRaises(frappe.ValidationError):
				materials.close_pack(code, [{"order": order, "qty": qty}])
		self.assertEqual(materials.order_materials(order)["status"], "pending")
		self.assertEqual(materials._on_hand(code, self.store), 110)

	def test_roll_consumption_reasons_and_stale_closure(self):
		roll = materials.add_material("QA tracked roll", "م²", family="roll", packs={"width": 1.06, "length": 50})
		materials.stock_count(roll, 63.6, 100, closed_packs=1)
		before = materials.pack_cycle(roll)
		cleaning = materials.stock_issue(roll, reason="cleaning", test_length_m=1)
		damage = materials.stock_issue(roll, reason="damage", test_length_m=2)
		with self.assertRaises(frappe.ValidationError):
			materials.stock_issue(roll, reason="damage", test_length_m=1, printer_test=1)
		with self.assertRaises(frappe.ValidationError):
			materials.close_pack(roll, expected_balance=before["balance"], expected_closed=1)
		def report():
			return [r for r in materials.materials_report()["issue_breakdown"] if r.item_code == roll]
		rows = report()
		self.assertEqual({r.reason: round(float(r.amount), 2) for r in rows}, {"cleaning": 106, "damage": 212})
		self.assertTrue(rows[0].roll_id)
		self.assertEqual(rows[0].roll_id, rows[1].roll_id)
		frappe.get_doc("Stock Entry", damage).cancel()
		self.assertEqual(len(report()), 1)
		snapshot = materials.pack_cycle(roll)
		result = materials.close_pack(roll, expected_balance=snapshot["balance"], expected_closed=1, expected_roll=snapshot["roll_id"])
		with self.assertRaises(frappe.ValidationError):
			api.correction_preview("stock_issue", cleaning)
		self.assertAlmostEqual(result["waste"], 9.54)
		self.assertEqual(result["coverage"], 0)
		self.assertEqual(materials._on_hand(roll, self.store), 53)
		materials.stock_issue(roll, test_length_m=0.5, printer_test=1)
		self.assertNotEqual(next(r.roll_id for r in report() if r.reason == "test"), rows[0].roll_id)

	def test_printer_test_totals_follow_posted_stock_and_exclude_cancellation(self):
		roll = materials.add_material("Printer test roll", "م²", family="roll",
			packs={"width": 1.06, "length": 50, "pack": "لفّة", "pack_qty": 53})
		materials.stock_count(roll, 53, 100)
		press = studio_production.save_studio_press("Test press", "roll", 1600, 0)[-1]["id"]
		test = materials.stock_issue(roll, test_length_m=1.5, printer_test=1, test_press=press, expected_balance=53)
		with self.assertRaises(frappe.ValidationError):
			materials.stock_issue(roll, test_length_m=1.5, printer_test=1, test_press=press, expected_balance=53)
		ordinary = materials.stock_issue(roll, 1)
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 50.41)
		row = next(r for r in materials.materials_report()["printer_tests"]["rows"] if r.item_code == roll)
		self.assertEqual(row.press, press)
		self.assertAlmostEqual(float(next(x for x in api.workshop_health()["month"]["machines"] if x.press == press).tests), 159)
		self.assertTrue(any(p["id"] == press and p["last_test"]["item_code"] == roll for p in api.stock()["ink_presses"]))
		self.assertEqual((float(row.qty), float(row.length_m), float(row.value), row.test_count), (1.59, 1.5, 159, 1))
		ledger = materials.material_ledger(roll)["rows"]
		self.assertTrue(next(r for r in ledger if r.voucher_no == test).printer_test)
		self.assertFalse(next(r for r in ledger if r.voucher_no == ordinary).get("printer_test"))
		frappe.get_doc("Stock Entry", test).cancel()
		self.assertEqual(materials._on_hand(roll, self.store), 52)
		self.assertFalse(any(r.item_code == roll for r in materials.materials_report()["printer_tests"]["rows"]))

	def test_sheet_recommendations_reserve_digital_and_offset_margins(self):
		digital = studio_production.save_studio_press("QA Digital", "digital", 320, 450)[-1]["id"]
		offset = studio_production.save_studio_press("QA Offset", "offset", 450, 320)[-1]["id"]

		def sheets(press, width, height, **margins):
			comparison = studio_production.recommend_studio_media(
				self.paper, press, width, height, 10, rotation="fixed", **margins,
			)
			return next(row["need"] for row in comparison["choices"] if row["code"] == self.paper)

		self.assertEqual(sheets(digital, 150, 200), 3)
		self.assertEqual(sheets(digital, 150, 200, side_mm=20), 5)
		self.assertEqual(sheets(offset, 200, 155, pince_mm=0), 3)
		self.assertEqual(sheets(offset, 200, 155, pince_mm=12), 5)

		self.assertEqual(sheets(offset, 200, 150, pince_mm=12), 3)
		self.assertEqual(sheets(offset, 200, 150, pince_mm=12, lead_mm=5, trail_mm=5), 5)

	def test_trim_margins_and_grip_are_reserved_before_approval(self):
		for kind in ("offset", "digital"):
			layout = self.flat(kind)
			layout.update(sheet_width=450, sheet_height=320, state={
				"margins": {"left": 2, "right": 7, "top": 2, "bottom": 8}, "pinceMm": 12})
			last_y = 320 - 8 - (12 if kind == "offset" else 0) - 50 - 3
			layout["pieces"][0][2] = last_y
			self.assertEqual(studio.plan(layout, self.company)["stock"][0]["need"], 25)
			layout["pieces"][0][2] += 1
			with self.assertRaises(frappe.ValidationError):
				studio.plan(layout, self.company)

	def test_flat_sheet_plan_replaces_estimate_and_rejects_stale_inputs(self):
		layout = self.flat("offset")
		self.assertEqual(studio.plan(layout, self.company)["stock"][0]["need"], 25)
		with self.assertRaises(frappe.ValidationError):
			studio.plan({**layout, "runs": 24}, self.company)
		with self.assertRaises(frappe.ValidationError):
			first, _, third = layout["pieces"]
			studio.plan({**layout, "pieces": [first, first, third]}, self.company)
		with self.assertRaises(frappe.ValidationError):
			api.save_sales_offer({"customer": self.customer, "lines": [self.line(layout, 51)]})
		offer = api.save_sales_offer({"customer": self.customer, "lines": [self.line(layout, 50)]})
		order = api.convert_sales_offer(offer["name"], offer["modified"])
		self.assertEqual(api.convert_sales_offer(offer["name"], offer["modified"]), order)
		row, = materials.order_materials(order)["rows"]
		self.assertEqual(row["need"], 25)
		self.assertEqual(materials._on_hand(self.paper, self.store), 500)
		materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertEqual(materials._on_hand(self.paper, self.store), 475)
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertEqual(simple.card(order)["lines"][0]["rate"], 40)

	def test_booklet_splits_cover_from_inside_at_stock_issue(self):
		layout = {"studio": 1, "kind": "booklet", "item_code": self.paper, "cover_code": self.cover,
			"sheet_width": 320, "sheet_height": 450, "book": {"pageWidthMm": 148, "pageHeightMm": 210, "copies": 10,
				"pageCount": 16, "bleedMm": 3, "binding": "right", "margins": {"left": 4, "right": 4, "top": 4, "bottom": 4}}}
		order = simple.quick_order({"customer": self.customer, "lines": [self.line(layout, 10)]})["sales_order"]
		rows = materials.order_materials(order)["rows"]
		self.assertEqual({r["item_code"]: r["need"] for r in rows}, {self.paper: 30, self.cover: 10})
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [{**rows[0], "qty": rows[0]["need"]}])
		self.assertEqual(materials._on_hand(self.paper, self.store), 500)
		materials.issue_order_materials(order, [{**r, "qty": r["need"]} for r in rows])
		self.assertEqual(materials._on_hand(self.paper, self.store), 470)
		self.assertEqual(materials._on_hand(self.cover, self.store), 490)

	def test_roll_offer_cost_uses_purchased_quantity_and_keeps_price_private(self):
		roll = materials.add_material("Studio 1.07 roll", "م²", family="roll",
			packs={"width": 1.07, "length": 50, "pack": "لفّة", "pack_qty": 53.5})
		supplier = simple.save_supplier({"supplier_name": "Studio QA paper supplier"})
		materials.purchase_bill(supplier, [{"item_code": roll, "qty": 1, "rate": 10700, "uom": "لفّة"}], paid=0)
		layout = {"studio": 1, "kind": "roll", "item_code": roll, "sheet_width": 1070, "sheet_height": 1900,
			"runs": 1, "designs": [[850, 1900, 1]], "pieces": [[0, 0, 0, 850, 1900, 0, 0, False]]}
		plan = montage.calculate_montage(layout)["plan"]
		self.assertEqual(plan["length_mm"], 1900)
		self.assertEqual(plan["consumed_m2"], 2.033)
		self.assertEqual(plan["prices"][0]["cost"], 406.60)
		with patch.object(montage, "can_view_cost", return_value=False):
			self.assertNotIn("prices", montage.calculate_montage(layout)["plan"])
		unit = next(u["name"] for u in simple.units() if u["calc"] == "area" and u.get("scale") != "cm")
		line = {**self.line(layout, 1), "width": 0.85, "height": 1.9, "unit": unit}
		offer = api.save_sales_offer({"customer": self.customer, "lines": [line]})
		order = api.convert_sales_offer(offer["name"], offer["modified"])
		row, = materials.order_materials(order)["rows"]
		self.assertEqual(row["need"], 2.033)
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 53.5)
		materials.issue_order_materials(order, [{**row, "qty": row["need"]}])
		self.assertAlmostEqual(materials._on_hand(roll, self.store), 51.467)

	def test_press_compares_same_stock_grade_with_its_own_capacity(self):
		from atelier import studio_production

		def add_roll(width, length=50, on_hand=53):
			code = materials.add_material(f"Press test {width}", "م²", family="roll",
				packs={"width": width, "length": length, "pack": "لفّة", "pack_qty": width * length, "print_grade": "Press test"})
			materials.stock_count(code, on_hand, 200)
			return code

		narrow = add_roll(1.06)
		wide = add_roll(1.60)
		too_wide = add_roll(2)
		too_short = add_roll(1.27, length=1.5)
		short_stock = add_roll(1.37, on_hand=1)
		with patch.object(montage, "_machine", return_value=montage.DEFAULT_MACHINE):
			result = studio_production.recommend_studio_media(narrow, "roll", 850, 1900, 1)
			self.assertEqual([r["code"] for r in result["choices"]], [narrow, wide])
			self.assertEqual([r["code"] for r in result["short"]], [short_stock])
			self.assertNotIn(too_short, [r["code"] for r in result["choices"]])
			self.assertNotIn(too_wide, [r["code"] for r in result["choices"]])
			input_ = {"studio": 1, "kind": "roll", "item_code": narrow, "execution": {"mode": "inside",
				"tech": "roll", "press": "roll"}, "sheet_width": 1060, "sheet_height": 1900,
				"runs": 1, "designs": [[850, 1900, 1]], "pieces": [[0, 0, 0, 850, 1900, 0, 0, False]]}
			plan = studio.plan(input_, self.company)
			self.assertEqual(plan["machine"]["width_mm"], 1800)
			self.assertEqual(plan["consumed_m2"], 2.014)
			with self.assertRaises(frappe.ValidationError):
				studio.plan({**input_, "item_code": too_wide, "sheet_width": 2000}, self.company)

	def test_sheet_suggestion_before_stock_choice_uses_the_press_grip(self):
		from atelier import studio_production

		presses = [
			{"id": "digital-test", "kind": "digital", "width_mm": 330, "height_mm": 480},
			{"id": "offset-test", "kind": "offset", "width_mm": 520, "height_mm": 720},
		]
		with patch.object(studio_production, "presses", return_value=presses):
			digital = studio_production.recommend_studio_media("", "digital-test", 155, 220, 40)
			offset = studio_production.recommend_studio_media("", "offset-test", 155, 220, 40, pince_mm=12)
		self.assertEqual(next(r["need"] for r in digital["choices"] if r["code"] == self.paper), 10)
		self.assertEqual(next(r["need"] for r in offset["choices"] if r["code"] == self.paper), 20)


	def test_mixed_order_issues_only_our_material_and_replaces_linked_cost(self):
		from atelier import studio_production

		supplier = simple.save_supplier({"supplier_name": "Studio mixed work supplier"})
		shop = {**self.flat(), "execution": {"mode": "inside", "tech": "digital", "press": "digital-test"}}
		external = {"mode": "outside", "tech": "digital", "source": "supplier", "supplier": supplier,
			"basis": "job", "rate": 3000, "media_width": 320, "media_height": 450}
		vendor_media = {**self.flat(), "item_code": "", "execution": external}
		shop_media = {**self.flat(), "execution": {**external, "source": "stock", "basis": "sheet", "rate": 20}}
		with patch.object(studio_production, "presses", return_value=[{"id": "digital-test", "kind": "digital",
			"name": "Test", "width_mm": 330, "height_mm": 480}]):
			vendor = montage.calculate_montage(vendor_media)["plan"]
			self.assertEqual(vendor["stock"], [])
			self.assertEqual(vendor["supplier_fee"], 3000)
			with patch.object(montage, "can_view_cost", return_value=False):
				private = montage.calculate_montage(vendor_media)["plan"]
				self.assertNotIn("rate", private["input"]["execution"])
				self.assertIsNone(private["supplier_fee"])
			lines = [self.line(job, 50) for job in [shop, vendor_media, shop_media]]
			offer = api.save_sales_offer({"customer": self.customer, "lines": lines})
			order = api.convert_sales_offer(offer["name"], offer["modified"])
			self.assertEqual(api.convert_sales_offer(offer["name"], offer["modified"]), order)
			materials.mark_outsourced(order)
			rows = materials.order_materials(order)["rows"]
			self.assertEqual([r["need"] for r in rows], [25, 25])
			materials.issue_order_materials(order, [{**r, "qty": r["need"]} for r in rows])
			self.assertEqual(materials._on_hand(self.paper, self.store), 450)
			with self.assertRaises(frappe.ValidationError):
				materials.issue_order_materials(order, [{**r, "qty": r["need"]} for r in rows])
			so = frappe.get_doc("Sales Order", order)
			self.assertEqual([line.rate for line in so.items], [40, 40, 40])
			ids = [line.name for line in so.items[1:]]
			self.assertEqual([r["id"] for r in studio_production.unbilled_print_lines(order, supplier)], ids)
			kwargs = {"supplier": supplier, "description": "External printing", "amount": 4200, "order": order, "print_lines": ids}
			invoice = simple.create_supplier_invoice(**kwargs)
			doc = frappe.get_doc("Purchase Invoice", invoice)
			self.assertEqual(doc.outstanding_amount, 4200)
			self.assertEqual([r.net_amount for r in doc.items], [3600, 600])
			self.assertEqual(studio_production.unbilled_print_lines(order, supplier), [])
			with self.assertRaises(frappe.ValidationError):
				simple.create_supplier_invoice(**kwargs)
			billed = [r for r in simple.card_cost(order)["production_costs"] if r.get("invoice")]
			self.assertEqual(sum(r["amount"] for r in billed), 4200)
			api.cancel_supplier_invoice(invoice, "اختبار عكس التكلفة")
			self.assertEqual([r["id"] for r in studio_production.unbilled_print_lines(order, supplier)], ids)

	def test_receipt_retry_with_same_id_posts_once(self):
		layout = self.flat()
		order = simple.quick_order({"customer": self.customer, "lines": [self.line(layout, 50)]})["sales_order"]
		before = simple.money3()["cash_balance"]
		receipt = api.record_payment(self.customer, 300, "Cash", order, request_id="studio_receipt_retry_123")
		self.assertEqual(api.record_payment(self.customer, 300, "Cash", order, request_id="studio_receipt_retry_123"), receipt)
		self.assertAlmostEqual(simple.money3()["cash_balance"] - before, 300)
		with self.assertRaises(frappe.ValidationError):
			api.record_payment(self.customer, 400, "Cash", order, request_id="studio_receipt_retry_123")
		api.record_payment(self.customer, 300, "Cash", order, request_id="studio_second_receipt_123")
		self.assertAlmostEqual(simple.money3()["cash_balance"] - before, 600)

	def test_montage_stock_requires_approved_rows_and_corrects_old_skip(self):
		order = simple.quick_order({"customer": self.customer, "lines": [self.line(self.flat(), 50)]})["sales_order"]
		row, = materials.order_materials(order)["rows"]
		with self.assertRaises(frappe.ValidationError):
			api.deliver_order(order)
		with self.assertRaises(frappe.ValidationError):
			materials.skip_materials(order)
		approved = {**row, "qty": row["need"]}
		with self.assertRaises(frappe.ValidationError):
			materials.issue_order_materials(order, [approved, {"item_code": self.cover, "qty": 1}])
		self.assertEqual(materials._on_hand(self.cover, self.store), 500)
		frappe.db.set_value("Sales Order", order, "atelier_materials_done", 1)
		self.assertEqual(materials.order_materials(order)["status"], "review")
		materials.reopen_materials(order, "Old skip reviewed")
		self.assertEqual(materials.order_materials(order)["status"], "pending")
		materials.issue_order_materials(order, [approved])
		self.assertEqual(materials.order_materials(order)["status"], "issued")
		self.assertTrue(api.deliver_order(order))

	def test_subcontract_cost_classification_and_historical_invoice(self):
		supplier = simple.save_supplier({"supplier_name": "QA subcontract scope"})
		layout = {**self.flat(), "item_code": "", "execution": {"mode": "outside", "tech": "digital", "source": "supplier",
			"supplier": supplier, "basis": "job", "rate": 600, "media_width": 320, "media_height": 450}}
		order = simple.quick_order({"customer": self.customer, "lines": [self.line(layout, 50)]})["sales_order"]
		def costs():
			return simple.card_cost(order)["production_costs"]
		def report():
			return next(r for r in materials.profit_report()["rows"] if r["order"] == order)["parts"]
		with self.assertRaises(frappe.ValidationError):
			simple.create_supplier_invoice(supplier, "Unclassified printing", 700, order=order)
		invoice = simple.create_supplier_invoice(supplier, "Other expense", 700, order=order, cost_scope="other")
		self.assertEqual(report()["supplier"], 600)
		self.assertEqual(report()["other"], 700)
		item = frappe.db.get_value("Purchase Invoice Item", {"parent": invoice}, "name")
		frappe.db.set_value("Purchase Invoice Item", item, "atelier_cost_scope", None)
		self.assertEqual(report()["supplier"], 700)
		self.assertEqual(report()["other"], 0)
		self.assertEqual([r["amount"] for r in costs()], [700])
		from frappe.utils import nowdate

		history = api.workshop_audit(nowdate(), nowdate(), page_length=200)
		self.assertTrue(any(r["invoice"] == invoice for r in history["unallocated_print_invoices"]))
		api.cancel_supplier_invoice(invoice, "Reclassify the previous document")
		po = simple.create_purchase_order(supplier, "Printing", 700, order=order)
		with self.assertRaises(frappe.ValidationError):
			simple.create_supplier_invoice(supplier, "", None, purchase_order=po)
		line = frappe.db.get_value("Sales Order Item", {"parent": order}, "name")
		invoice = simple.create_supplier_invoice(supplier, "", None, purchase_order=po, print_lines=[line], cost_scope="print")
		self.assertEqual(report()["supplier"], 700)
		self.assertEqual(frappe.db.get_value("Purchase Invoice Item", {"parent": invoice}, "atelier_sales_line"), line)


	def test_offset_approval_checks_grip_and_central_cut(self):
		raw = self.flat("offset")
		raw["state"] = {"pinceMm": 12}
		offset = {**raw, "sheet_width": 450, "sheet_height": 320, "pieces": [*raw["pieces"]]}
		offset["pieces"][0] = [0, 5, 262, 90, 50, 3, 3, False]
		with self.assertRaises(frappe.ValidationError):
			studio.plan(offset, self.company)
		offset["pieces"][0][2] = 240
		self.assertEqual(studio.plan(offset, self.company)["stock"][0]["need"], 25)
		offset["state"].update(method="bascule", gutterMm=10)
		offset["pieces"][0][1] = 205
		with self.assertRaises(frappe.ValidationError):
			studio.plan(offset, self.company)

	def test_the_gripped_edge_is_at_the_bottom_and_the_bar_at_the_top(self):
		def plan(y, W=320, H=450, x=5, **raqmi):
			raw = self.flat("offset")
			state = {"pinceMm": 0, "margins": {"left": 2, "right": 2, "top": 10, "bottom": 14}, "raqmi": {"grip": "short", "pn": 12, "bar": 8, **raqmi}}
			state.update(state["raqmi"].pop("state", {}))
			raw["pieces"][0][1:3] = [x, y]
			return studio.plan({**raw, "sheet_width": W, "sheet_height": H, "state": state,
				"pieces": [raw["pieces"][0], [0, 105, 65, 90, 50, 3, 3, False], [1, 105, 125, 100, 90, 3, 3, False]]}, self.company)

		refused = lambda *a, **k: self.assertRaises(frappe.ValidationError, plan, *a, **k)
		self.assertEqual(plan(383)["stock"][0]["need"], 25)  # 450 - 14 - 50 - 3
		refused(384)  # in the grippers
		self.assertTrue(plan(10))
		refused(9)  # over the colour bar
		refused(20, grip="long")  # an upright sheet is held by its short edge
		refused(20, W=450, H=320)
		self.assertTrue(plan(20, W=450, H=320, grip="long"))
		refused(20, grip="left")
		refused(20, pn=15)  # the margins do not hold the grippers
		refused(20, bar=11)
		# folded over its width: the cut stands in the middle of the gripped edge
		self.assertTrue(plan(200, state={"method": "bascule", "gutterMm": 10, "margins": {"left": 2, "right": 2, "top": 10, "bottom": 14}}, W=450, H=320, grip="long"))
		refused(200, x=180, state={"method": "bascule", "gutterMm": 10}, W=450, H=320, grip="long")
		# gripped at both ends: the bar stands clear of the grippers of the second pass
		turned = {"method": "double-pince", "gripMm": 12}
		self.assertTrue(plan(20, state=turned))
		refused(19, state=turned)
