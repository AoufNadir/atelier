"""Company-scoped manager enquiries. All values are computed locally."""
import re
from decimal import Decimal as D, ROUND_CEILING


def fmt(amount):
	return f"{amount:,.2f}".rstrip("0").rstrip(".")


def inventory(items):
	rows = []
	for item in items:
		minimum = D(str(item["safety_stock"]))
		free = D(str(item["available"]))
		if minimum <= free:
			continue
		short = minimum-free
		cfg = item.get("cfg") or {}
		pack = D(str(cfg.get("pack_qty") or 0))
		order = ""
		if pack>0 and cfg.get("pack"):
			units = (short/pack).to_integral_value(rounding=ROUND_CEILING)
			order = f' · اقترح شراء {units} {cfg["pack"]}'
		rows.append((free/minimum,f'{item["item_name"]} · المتاح {fmt(free)}، النقص {fmt(short)} {item["uom"]}{order}'))
	rows.sort()
	unset = sum(not i["safety_stock"] for i in items)
	note = (f" · {unset} دون حد أدنى" if unset else "") + (" · الكميات للوصول إلى الحد الأدنى فقط" if rows else "")
	return dict(title="مشتريات المخزون", summary=f"{len(rows)} مواد تحتاج تموينًا بعد طرح المحجوز"+note,
		lines=[x[1] for x in rows[:8]],path="/stock",flag="empty" if rows and not rows[0][0] else "low" if rows else "")


def production(orders,today):
	due = sorted([row for row in orders if row.get("delivery_date")],
		key=lambda r:(str(r["delivery_date"]),str(r.get("atelier_due_time") or "99"),r["name"]))
	late = sum(str(r["delivery_date"])<today for r in due)
	now = sum(str(r["delivery_date"])==today for r in due)
	note = f" · {len(orders)-len(due)} دون موعد" if len(due)<len(orders) else ""
	return dict(title="أولويات التسليم",summary=f"{len(orders)} طلبات مؤكدة مفتوحة · {late} متأخرة · {now} اليوم"+note,
		lines=[f'{r["delivery_date"] or "دون موعد"} {str(r.get("atelier_due_time") or "")[:5]} · {r.get("atelier_subject") or r["name"]} · {r["customer_name"]}'
			for r in (due+[r for r in orders if not r.get("delivery_date")])[:8]],path="/orders",
		flag="late" if late else "due" if now else "undated" if note else "")


def load_stock():
	from atelier import api
	return inventory(api.stock(workshop=1)["items"])


def load_orders(company,today):
	import frappe
	from atelier import api
	api._require("Sales Order")
	rows = frappe.get_list("Sales Order",filters={"company":company,"docstatus":1,"status":["not in",["Closed","Completed","Cancelled"]],
		"per_delivered":["<",100]},fields=["name","customer_name","delivery_date","atelier_due_time","atelier_subject","atelier_archived"],limit_page_length=0)
	return production([r for r in rows if not r.atelier_archived],today)


def receivables(rows,today,currency):
	accounts = {}
	for r in rows:
		if r["currency"]!=currency:
			raise ValueError("currency")
		balance,overdue = accounts.setdefault(r["customer"],[D(0),D(0)])
		due = r.get("due_date")
		value = D(str(r["outstanding_amount"]))
		accounts[r["customer"]] = [balance+value,overdue+(value if due and str(due)<today else 0)]
	ranked = sorted(accounts.items(),key=lambda x:(-x[1][1],-x[1][0],x[0]))
	return dict(title="فواتير العملاء المفتوحة",summary=f'{len(accounts)} عملاء · المتبقي {fmt(sum(x[0] for x in accounts.values()))} {currency}',
		lines=[f'{name} · {fmt(value)} {currency}'+(f" منها {fmt(late)} متأخرة" if late else "") for name,(value,late) in ranked[:8]],
		path="/customers",flag="overdue" if ranked and ranked[0][1][1] else "")


def load_clients(company,today,currency):
	import frappe
	from atelier import api
	api._require("Customer")
	api._require("Sales Invoice")
	rows = frappe.get_list("Sales Invoice",filters={"company":company,"docstatus":1,"outstanding_amount":[">",0]},
		fields=["customer","currency","due_date","outstanding_amount"],limit_page_length=0)
	return receivables(rows,today,currency)


def financials(values,start,end,currency):
	income = D(str(values.get("Income",0)))
	expense = -D(str(values.get("Expense",0)))
	net = income-expense
	return dict(title="النتيجة المحاسبية",summary=f'{start} — {end} · {"خسارة" if net<0 else "صافي النتيجة"} {fmt(abs(net))} {currency}',
		lines=[f"الإيرادات {fmt(income)} · المصاريف {fmt(expense)} {currency}","حسب القيود المسجّلة فقط، دون الطلبات غير المفوترة."],
		path="/reports",flag="loss" if net<0 else "")


