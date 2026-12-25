import unittest
from decimal import Decimal as D

import atelier.api  # noqa: F401  loads the modules in the app's own order
from atelier.study import operations


class TestStudy(unittest.TestCase):
	def test_no_invented_rates(self):
		costs, printing, cutting = operations({}, D(50), 20)
		self.assertTrue(all(v is None for v in costs.values()))
		self.assertIsNone(printing)
		self.assertIsNone(cutting)

	def test_runtime(self):
		costs, printing, cutting = operations(dict(speed=10, cut_minutes=3, cutter_hour=120, printer_hour=20), D(50), 20)
		self.assertEqual((printing, cutting), (5, 1))
		self.assertEqual(costs["cut"], 120)
		self.assertEqual(costs["print"], 100)

	def test_margin_and_markup(self):
		from atelier.study import profitability

		r = profitability({"work": D(80)}, D(100), D(20))
		self.assertEqual((r["margin"], r["markup"], r["target_sale"]), (20, 25, 100))
		self.assertIsNone(profitability({"work": None}, D(100), D(20))["profit"])
		with self.assertRaises(ValueError):
			profitability({}, None, D(100))

	def test_group_layout(self):
		from atelier.study import layout

		job = dict(qty=18000, cols=19, rows=14, width=39, height=48, rotate=True, gap=3, extra=75, side=47, roll=1060)
		r = layout(job)
		self.assertEqual((r["size"], r["groups"], r["slots"], r["cut_m"]), (266, 68, 18088, 3132))
		self.assertEqual((r["across"], r["along"], r["pitch"]), (966, 585, 660))
		self.assertEqual((r["area"], r["length"]), (D("47.5728"), D("44.88")))
		self.assertEqual(layout(dict(job, short=True))["length"], D("44.712"))
		mixed = layout(dict(job, short=True, mixed=True))
		self.assertEqual((mixed["length"], mixed["last_rows"], mixed["turned_rows"]), (D("44.688"), 7, 2))
		with self.assertRaises(ValueError):
			layout(dict(job, cols=20))
		self.assertEqual(layout(dict(job, cols=20, side="21.5", short=True))["length"], D("42.48"))
		with self.assertRaises(ValueError):
			layout(dict(job, max_feed=659))

	def test_simulation(self):
		from atelier.study import simulate

		d = dict(qty=18000, cols=19, rows=14, width=39, height=48, rotate=True, gap=3, extra=75, side=47, roll=1060, price="4.50")
		r = simulate(d, 10500, 53)
		self.assertEqual(r["costs"]["material"], 9424.8)
		self.assertEqual(r["sales"], 81000)
		self.assertIsNone(r["profit"])
		self.assertEqual(simulate(dict(d, price=2300, basis="area"))["sales"], 109417.44)

	def test_text(self):
		from atelier.study_text import extract, terms

		for text in ["طبعلي ١٨٠٠٠ ملصق ٣٩ على ٤٨ مم وقص", "18 000 autocollants 3,9 x 4,8 cm avec découpe"]:
			self.assertEqual(extract(text)["values"], {"qty":18000, "width":39, "height":48, "cut":True})
		self.assertNotIn("width", extract("10x20")["values"])
		self.assertFalse(extract("بدون قص")["values"]["cut"])
		self.assertEqual(terms("Customer 12345 طباعة وقص"), "طباعة وقص")

	def test_file_dimensions(self):
		from io import BytesIO
		from PIL import Image
		from pypdf import PdfWriter
		from atelier.study_files import dimensions

		for kind in ("PNG", "TIFF", "JPEG"):
			buf = BytesIO()
			Image.new("RGB", (300, 150)).save(buf, format=kind)
			self.assertEqual(dimensions(buf.getvalue(), 300)["width"], 25.4)
			if kind == "PNG":
				self.assertNotIn("width", dimensions(buf.getvalue()))
		buf = BytesIO()
		doc = PdfWriter()
		doc.add_blank_page(72, 144)
		doc.write(buf)
		self.assertEqual(dimensions(buf.getvalue())["height"], 50.8)
		self.assertEqual(dimensions(b'<svg width="3.9cm" height="48mm"/>')["width"], 39)
		with self.assertRaises(ValueError):
			dimensions(b'<!DOCTYPE svg><svg/>')

	def test_banner(self):
		from atelier.study import simulate

		d = dict(qty=3, width=900, height=1000, cols=1, rows=1, gap=0, side=0, extra=0, roll=1000, product="banner",
			cut=False, cutter_width=500, eyelets=8, eyelet_rate="3.60", laminate=True, film=100)
		result = simulate(d)
		self.assertEqual(result["costs"]["eyelets"], 86.4)
		self.assertEqual(result["eyelet_count"], 24)
		self.assertEqual(result["costs"]["film"], 300)
		self.assertEqual(result["costs"]["cut"], 0)

	def test_variance(self):
		from atelier.study import variance

		plan = {"area": 50, "costs": {"material": 10000}}
		self.assertIsNone(variance(plan, None, None))
		report = variance(plan, 52, 10400)
		self.assertEqual((report["delta"], report["percent"], report["cost_delta"]), (2, 4, 400))

	def test_overhead(self):
		costs, _, _ = operations(dict(allocate=True, monthly=8000, monthly_hours=160, hours=2, overhead=500), D(5), 3)
		self.assertEqual(costs["overhead"], 100)

	def test_workshop_example(self):
		from atelier.study import simulate

		job = dict(qty=18000, cols=19, rows=14, width=39, height=48, rotate=True, gap=3, extra=75, side=47, roll=1060,
			ink_mode="coverage", bottle_ml=1000, bottle_price=4000, ink_extra=10, ink_density=2, speed=14,
			payroll=True, workers=2, hours=2, salary=50000, productive_hours=160)
		result = simulate(job, 10500, 53)
		self.assertEqual(result["print_area"], 33.696)
		self.assertEqual(result["ink_ml"], 74.1312)
		self.assertEqual(result["costs"]["ink"], 296.52)
		self.assertEqual(result["worker_rate"], 312.5)
		self.assertEqual(result["crew_rate"], 625)
		self.assertEqual(result["costs"]["work"], 1250)
		self.assertEqual(simulate(dict(job, ink_mode="rip", rip_ml=80))["costs"]["ink"], 320)
		self.assertEqual(simulate(dict(job, workers=1))["costs"]["work"], 625)
		self.assertIsNone(simulate(dict(job, hours=None))["costs"]["work"])
		self.assertEqual(simulate(dict(job, side=40, extra=80))["length"], 45.22)
		with self.assertRaises(ValueError):
			simulate(dict(job, side=50, extra=100))

	def test_chat_new_product_starts_a_new_job(self):
		from atelier.quote_economy import chat
		d = dict(margins={"Individual": 40, "Company": 30}, services=[], materials=[])
		cards = "500 بطاقة زيارة خارج الورشة تكلفة 12 للقطعة"
		self.assertTrue(chat([cards], d)["outside"])
		# the cards' cost must never price the banner
		self.assertNotIn("total", chat([cards, "لافتة باش 3×1 متر عدد 2"], d))
		r = chat([cards, "لافتة باش 3×1 متر عدد 2", "تكلفة 3000"], d)
		self.assertEqual((r["qty"], r["total"]), (2, 5000))
		self.assertNotIn("outside", r)
		# still the same job: a new count, an extra and an added service
		self.assertEqual(chat([cards, "خليها 1000"], d)["total"], 20000)
		self.assertEqual(len(chat([cards, "أضف 200 فلاير تكلفة 900"], d)["items"]), 2)

	def test_chat(self):
		from atelier.quote_chat import estimate
		d = dict(margins={"Individual": 40, "Company": 30}, services=[], materials=[])
		lines = ["500 بطاقة زيارة خارج الورشة"]
		self.assertNotIn("total", estimate(lines, d))
		r = estimate(lines + ["تكلفة 6000 دج"], d)
		self.assertEqual((r["total"], r["unit"]), (10000, 20))
		self.assertNotIn("6000", r["title"])
		self.assertEqual(estimate(lines + ["تكلفة 12 للقطعة", "خليها 1000"], d)["total"], 20000)
		self.assertEqual(estimate(lines + ["بيع 8000"], d)["total"], 8000)
		self.assertEqual(estimate(lines + ["شركة", "تكلفة 7000"], d)["total"], 10000)
		self.assertNotIn("total", estimate(lines + ["تكلفة -100"], d))
		d["services"] = [dict(item_name="تصميم", area=False, price_individual=1000)]
		self.assertEqual(estimate(["2 تصميم"], d)["total"], 2000)
		d["materials"] = [dict(item_name="AUTO-ADHÉSIF 1.06*50M", stock_uom="م²", available=52.5, rate=198)] + [
			dict(item_name="encre", stock_uom="قارورة", rate=4000) for _ in range(4)]
		lines = ["1000 ملصق", "4 × 5"]
		self.assertNotIn("total", estimate(lines, d))
		self.assertGreater(estimate(lines + ["سم"], d)["total"], 0)
		self.assertGreater(estimate(lines + ["سم", "طباعة وقص"], d)["total"],estimate(lines + ["سم"],d)["total"])
		self.assertGreater(estimate(lines + ["سم", "طباعة وقص", "إضافات 1500"], d)["total"], 2500)
		self.assertNotIn("total", estimate(["500 بطاقة", "تكلفة 6000", "خليها 1000"], d))
		self.assertNotIn("total", estimate(lines + ["سم", "خليها 100000"], d))

	def test_conversation(self):
		from atelier.conversation import conversation
		d = dict(margins={"Individual":40}, services=[], materials=[])
		lines = ["الزبون حاب 500 بطاقة زيارة خارج الورشة", "6000 دج"]
		self.assertEqual(conversation(lines,d)["total"],10000)
		self.assertEqual(conversation(lines+["خصم 5%"],d)["total"],9500)
		self.assertNotIn("total",conversation(lines+["خليهم 700"],d))
		self.assertEqual(conversation(lines+["خليهم 700","7200"],d)["total"],12000)
		self.assertEqual(conversation(["20 أكواب","المناول طلب 120 للحبة"],d)["total"],4000)

		self.assertIn("40",conversation(lines+["كيفاش حسبتها؟"],d)["answer"])
		self.assertIn("20.00",conversation(lines+["شحال للحبة؟"],d)["answer"])
		self.assertEqual(conversation(["20 أكواب","المناول طلب 120 للحبة","زيد 5 حبة"],d)["total"],5000)

	def test_chat_private(self):
		from unittest.mock import patch
		import json
		from atelier.conversation import conversation
		d = dict(margins={"Individual":40}, services=[], materials=[])
		p = dict(job="external", quantity="N0", width="", height="", price="N1", extra="", service="",
			unit="unknown", basis="cost_each", quality="normal", company=False, finishing=False)
		with patch("requests.post") as post:
			lines = ["عميل 300 أكواب 0555555555", "المناول طلب 12 للحبة"]
			config = {"key":"fake","model":"mock"}
			def run():
				post.return_value.json.return_value = {"output":[{"content":[{"type":"output_text","text":json.dumps(p)}]}]}
				return conversation(lines,d,config)
			r = run()
			self.assertEqual((r["total"],r["model"]), (6000,"mock"))
			self.assertEqual(post.call_args.kwargs["json"]["input"], "N0 أكواب\nتكلفة N1 للقطعة")
			p["price"]="N9"
			self.assertIsNone(run()["model"])
			p["price"]="N1"
			p["basis"]="cost"
			self.assertNotIn("total",run())

	def test_multi_quote(self):
		from atelier.quote_bundle import quote
		d = dict(margins={"Individual":40},services=[],materials=[])
		lines = ["500 بطاقة زيارة و100 دعوة + تصميم","6000","1200","3000"]
		self.assertNotIn("total",quote(lines[:3],d))
		self.assertEqual(quote(lines,d)["total"],17000)
		self.assertEqual(quote(lines+["نحّي التصميم"],d)["total"],12000)
		self.assertNotIn("total",quote(lines+["خلي البطاقات 700"],d))
		lines.extend(["خصم 5%","البند 2 خليها 200"])
		self.assertNotIn("total",quote(lines,d))
		lines.append("1800")
		r = quote(lines,d)
		self.assertEqual([row["total"] for row in r["items"]],[9500,2850,4750])
		self.assertEqual(r["total"],17100)
		self.assertEqual(quote(lines+["احذف الأول"],d)["total"],7600)
		self.assertEqual(quote(["2 أكواب تكلفة 60 للحبة","أضف 5 قمصان بيع 3000"],d)["total"],3200)
		self.assertEqual(quote(["5 flyers vente 1000 et 3 cartes de visite vente 800"],d)["total"],1800)

	def test_shared_inventory(self):
		from atelier.quote_bundle import quote
		d = dict(margins={"Individual":40},services=[dict(item_name="نسخ",area=False,recipe=[dict(item_code="P",qty=1)])],
			materials=[dict(item_code="P",available=100,rate=6)])
		lines = ["60 نسخ + 50 نسخ"]
		r = quote(lines,d)
		self.assertNotIn("total",r)
		self.assertTrue(r["answer"].startswith("البند 2"))
		self.assertEqual(quote(lines+["600"],d)["total"],1600)
		self.assertEqual(d["materials"][0]["available"],100)

	def test_private_bundle(self):
		from unittest.mock import patch
		from atelier.quote_bundle import quote
		import json
		d = dict(margins={"Individual":40},services=[],materials=[])
		p = dict(job="external",quantity="N0",width="",height="",price="N1",extra="",service="",
			unit="unknown",basis="cost",quality="normal",company=False,finishing=False)
		with patch("requests.post") as post:
			post.return_value.json.return_value = {"output":[{"content":[{"type":"output_text","text":json.dumps({"job0":p,"job1":p})}]}]}
			r = quote(["100 بطاقة زيارة تكلفة 6000 + 20 أكواب تكلفة 3000"],d,dict(key="test",model="mock"))
			self.assertEqual((r["total"],r["model"]),(15000,"mock"))
			self.assertEqual(post.call_count,1)
			self.assertNotIn("6000",post.call_args.kwargs["json"]["input"])
			self.assertNotIn("_usage",str(r))

	def test_profit_guard(self):
		from atelier.quote_advice import recommend
		data = dict(margins={"Individual":40,"Company":30},services=[],materials=[])
		job = ["500 بطاقة زيارة تكلفة 6000"]
		for text in ("الزبون قالي 8000 دج نقبل؟", "الزبون عرض 8000", "بيع 4000", "خصم 70%", "أقل سعر"):
			self.assertEqual(recommend(job+[text],data)["total"],10000)
		self.assertEqual(recommend(job+["الزبون عرض 12000 وخصم 5%"],data)["total"],11400)
		self.assertEqual(recommend(["500 بطاقة زيارة تكلفة 6000 + 600 توصيل"],data)["total"],11000)
		self.assertEqual(recommend(["500 بطاقة زيارة الحبة تكلفني 12"],data)["total"],10000)
		self.assertIn("4,000",recommend(job+["شحال نربح؟"],data)["answer"])
		self.assertTrue(recommend(["2 تصميم بيع 5000"],data)["blocked"])
		self.assertFalse(recommend(["2 تصميم بيع 5000","تكلفة كاملة 3000"],data)["blocked"])
		lines = ["500 بطاقة زيارة تكلفة 6000 + تصميم تكلفة 3000 + 20 أكواب تكلفة 1000"]
		r = recommend(lines+["نحي التصميم وخلي البطاقات 600","7200","الزبون عرض 9000"],data)
		self.assertEqual(r["total"],13666.67)
		self.assertEqual(len(r["items"]),2)
		self.assertNotIn("_cost",str(r))
		r = recommend(lines+["الزبون عرض 20000"],data)
		self.assertEqual(r["total"],20000)
		self.assertAlmostEqual(sum(row["total"] for row in r["items"]),20000)

	def test_missing_cost_guard(self):
		from atelier.quote_advice import recommend
		data = dict(margins={"Individual":40},services=[dict(item_name="نسخ",area=False,recipe=[dict(item_code="P",qty=1)])],
			materials=[dict(item_code="P",available=100,rate=6)])
		r = recommend(["10 نسخ + تصميم تكلفة 3000"],data)
		self.assertTrue(r["blocked"])
		self.assertEqual(r["prompt"],"البند 1 باقي المصاريف ")
		r = recommend(["10 نسخ + تصميم تكلفة 3000",r["prompt"]+"60"],data)
		self.assertFalse(r["blocked"])
		self.assertEqual(r["total"],5200)

	def test_economy(self):
		from unittest.mock import patch
		from atelier.quote_economy import chat
		d = dict(margins={"Individual":40},services=[],materials=[])
		cfg = dict(model="mock",key="fake")
		raw = "الزبون حاب 500 بطاقة زيارة عند المناول تكلفني 6000 دج ومعاها 200 فلاير تجيني 15 دج للحبة، تصميم يخرجلي 2500 دج والتوصيل يكلفني 500 دج"
		with patch("requests.post") as post:
			post.return_value.json.return_value = dict(status="completed",usage={"total_tokens":180},output=[dict(content=[
				dict(type="output_text",text="P0 N0 N1 T\nP1 N2 N3 E\nP2 - N4 T\nP3 - N5 T")])])
			r = chat([raw],d,cfg)
			self.assertEqual(r["total"],20000.01)  # Round each complete service up to the cent.
			self.assertEqual(r["items"][3]["title"],"توصيل")
			self.assertEqual(r["usage"]["total_tokens"],180)
			self.assertNotIn("6000",post.call_args.kwargs["json"]["input"])
			self.assertEqual(chat([r["normalized"],"الزبون عرض 17000"],d,cfg)["total"],20000.01)
			self.assertEqual(chat([r["normalized"],"شحال نربح؟"],d,cfg)["total"],20000.01)  # Round each complete service up to the cent.
			self.assertEqual(post.call_count,1)
			post.return_value.json.return_value["output"][0]["content"][0]["text"]="P0 N0 N99 T"
			self.assertTrue(chat([raw],d,cfg)["fallback"])

	def test_private_dimensions(self):
		from atelier.quote_economy import encode, decode
		safe, numbers, products = encode("500 ملصق 4 × 5 سم و200 فلاير تكلفة 15 للحبة",[])
		self.assertEqual(list(numbers.values()),["500","200","15"])
		self.assertIn("ملصق 4x5 سم",decode("P0 N0 - -\nP1 N1 N2 E",safe,numbers,products))
		with self.assertRaises(ValueError):
			decode("P0 N0 - -\nP1 N1 N2 T",safe,numbers,products)

	def test_assistant_operations(self):
		from atelier.assistant import inventory, production
		r = inventory([dict(item_name="Paper",available=2,safety_stock=10,uom="pcs"),dict(available=4,safety_stock=0)])
		self.assertEqual(r["flag"],"low")
		self.assertIn("النقص 8",r["lines"][0])
		rows = [dict(delivery_date=k,name=k,customer_name="X") for k in ("2026-01-02","2026-01-01")]
		self.assertEqual(production(rows,"2026-01-02")["flag"],"late")

	def test_assistant_finance(self):
		from atelier.assistant import receivables, financials
		rows=[dict(customer=c,currency="DZD",due_date=day,outstanding_amount=v) for c,day,v in
			[("A","2026-01-10",500),("B","2026-01-01",40),("B","2026-01-05",60)]]
		r=receivables(rows,"2026-01-03","DZD")
		self.assertIn("600",r["summary"])
		self.assertTrue(r["lines"][0].startswith("B"))
		self.assertEqual(financials({"Income":120,"Expense":-155},"a","b","DZD")["flag"],"loss")

	def test_assistant_topics(self):
		from atelier.assistant import topics, period, KEYS
		self.assertEqual(topics("واش عندي اليوم وشحال ربحت هذا الشهر وشكون مازال ما خلص وواش لازم نشري"),list(KEYS))
		self.assertEqual(topics("شحال نربح؟","",True),[])
		self.assertEqual(topics("باقي المصاريف 500"),[])
		self.assertEqual(topics("والشهر اللي فات؟","finance"),["finance"])
		self.assertEqual(period("الشهر الماضي","2024-03-04"),("2024-02-01","2024-02-29"))

	def test_assistant_local(self):
		from unittest.mock import patch
		from atelier import assistant as a
		with patch.object(a,"load_stock",return_value=dict(flag="empty")),patch.object(a,"load_orders",return_value=dict(flag="late")),patch("requests.post") as post:
			keys=["stock","orders"]
			config=dict(key="mock",model="test")
			r=a.briefing("ملخص",keys,"c","2026-01-01","DZD",config)
			self.assertEqual(len(r["actions"]),2)
			post.assert_not_called()
			post.return_value.json.return_value=dict(output=[dict(content=[dict(type="output_text",text="late empty")])])
			r=a.briefing("رتب الأولويات",keys,"c","2026-01-01","DZD",config)
			self.assertEqual(post.call_args.kwargs["json"]["input"],"empty late")
			self.assertEqual(r["actions"][0],a.ACTIONS["late"])

	def test_private_routing_and_local_change(self):
		from unittest.mock import patch
		from atelier.assistant import route
		from atelier.quote_economy import chat
		cfg=dict(key="mock",model="mock")
		with patch("requests.post") as post:
			post.return_value.json.return_value=dict(output=[dict(content=[dict(type="output_text",text="finance")])])
			self.assertEqual(route("شحال صرفنا private",cfg)["keys"],["finance"])
			self.assertEqual(post.call_args.kwargs["json"]["input"],"شحال صرفنا")
			d=dict(margins={"Individual":40},services=[],materials=[])
			r=chat(["200 فلاير تكلفة 15 للحبة + تصميم تكلفة 600","ضاعف البند 1"],d,cfg)
			self.assertEqual(r["total"],11000)
			self.assertEqual(post.call_count,1)

	def test_multiline_sticker_cut(self):
		from unittest.mock import patch
		from atelier.quote_economy import chat
		d=dict(margins={"Individual":40},services=[],materials=[
			dict(item_name="AUTO-ADHÉSIF 1.06*50M",stock_uom="م²",available=52.5,rate=198)
		]+[dict(item_name="encre",stock_uom="قارورة",rate=4000) for _ in range(4)])
		s="عميل له ملصق بمقاس 39*48 مم\nيحتاج منها 18 الف قطعة\nطباعة اتوكولون + ديكوب"
		with patch("requests.post") as post:
			for text in (s,s.replace("18 الف","١٨ ألف").replace("ديكوب","découpe")):
				r=chat([text],d,dict(model="mock",key="fake"))
				self.assertEqual((r["qty"],r["estimated"]),(18000,True))
				self.assertNotIn("items",r)
				self.assertGreater(r["total"],0)
				self.assertIn("مع القص · 39 × 48 مم",r["title"])
				self.assertFalse(r["blocked"])
			post.assert_not_called()
			self.assertEqual(len(chat(["200 بطاقة زيارة تكلفة 900\n20 كوب تكلفة 600"],d)["items"]),2)

	def test_cut_price_and_guard(self):
		from atelier.quote_economy import chat
		from unittest.mock import patch
		d=dict(margins={"Individual":40},services=[],materials=[
			dict(item_name="AUTO-ADHÉSIF 1.06*50M",stock_uom="م²",available=52.5,rate=198)
		]+[dict(item_name="encre",stock_uom="قارورة",rate=4000) for _ in range(4)])
		s="18k stickers 39x48 mm avec découpe"
		with patch("requests.post") as post:
			r=chat([s],d)
			self.assertEqual(r["total"],chat(["العدد ١٨ ألف ملصق بالديكوب مقاس ٣٫٩ سم في ٤٫٨ سم"],d)["total"])
			self.assertAlmostEqual(r["total"],r["unit"]*18000)
			self.assertEqual(chat([s,"خصم 50%"],d)["total"],r["total"])
			self.assertTrue(chat([s,"1500 دج"],d)["retry"])
			self.assertEqual(chat([s+" خاص"],d)["ask"],"extra")
			self.assertTrue(chat([s+" مع تغليف","5000 دج"],d)["estimated"])
			self.assertGreater(chat([s],dict(d,overhead=35))["total"],r["total"])
			post.assert_not_called()
		with patch("atelier.quote_economy.ask",return_value="N2 N0 N1"):
			r=chat(["ملصق العرض 39 مم والطول 48 مم ديكوب عدد 18000"],d,dict(model="mock"))
			self.assertEqual(r["qty"],18000)
			self.assertEqual(r["model"],"mock")

	def test_four_service_languages(self):
		from unittest.mock import patch
		from atelier.quote_economy import chat
		d=dict(margins={"Individual":40},services=[],materials=[
			dict(item_name="AUTO-ADHÉSIF 1.06*50M",stock_uom="م²",available=52.5,rate=198)
		]+[dict(item_name="encre",stock_uom="قارورة",rate=4000) for _ in range(4)])
		samples=["3000 ملصق 39×48 مم مع قص + تصميم بسيط + 500 بطاقة زيارة عند المناول تكلفة 6000 + توصيل تكلفة 500","3k stickers 3,9 x 4,8 cm avec découpe ; conception simple ; 500 cartes de visite coût 6000 DA ; livraison coût 500 DA","الزبون حاب ٣ آلاف ستيكرات ٣٩ في ٤٨ مم بالديكوب ومعاها تصميم بسيط وزيدلي ٥٠٠ بطاقة زيارة تجيني ٦٠٠٠ دج وزيد توصيل يكلفني ٥٠٠ دج","نحتاج 3000 ملصق 39*48 مم ديكوب، تصميم بسيط، 500 بطاقة زيارة عند المناول تكلفني 6000 دج، توصيل يكلفني 500 دج"]
		with patch("requests.post") as post:
			results=[chat([s],d,dict(model="mock")) for s in samples]
			self.assertEqual(len({r["total"] for r in results}),1)
			for r in results:
				self.assertEqual([i["qty"] for i in r["items"]],[3000,1,500,1])
				self.assertIn("مع القص",r["items"][0]["title"])
				self.assertTrue(r["estimated"])
				self.assertFalse(r["blocked"])
			post.assert_not_called()
			self.assertNotIn("total",chat(["تصميم بسيط + 500 بطاقة زيارة خارج الورشة"],d))
			self.assertGreater(chat(["تصميم احترافي"],d)["total"],chat(["تصميم بسيط"],d)["total"])

	def test_roll_comparison(self):
		from atelier.quote_economy import chat
		from unittest.mock import patch
		base = dict(item_name="Autocollant mat",item_code="cheap",stock_uom="م²",available=52.5,rate=198,cfg=dict(width=1.06))
		d=dict(margins={"Individual":40},services=[],materials=[
			base,dict(base,item_code="premium",rate=480,item_name="Vinyle premium",cfg=dict(width=1.2)),
			dict(base,item_code="empty",available=1)
		]+[dict(item_name="encre",stock_uom="قارورة",rate=4000) for _ in range(4)])
		s="18000 ملصق 39*48 مم مع قص"
		with patch("requests.post") as post:
			r=chat([s],d)
			self.assertNotIn("total",r)
			self.assertEqual(r["options"][2]["reason"],"الرصيد لا يكفي")
			for index in (0,1):
				o=r["options"][index]
				line="اختيار الخامة "+o["token"]
				u=chat([s,line],d,dict(model="mock"))
				self.assertEqual(u["total"],o["sale"])
				self.assertIn(o["name"],u["title"])
				p=o["plan"]
				self.assertEqual(sum(g["size"]*g["count"] for g in p["patterns"]),p["slots"])
				self.assertGreaterEqual(p["slots"],18000)
				self.assertAlmostEqual(p["area"],p["net"]+p["unused"])
				self.assertAlmostEqual(o["cost"],sum(o["parts"][k] for k in ("material","ink","printing","cutting","labour","operating","reserve")),delta=.011)
				b=chat([s+" + تصميم بسيط","البند 1 "+line],d)
				self.assertEqual(b["items"][0]["chosen"],o["token"])
				self.assertEqual(b["total"],u["total"]+1437.5)
			post.assert_not_called()

	def test_roll_optimizer_geometry(self):
		from atelier.roll_optimizer import alternatives
		for qty,w,h,roll in [(18000,39,48,1060),(1,50,50,1060),(500,70,35,1200),(301,100,60,600),(5,400,500,1060)]:
			choices=alternatives(qty,w,h,roll)
			best=choices[-1][1]
			self.assertEqual(best["area"],min(p["area"] for _,p in choices))
			for mode,p in choices:
				slots=feed=0
				for group in p["patterns"]:
					feed+=group["count"]*group["pitch"]
					points=[]
					self.assertLessEqual(group["pitch"],660)
					for b in group["blocks"]:
						self.assertIn((b["w"],b["h"]),[(w,h),(h,w)])
						self.assertGreaterEqual(min(b["x"],b["y"]),40)
						self.assertLessEqual(b["x"]+b["across"],roll-40)
						self.assertLessEqual(b["y"]+b["along"],group["pitch"]-40)
						for x,y,right,bottom in points:
							self.assertTrue(right+3<=b["x"] or bottom+3<=b["y"] or b["x"]+b["across"]+3<=x or b["y"]+b["along"]+3<=y)
						points.append((b["x"],b["y"],b["x"]+b["across"],b["y"]+b["along"]))
						slots+=b["cols"]*b["rows"]*group["count"]
				self.assertGreaterEqual(slots,qty)
				self.assertEqual(slots,p["slots"])
				self.assertAlmostEqual(feed/1000,float(p["length"]))
		best=alternatives(18000,39,48,1060)[-1][1]
		self.assertEqual((best["slots"],best["area"]),(18000,D("47.594")))
		self.assertEqual(alternatives(1,800,800,1060),[])

	def test_camera_repeatability(self):
		from atelier.quote_chat import material_options
		m=dict(item_name="Autocollant",item_code="test",stock_uom="م²",available=52.5,rate=198.113142857,cfg=dict(width=1.06))
		def option(mode="auto",limit=0,printer=0):
			return material_options([m],18000,39,48,True,14,D("26.4"),None,D(40),None,dict(mode=mode,limit=limit,printer=printer))[0]
		r=option()
		self.assertEqual((r["selected"],r["length"]),("قالب واحد",47.6))
		g,=r["plan"]["patterns"]
		self.assertEqual((g["size"],g["count"],g["pitch"]),(180,100,476))
		rows={v["mode"]:v for v in r["comparisons"]}
		self.assertLess(rows["مختلط"]["area"],r["area"])
		self.assertGreater(rows["مختلط"]["hours"],rows["قالب واحد"]["hours"])
		self.assertEqual(option("mixed")["cost"],rows["مختلط"]["cost"])
		self.assertIn("reason",option(printer=1000))
		self.assertTrue(all(p["pitch"]<=420 for p in option(limit=420)["plan"]["patterns"]))
		m["cfg"]["width"]=1.4
		self.assertIn("Skycut",option()["reason"])

	def test_manual_layout(self):
		from atelier.roll_optimizer import manual_plan, camera_options
		p=dict(camera_options(18000,39,48,1060,480))["قالب واحد"]
		g=p["patterns"][0]
		cells=[[b["x"]+i*(b["w"]+3),b["y"]+j*(b["h"]+3),int(b["w"]!=39)] for b in g["blocks"] for j in range(b["rows"]) for i in range(b["cols"])]
		cells[22][2]=1
		cells[-1][1]+=4
		run=dict(source=0,count=100,cells=cells)
		def apply(*runs):
			return manual_plan(p,dict(runs=list(runs)),480,18000)
		self.assertEqual(apply(run)["area"],D("50.88"))
		self.assertEqual(apply(dict(run,count=1),dict(source=0,count=99))["area"],D("50.46024"))
		self.assertEqual(g["pitch"],476)
		with self.assertRaises(ValueError):
			apply(dict(run,count=99))
		cells[-1][1]+=1
		with self.assertRaises(ValueError):
			apply(run)
		cells[-1]=cells[0]
		with self.assertRaises(ValueError):
			apply(run)

	def test_custom_grid_on_roll(self):
		from atelier.roll_optimizer import grid_plan,manual_plan
		grid=dict(cols=23,rows=8,gap=2,rotate=False)
		p=grid_plan(18000,39,48,1060,480,grid,True)
		self.assertEqual((p["groups"],p["slots"],p["length"]),(98,18032,D("46.844")))
		self.assertEqual(p["patterns"][0]["size"]-(p["slots"]-18000),152)
		self.assertIsNone(grid_plan(18000,39,48,1060,480,dict(grid,cols=25),True))
		self.assertIsNone(grid_plan(18000,39,48,1060,480,dict(grid,gap=0),True))
		self.assertIsNone(grid_plan(18000,39,48,1060,420,grid,True))
		cells=[[59.5+41*i,40+50*j,0] for j in range(8) for i in range(23)]
		edit=dict(runs=[dict(source=0,count=98,cells=cells)])
		self.assertEqual(manual_plan(p,edit,480,18000)["area"],p["area"])
		cells[1][0]-=1
		with self.assertRaises(ValueError):
			manual_plan(p,edit,480,18000)

	def test_saved_layout_bounds_and_quantity(self):
		from atelier.layout_library import validate
		b=dict(cols=20,rows=9,w=39,h=48,x=50,y=10,across=837,along=456)
		g=dict(size=180,count=100,pitch=476,blocks=[b])
		plan=dict(patterns=[g],roll=1060,slots=18000)
		proof=dict(version=1,row=dict(qty=18000,chosen="a",options=[dict(token="a",plan=plan)]))
		self.assertIs(validate(proof),proof)
		b["x"]=300
		with self.assertRaises(ValueError):
			validate(proof)
		b["x"]=50
		g["count"]=99
		with self.assertRaises(ValueError):
			validate(proof)

	def test_two_registered_halves(self):
		from atelier.quote_chat import paired
		from atelier.roll_optimizer import grid_plan
		g=dict(cols=10,rows=7,gap=3)
		plan=grid_plan(9000,39,48,530,480,g,True)
		full=paired(plan,17999,39,48,1060)
		self.assertEqual(full["area"],full["length"]*D("1.06"))
		first=full["patterns"][0]
		self.assertEqual(first["size"],140)
		left,right=first["blocks"]
		self.assertEqual(right["x"]-left["x"],530)
		self.assertLessEqual(left["x"]+left["across"],490)
		self.assertGreaterEqual(right["x"],570)
		self.assertLess(full["slots"]-17999,140)
		self.assertIsNone(grid_plan(18000,39,48,1060,480,dict(g,cols=23,rows=9),True))

	def test_roll_sizes_and_stock(self):
		from atelier.quote_chat import material_options
		for width in (1060,1270):
			mat=dict(item_name="Autocollant",item_code="test",stock_uom="م²",available=width*.05,rate=198.113142857,cfg=dict(width=width/1000))
			for w,h,n in [(10,10,18000),(20,30,18000),(39,48,18000),(50,50,5000),(80,120,3000),
				(150,200,1000),(300,400,250),(500,1100,50),(600,900,50)]:
				with self.subTest(width=width,piece=(w,h)):
					o=material_options([mat],n,w,h,True,14,D("26.4"),20,D(40),0)[0]
					if w==600 or w==500 and width==1060:
						self.assertNotIn("plan",o)
						continue
					p=o["plan"]
					self.assertAlmostEqual(p["area"],width*p["length"]/1000)
					self.assertGreaterEqual(o["sale"]*.6+.001,o["cost"])
					self.assertEqual(p["slots"],sum(g["count"]*g["size"] for g in p["patterns"]))
					self.assertTrue(0<=p["slots"]-n<p["patterns"][-1]["size"])
					for g in p["patterns"]:
						self.assertLessEqual(g["pitch"],o["limit"])
						for b in g["blocks"]:
							self.assertGreaterEqual(min(b["x"],b["y"],width-b["x"]-b["across"],g["pitch"]-b["y"]-b["along"]),39.999)

	def test_three_lanes_and_exact_repeats(self):
		from atelier.quote_chat import material_options
		mat=dict(item_name="Autocollant",item_code="test",stock_uom="م²",available=100,rate=198,cfg=dict(width=1.27))
		for lanes in [2,3]:
			n=(18000+lanes-1)//lanes
			grid=dict(index=0,cols=8,rows=7,gap=2,gapY=3,capacity=(n+169)//170,feeds=170)
			o=material_options([mat],18000,39,48,True,14,D("26.4"),20,D(40),0,dict(grid=grid,split=0,lanes=lanes,divider=.42))[0]
			p=o["plan"]
			self.assertEqual((p["groups"],p["slots"]),(170,18000))
			self.assertAlmostEqual(sum(p["widths"]),1270)
			for g in p["patterns"]:
				self.assertEqual(g["gapY"],3)
				self.assertEqual(g["size"],sum(b["rows"]*b["cols"] for b in g["blocks"]))
				for b in g["blocks"]:
					self.assertTrue(any(b["x"]>=sum(p["widths"][:i])+39.999 and b["x"]+b["across"]<=sum(p["widths"][:i+1])-39.999 for i in range(lanes)))

	def test_custom_grid_skips_optimizer(self):
		from unittest.mock import patch
		from atelier.quote_chat import material_options
		mat=dict(item_name="Autocollant",item_code="test",stock_uom="م²",available=52.5,rate=198,cfg=dict(width=1.06))
		with patch("atelier.quote_chat.camera_options",side_effect=AssertionError):
			r=material_options([mat],18000,39,48,True,14,D("26.4"),20,D(40),0,dict(grid=dict(index=0,cols=23,rows=7,gap=3)))[0]
			self.assertAlmostEqual(r["area"],51.52448)

	def test_independent_split_blocks(self):
		from atelier.quote_chat import paired
		from atelier.roll_optimizer import edit_lanes, grid_plan
		from copy import deepcopy
		for width,cols in ((1060,11),(1270,13)):
			with self.subTest(width=width):
				base=grid_plan(9000,39,48,width/2,480,dict(cols=cols,rows=8,gap=2),True)
				plan=paired(base,18000,39,48,width)
				before=deepcopy(plan)
				cells=[[40+x*41,40+y*50,0] for y in range(8) for x in range(cols)]
				left=cells[:7*cols]
				left[6*cols]=[40,390,1]
				changes=[dict(row=0,lane=0,cells=left),dict(row=0,lane=1,cells=cells[:-2])]
				result=edit_lanes(plan,changes,18000,480,39,48)
				first,rest=result["patterns"]
				self.assertEqual(first["laneCounts"],[cols*7,cols*8-2])
				self.assertEqual(first["count"],1)
				self.assertTrue(any(b["w"]==48 and b["y"]==390 for b in first["blocks"]))
				self.assertEqual(rest["blocks"],plan["patterns"][0]["blocks"])
				self.assertEqual(plan,before)
				self.assertEqual(result["groups"],plan["groups"])
				self.assertEqual(result["area"],plan["area"])
				self.assertEqual(rest["size"]-(result["slots"]-18000),61 if cols==11 else 127)
				self.assertEqual(sum(g["count"]*sum(b["cols"]*b["rows"] for b in g["blocks"]) for g in result["patterns"]),result["slots"])

	def test_lane_guards_and_reflow(self):
		from atelier.quote_chat import paired
		from atelier.roll_optimizer import edit_lanes,grid_plan
		grid=grid_plan(12,39,48,400,480,dict(cols=3,rows=2,gap=2,gapY=4),True)
		plan=paired(grid,36,39,48,1270,[400,430,440])
		def apply(cells,row=0):
			return edit_lanes(plan,[dict(row=row,lane=1,cells=cells)],36,480,39,48)
		for cells in ([[39,40,0]],[[352,40,0]],[[40,40,0],[40,91,0]],[[40,40,0],[80,40,0]],[[40,40,2]],[[40,400,0]]):
			with self.assertRaises(ValueError):
				apply(cells)
		result=apply([[40,40,0],[40,92,0]])
		self.assertEqual(result["groups"],3)
		self.assertEqual(result["patterns"][0]["laneCounts"],[6,2,6])
		self.assertEqual(result["patterns"][0]["blocks"][1]["x"],440)
		self.assertEqual(result["slots"]-36,14)
		self.assertGreater(result["area"],plan["area"])
		longer=apply([[40,390,0]])
		self.assertEqual(longer["patterns"][0]["pitch"],478)
		full=apply([[40+x*41,40,0] for x in range(7)],1)
		self.assertEqual(full["patterns"][-1]["laneCounts"],[6,7,5])
		self.assertEqual(full["slots"],36)

	def test_across_three_to_five(self):
		from atelier.quote_chat import material_options
		for width in (1060,1270):
			mat=dict(item_name="Autocollant",item_code="test",stock_uom="م²",available=52.5,rate=198,cfg=dict(width=width/1000))
			for lanes in (3,4,5):
				grid=dict(index=0,cols=int((width/lanes-77)//42),rows=6,gap=3)
				for custom in (None,grid):
					o=material_options([mat],18000,39,48,True,14,D("26.4"),20,D(40),0,dict(grid=custom,split=0,lanes=lanes))[0]
					p=o["plan"]
					self.assertEqual(p["lanes"],lanes)
					self.assertAlmostEqual(sum(p["widths"]),width)
					self.assertTrue(0<=p["slots"]-18000<p["patterns"][-1]["size"])
					for g in p["patterns"]:
						for b in g["blocks"]:
							x=b["x"]%(width/lanes)
							self.assertGreaterEqual(x,39.999)
							self.assertLessEqual(x+b["across"],width/lanes-39.999)

	def test_sheet_roll_service_routing(self):
		from atelier.quote_economy import chat
		d=dict(machine={},margins={"Individual":40},services=[],materials=[
			dict(item_code="A",item_name="AUTO-ADHÉSIF BRILLANT 1.06*50M",stock_uom="م²",available=52.5,rate=198.11)
		]+[dict(item_name="encre",stock_uom="قارورة",rate=4000) for _ in range(4)])
		for title in ("بطاقة زيارة","cart visite","carte de visite"):
			sheet=chat(["500 "+title+" 9×5 سم"],d)
			self.assertEqual(sheet.get("sheet_mm"),[90,50])
			self.assertEqual((sheet["production"],sheet["qty"]),("sheet",500))
			rows=chat(["1000 ملصق 4 × 5 سم و500 "+title+" + تصميم"],d)["items"]
			self.assertEqual([(r["production"],r["qty"],bool(r.get("options"))) for r in rows],
				[("roll",1000,True),("sheet",500,False),("service",1,False)])

		d["machine"]={"cuts":{"0":True}}
		changed=chat(["1000 ملصق 4 × 5 سم و500 بطاقة زيارة + تصميم"],d)["items"]
		self.assertTrue(changed[0]["options"][0]["limit"])
		self.assertGreater(changed[0]["total"],rows[0]["total"])
		self.assertEqual(changed[1]["production"],"sheet")
		d["machine"]["cuts"]["0"]=False
		self.assertEqual(chat(["1000 ملصق 4 × 5 سم و500 بطاقة زيارة + تصميم"],d)["items"][0]["total"],rows[0]["total"])

	def test_edges_and_decimal_spacing(self):
		from atelier.quote_chat import material_options
		from decimal import Decimal as D
		for width in (1060,1270):
			def calc(machine):
				return material_options([dict(item_name="AUTO-ADHÉSIF",item_code="R",cfg=dict(width=width/1000),
					stock_uom="م²",rate=198.113142857,available=200)],18000,39,48,True,14,D("26.4"),20,D("40"),0,machine)[0]
			base=calc({})["plan"]
			reduced=calc(dict(frame=dict(index=0,x=40,y=35)))["plan"]
			self.assertLess(reduced["area"],base["area"])
			self.assertEqual(calc({})["plan"],base)
			m=dict(frame=dict(index=0,x=35,y=35),split=0,lanes=3,grid=dict(index=0,cols=5,rows=6,gap=.5,gapY=1.2))
			p=calc(m)["plan"]
			self.assertEqual((p["slots"],p["patterns"][0]["pitch"]),(18000,364))
			self.assertAlmostEqual(p["patterns"][0]["blocks"][0]["across"],197)
			m["frame"].update(gx=5,gy=7)
			spaced=calc(m)["plan"]
			self.assertEqual(spaced["patterns"][0]["pitch"],371)
			self.assertEqual(spaced["marginX"],37.5)
			self.assertAlmostEqual(spaced["area"]-p["area"],p["groups"]*7*width/1000000)
			m["grid"]["gap"]=0
			self.assertFalse(calc(m).get("plan"))