def load_finance(company,start,end,currency):
	import frappe
	from atelier import api
	api._require("GL Entry")
	values = frappe.db.sql("""select a.root_type,sum(g.credit-g.debit)
		from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and g.posting_date between %s and %s
		and a.root_type in ('Income','Expense') group by a.root_type""",(company,start,end))
	return financials(dict(values),start,end,currency)


KEYS = ("stock","orders","clients","finance")
PATTERNS = {
	"stock":r"مخزون|مخزن|الستوك|واش ناقص|خصنا نشرو|نشري|نشتري|مواد ناقصة|التموين|stock|acheter",
	"orders":r"إنتاج|انتاج|طلبات|طلبيات|تسليم|آجال|المواعيد|متأخرين|commandes|livraisons",
	"clients":r"عملاء|زبائن|زباين|ديون|التحصيل|شكون نسال|مازال ما خلص|ما خلصني|ما خلصوش|فواتير|impay|clients",
	"finance":r"المالية|ربحت|الربح الشهري|ربح الورشة|واش دخلنا|شحال دخلنا|الأرباح|ارباح|المصاريف|مداخيل|المداخيل|المبيعات|خسرت|bénéfice|dépenses",
}
ACTIONS = {
	"empty":"تحقّق من المواد النافدة قبل تأكيد موعد جديد.",
	"late":"راجع الطلبات المتأخرة واتفق على مواعيد قابلة للتنفيذ.",
	"due":"راجع جاهزية طلبات اليوم قبل التسليم.",
	"overdue":"ابدأ بمتابعة الفواتير الأعلى تأخرًا في السداد.",
	"low":"راجع الكميات الناقصة قبل طلب التموين.",
	"undated":"حدّد مواعيد الطلبات المفتوحة حتى تظهر أولويات التسليم.",
	"loss":"راجع المصاريف والإيرادات المسجلة قبل منح تخفيضات.",
}


def topics(text,previous="",in_quote=False):
	t = text.strip().lower()
	if re.match(r"(?:البند|تكلفة|باقي المصاريف|أضف|خليها|خصم|الزبون عرض|بيع|\d+\s+)",t):
		return []
	if re.search(r"ملخص|تقرير شامل|واش عندي اليوم|أولوياتي|الأولويات|الاولويات|بماذا أبدأ|نبدا بواش|résumé",t):
		return list(KEYS)
	if re.search(r"دوفي|سعر بيع|عرض سعر|تكلفني|للقطعة|للحبة|devis",t):
		return []
	if in_quote and re.match("شحال نربح|كم الربح|كيفاش حسبتها|التفاصيل",t):
		return []
	found = [k for k in KEYS if re.search(PATTERNS[k],t)]
	if found:
		return found
	if previous=="all" and re.search("البارح|أمس|اليوم|الشهر|السنة|العام",t):
		return ["finance"]
	if previous in KEYS and re.search("البارح|أمس|اليوم|الشهر|السنة|العام|زيد وضح|التفاصيل|الباقي",t):
		return [previous]
	return []


def period(text,today):
	from datetime import date,timedelta
	d=date.fromisoformat(today)
	first=d.replace(day=1)
	if re.search("الشهر الماضي|الشهر اللي فات|الشهر الفارط",text):
		end=first-timedelta(days=1)
		return str(end.replace(day=1)),str(end)
	if re.search("البارح|أمس|امس",text):
		return (str(d-timedelta(days=1)),)*2
	if re.search("السنة|العام",text):
		return str(first.replace(month=1)),today
	return (today if "اليوم" in text and "الشهر" not in text else str(first)),today


def prioritize(flags,config,usage):
	import requests
	res=requests.post("https://api.openai.com/v1/responses",timeout=15,allow_redirects=False,
		headers={"Authorization":"Bearer "+config["key"]},json={"model":config["model"],"store":False,
		"max_output_tokens":128,"input":" ".join(flags),
		"instructions":"Print shop. Rank these alerts by operational urgency. late/due/undated=jobs, overdue=invoices, empty/low=stock. Return only original words once each separated by spaces."})
	res.raise_for_status()
	body=res.json()
	if isinstance((body.get("usage") or {}).get("total_tokens"),int):
		usage["total_tokens"]=body["usage"]["total_tokens"]
	for item in body.get("output",[]):
		for part in item.get("content",[]):
			if part.get("type")=="output_text":
				order=part["text"].split()
				if sorted(order)==sorted(flags):
					return order
	raise ValueError("invalid ordering")


def briefing(text,keys,company,today,currency,config=None):
	start,end=period(text,today)
	loaders={"stock":load_stock,"orders":lambda:load_orders(company,today),
		"clients":lambda:load_clients(company,today,currency),"finance":lambda:load_finance(company,start,end,currency)}
	cards=[]
	for key in keys:
		try:
			card=loaders[key]()
		except ValueError:
			if key!="clients":
				raise
			card=dict(title="العملاء",summary="توجد فواتير بعملة أخرى. راجع أرصدة العملاء حسب العملة.",lines=[],path="/customers",flag="")
		if key=="finance" and re.search("قارن|مقارنة|مقابل",text):
			from datetime import date,timedelta
			a,b=date.fromisoformat(start),date.fromisoformat(end)
			last=a-timedelta(days=1)
			prev=load_finance(company,str(last-(b-a)),str(last),currency)
			card["lines"].append("الفترة السابقة بنفس عدد الأيام · "+prev["summary"])
		card["key"]=key
		cards.append(card)
	flags=[f for f in ACTIONS if any(c["flag"]==f for c in cards)]
	result=dict(sections=cards,context=keys[0] if len(keys)==1 else "all",actions=[])
	if config and len(flags)>1 and re.search("رتب|رتّب|أولوياتي|بماذا أبدأ",text):
		result["usage"]={}
		try:
			flags=prioritize(flags,config,result["usage"])
			result["model"]=config["model"]
		except Exception:
			result["localOrder"]=True
	result["actions"]=[ACTIONS[k] for k in flags]
	result["answer"]="ملخص الورشة · "+today if len(cards)>1 else "حسب سجلات الورشة · "+today
	return result


# Free wording is reduced to common workshop terms before any optional routing.
ROUTE_WORDS = set("""
واش شحال شكون وين كيفاش لازم راني نحب نعرف عندي اليوم البارح هذا الشهر باقي راه ما عليا علينا عندهم
نخلص خلص دفع دفعو دفعوا سدد يسدد المبالغ المعلقة المستحقات تحصيل كريدي كريديهم يسالوني نسالهم
رولو لفات اللفات الخامات الخامة الحبر الأحبار ينقص قرب يوفى قربت تخلص نجيب نشرو ناقص يكفي
داخل خارج دخل خرج صرفنا صرفت كسبنا كسبت ربحنا خسرنا المردود المداخيل نفقات صرف مداخيل مصاريف
نخدم نسلم نسلمو نكمل نكملو نوجد واجد متعطل معطل تأخر فات الوقت الموعد الخدمة الخدمة الطلبيات
état atelier manque acheter rouleaux encre retard livrer livraisons paiement reste payer payé chiffre affaires résultat dépenses
""".split())


def route(text,config):
	import requests
	if re.search(r"\d|دوفي|عرض سعر|سعر البيع|تكلفة|خصم|ملصق|devis",text):
		return None
	words=[w for w in re.findall(r"[^\W\d_]+",text.lower()) if w in ROUTE_WORDS]
	if len(words)<2 or not any(w in ROUTE_WORDS-set("واش شحال شكون وين كيفاش لازم راني نحب نعرف عندي اليوم البارح هذا الشهر باقي راه ما عليا علينا عندهم".split()) for w in words):
		return None
	reply={"retry":True,"usage":{},"answer":"تقصد التموين، التسليم، الفواتير أم نتيجة الشهر؟"}
	try:
		res=requests.post("https://api.openai.com/v1/responses",headers={"Authorization":"Bearer "+config["key"]},
			timeout=12,allow_redirects=False,json={"model":config["model"],"store":False,"max_output_tokens":96,
			"input":" ".join(words[:24]),"instructions":"Algerian workshop question. Output matching labels separated by spaces: stock (supplies), orders (work deadlines), clients (unpaid invoices), finance (income or expenses), or unknown."})
		res.raise_for_status()
		body=res.json()
		reply["model"]=config["model"]
		count=(body.get("usage") or {}).get("total_tokens")
		if isinstance(count,int):
			reply["usage"]["total_tokens"]=count
		for item in body.get("output",[]):
			for part in item.get("content",[]):
				if part.get("type")=="output_text":
					keys=part["text"].split()
					if keys and set(keys)<=set(KEYS):
						return dict(keys=list(dict.fromkeys(keys)),usage=reply["usage"],model=config["model"])
	except Exception:
		pass
	return reply
