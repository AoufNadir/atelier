"""Private workshop costing. Rates are scoped to company and frozen on each job."""
import math
from datetime import date
from atelier.pricing_math import cash, amount as decimal_amount
import time

import frappe
from atelier import api
from atelier.calculator import _archive_rows, _store_archive, overhead
from atelier.pricing_followup import _key
from atelier.simple import require_cost_admin


DEPTS = ("design", "print", "finish", "admin")


def month_index(month):
	try:
		d = date.fromisoformat(f"{month}-01")
		if d.isoformat()[:7] == month:
			return d.year*12+d.month
	except ValueError:
		pass
	frappe.throw("راجع شهر بدء الاستخدام")


def device_input(row):
	start = row.get("start") or ""
	if start:
		month_index(start)
	months = number(row.get("months"),600,1)
	if not months.is_integer():
		frappe.throw("المدة عدد صحيح من الأشهر")
	items = row.get("components",[])
	if not isinstance(items,list) or len(items)>200:
		frappe.throw("راجع قائمة الصيانة")
	components = []
	for x in items:
		if not isinstance(x,dict) or x.get("kind") not in ("part","repair"):
			frappe.throw("حدّد نوع الصيانة")
		name = x.get("name")
		if not isinstance(name,str) or not name.strip() or len(name)>100:
			frappe.throw("أدخل اسم القطعة أو الإصلاح")
		month_index(x.get("start"))
		n = 1 if x["kind"]=="repair" else number(x.get("months"),600,1)
		if not float(n).is_integer():
			frappe.throw("مدة القطعة عدد صحيح من الأشهر")
		components.append(dict(name=name.strip(),kind=x["kind"],start=x["start"],
			amount=number(x.get("amount"),minimum=0.01),months=int(n)))
	return dict(start=start,months=int(months),components=components,reserve=number(row.get('reserve',0)))


def monthly_cost(row,current):
	if row.get("start"):
		age = month_index(current)-month_index(row["start"])
		if not 0<=age<row["months"]:
			return 0
	return row["amount"]/row.get("months",1)


def operating_inputs(d):
	out, seen = {}, set()
	for group in ("team", "devices", "expenses"):
		rows = d.get(group, [])
		if not isinstance(rows, list) or len(rows)>100:
			frappe.throw("راجع عدد بنود التشغيل")
		out[group] = []
		for row in rows:
			if not isinstance(row, dict) or not isinstance(row.get("name"), str):
				frappe.throw("راجع اسم البند")
			name = " ".join(row["name"].split())
			if not name or len(name)>100 or name.casefold() in seen:
				frappe.throw("أدخل اسمًا مختلفًا لكل بند من بنود التكلفة")
			seen.add(name.casefold())
			item = dict(name=name, amount=number(row.get("amount")))
			if group=="team":
				item["amount"] = number(row.get("amount"), minimum=1)
				item["count"] = number(row.get("count"), 500, 1)
				if not item["count"].is_integer():
					frappe.throw("عدد المصممين يجب أن يكون صحيحًا")
			else:
				if group=="devices":
					item.update(device_input(row))
				else:
					period = number(row.get("period",1),120,1)
					if not period.is_integer():
						frappe.throw("دورة المصروف عدد صحيح من الأشهر")
					item["period"] = int(period)
				if group=="expenses" and row.get("split") is not None:
					item["split"] = admin_split(row["split"])
				item.update({k:number(row.get(k,0),100) for k in DEPTS})
				if abs(sum(item[k] for k in DEPTS)-100)>1e-7:
					frappe.throw(f"وزّع 100٪ من {name} بين الأقسام")
			out[group].append(item)
	if not out["team"]:
		frappe.throw("أضف مصممًا واحدًا على الأقل")
	return out


ADMIN_DEFAULT = dict(design=25, print=50, finish=25)


EXPENSE_RULES = [
	dict(label="الكهرباء", words=["كهرباء","كهربا","électricité","electricite","electricity","sonelgaz"], ratios=[15,65,20]),
	dict(label="الإنترنت", words=["انترنت","إنترنت","internet","conection","connection","connexion","fibre","wifi"], ratios=[60,30,10]),
	dict(label="البرامج", words=["برامج","برنامج","اشتراك برمج","logiciel","software","adobe","canva"], ratios=[50,30,20]),
	dict(label="الكراء", words=["كراء","إيجار","ايجار","loyer","location","rent"], ratios=[25,50,25]),
]


def expense_split(row, fallback):
	if row.get("split") is not None:
		return admin_split(row["split"])
	if "months" not in row:
		name = row["name"].lower()
		for rule in EXPENSE_RULES:
			if any(word in name for word in rule["words"]):
				return dict(zip(ADMIN_DEFAULT,rule["ratios"]))
	return fallback


def admin_split(raw):
	if not isinstance(raw, dict):
		frappe.throw("راجع توزيع المصروف")
	split = {k:number(raw.get(k),100) for k in ADMIN_DEFAULT}
	if abs(sum(split.values())-100)>1e-7:
		frappe.throw("يجب أن يكون مجموع نسب التوزيع 100٪")
	return split


def calculate(p, current=None):
	current = current or frappe.utils.nowdate()[:7]
	h = p["hours"] * p["days"]
	team = p.get("team") or [dict(name="مصمم", count=1, amount=p["designer"])]
	hours = h * p["productivePct"] / 100 * sum(x["count"] for x in team)
	wages = sum(x["amount"]*x["count"] for x in team)
	shares = dict.fromkeys(DEPTS, 0)
	parts = [dict(name="أجور التصميم", rate=wages/hours)]
	split = admin_split(p.get("adminSplit", ADMIN_DEFAULT))
	allocated = dict.fromkeys(split,0)
	admin = 0
	for x in p.get("devices", []) + p.get("expenses", []):
		monthly = x.get("reserve",0)+monthly_cost(x,current)/x.get("period",1)+sum(monthly_cost(c,current) for c in x.get("components",[]))
		shared = monthly*x["admin"]/100
		admin += shared
		ratios = expense_split(x,split)
		for k in split:
			indirect = shared*ratios[k]/100
			allocated[k] += indirect
			shares[k] += monthly*x[k]/100+indirect
		design = monthly*x["design"]/100+shared*ratios["design"]/100
		if design:
			parts.append(dict(name=x["name"],rate=design/hours))
	configured = {k:any(x[k] and x["amount"] for x in p.get("devices",[])) for k in ("print","finish")}
	return dict(p, currentMonth=current, printConfigured=configured["print"], finishConfigured=configured["finish"], adminSplit=split, adminAmount=admin, allocated=allocated,
		team=team, shares=shares, parts=parts, productiveHours=hours,
		designRate=p["manualHour"] or (wages+shares["design"])/hours,
		printRate=p["operator"]*p["workers"]/h, machineRate=shares["print"]/h, setupRate=0,
		finishRate=shares["finish"]/h, detailed="team" in p)

DEFAULTS = dict(designer=50000, operator=50000, workers=2, days=20, hours=8)


def number(value, maximum=100000000, minimum=0):
	try:
		n = float(value)
	except (TypeError, ValueError):
		n = -1
	if not math.isfinite(n) or not minimum <= n <= maximum:
		frappe.throw(f"أدخل قيمة بين {minimum} و{maximum}")
	return n


def founding_equipment(p):
	"""Upgrade only the known initial pricing list. Never post or mutate saved quotes."""
	devices = p.get("devices", [])
	if p.get("equipmentVersion") or len(devices)!=5 or {x["name"]:x["amount"] for x in devices} != {
		"PC":250000, "PC Operateur":55000, "locor":2300000, "SkyCut":250000, "Anneaux":18000}:
		return
	if not founding_site(api._company()):
		return
	prices = {"PC Operateur":52000,"locor":1280000,"SkyCut":225000,"Anneaux":16000}
	p["devices"] = [dict(x,amount=prices.get(x["name"],x["amount"])) for x in devices] + [
		dict(name="المكبس الحراري",amount=78000,months=4,design=0,print=0,finish=100,admin=0),
		dict(name="هاتف realme C67",amount=35000,months=4,design=0,print=0,finish=0,admin=100)]


def founding_site(company):
	rows = frappe.db.sql("""select user_remark from `tabJournal Entry` where company=%s and docstatus=1
		and name in ('ACC-JV-2026-00001','ACC-JV-2026-00002')""",(company,))
	return {x[0].split(" |")[0] for x in rows if x[0]} == {"TP-LOCOR-36/26","TP-CAISSE-20261220"}


def rates():
	"""Hour prices for orders: those approved in «التكاليف» once the manager switched orders to them."""
	from atelier.costing import for_orders
	return for_orders(own_rates())


def worker_hour():
	"""An hour of work by hand: the wage approved in «التكاليف», else the print worker's, else the wage of the only
	person who is paid."""
	from atelier.costing import person_hour
	own = own_rates()
	return person_hour() or own["printRate"] or own["parts"][0]["rate"]


def own_rates():
	key = _key("wages", api._company())
	cache = frappe.local
	if getattr(cache,"atelier_wage_key",None) != key:
		cache.atelier_wage_data = (_archive_rows(key) or [DEFAULTS])[0]
		cache.atelier_wage_key = key
	p = {"manualHour":0, **cache.atelier_wage_data}
	founding_equipment(p)
	p.pop("saleHour", None)
	p.setdefault("productivePct", 100)
	return calculate(p)


@frappe.whitelist(methods=["POST"])
def work_settings(data=None):
	require_cost_admin()
	if data:
		d = frappe.parse_json(data)
		p = {k:number(d.get(k), maximum, 1) for k, maximum in
			[("designer",1e8), ("operator",1e8), ("workers",100), ("days",31), ("hours",24)]}
		p["manualHour"] = number(d.get("manualHour",0))
		old = own_rates()
		p["productivePct"] = number(d.get("productivePct", old["productivePct"]), 100, 1)
		if "team" in d:
			p.update(operating_inputs(d),equipmentVersion=1)
			p["adminSplit"] = admin_split(d.get("adminSplit", old["adminSplit"]))
			p["designer"] = p["team"][0]["amount"]
			p["manualHour"] = 0
		elif old["detailed"]:
			frappe.throw("حدّث الصفحة قبل تعديل تكاليف التشغيل")
		if not p["workers"].is_integer():
			frappe.throw("عدد عمال الطباعة يجب أن يكون صحيحًا")
		_store_archive(_key("wages", api._company()), [p])
		frappe.local.atelier_wage_key = None
	return dict(own_rates(),expenseRules=EXPENSE_RULES,unified=bool(rates().get("unified")))


def values(d):
	return dict(minutes=number(d.get("minutes",0),600000), other=number(d.get("other",0)),
		revisions=number(d.get("revisions",0),600000))


def supplier_of(data):
	"""Who makes the line outside: a name the workshop wrote, not necessarily a registered supplier."""
	return " ".join(str(data.get("supplier") or "").split())[:140] if data.get("outside") else ""


def new_row(line, data):
	pricing = rates()
	design = data.get("service")=="design" and not data.get("outside")
	detailed = design and pricing["detailed"]
	return dict(row=line.name, hourly=pricing["designRate"], overhead=0 if detailed else overhead() or 0,
		parts=pricing["parts"] if detailed else [], productivePct=pricing["productivePct"],
		seconds=0, started=0, service=data.get("service",""), outside=bool(data.get("outside")), supplier=supplier_of(data), fixed=bool(data.get("fixed")), saleHour=number(data.get("saleHour") or 0), **values(data))


def signature(line):
	return [line.item_code,float(line.qty),line.get("atelier_material"),line.get("atelier_unit"),
		*[float(line.get(k) or 0) for k in ("atelier_width","atelier_height","atelier_length","atelier_per_sheet")]]


def record_services(order, rows):
	"""Capture non-financial input for staff without accepting client-supplied rates."""
	doc = frappe.get_doc("Sales Order", order)
	items = []
	for line, raw in zip(doc.items, rows):
		kind = raw.get("service")
		if kind not in ("design","print","other"):
			continue
		outside = bool(raw.get("outside"))
		minutes = raw.get("designMinutes",0) if kind=="design" and not outside else 0
		items.append(new_row(line,dict(service=kind, outside=outside, supplier=raw.get("supplier"), minutes=minutes)))
	if items:
		_store_archive(_key("time",order), [dict(items=items, shared=0, rev=1)])


def carry_pay(order, pays):
	"""An accepted offer keeps what its suppliers were to take, whoever turns it into an order."""
	doc = frappe.get_doc("Sales Order", order)
	rec = record(order, True)
	by_id = {x["row"]: x for x in rec["items"]}
	for line, pay in zip(doc.items, pays):
		if pay and (row := by_id.get(line.name)) and (row["outside"] or row["service"] == "other"):
			row["other"] = number(pay)
	save(order, rec)


def freeze(order, rows, extra):
	require_cost_admin()
	doc = frappe.get_doc("Sales Order", order)
	if len(doc.items) != len(rows):
		frappe.throw("راجع ترتيب البنود")
	items = [new_row(line, {"supplier": row.get("supplier"), **(row.get("work") or {})}) for line,row in zip(doc.items,rows)]
	from atelier.offers import sales_offer_cost
	for entry,row,line in zip(items,rows,doc.items):
		if not row.get("montage") and (row.get("material") or row.get("item_code")):
			base = sales_offer_cost([{**row,"stock_role":"sale"} if row.get("stock_role")=="finish" else row])["individual"]["0"]
			if base is not None:
				entry.update(stock=round(base*(1+entry["overhead"]/100),2),spec=signature(line))
	_store_archive(_key("time",order), [dict(items=items, shared=round(number(extra)*(1+(overhead() or 0)/100),2), rev=1)])


def record(name, lock=False):
	return (_archive_rows(_key("time",name), lock) or [dict(items=[],shared=0,rev=0)])[0]


def save(name, rec):
	rec["rev"] += 1
	_store_archive(_key("time",name), [rec])


def stop(row):
	row["seconds"] += max(0,int(time.time())-row["started"])
	row["started"] = 0


def waiting(doc):
	from atelier.simple import get_config, _jl, _status_of
	cfg = get_config()
	labels = _jl(doc.get("atelier_labels"))
	status = _status_of(doc,labels,cfg)
	return (doc.get("atelier_column")=="c-approve" or "l-approve" in labels
		or any(s["id"] in status and s["name"] in ("ننتظر العميل","En validation","موافقة العميل") for s in cfg["statuses"])
		or any(c["id"]==doc.get("atelier_column") and c["name"] in ("موافقة العميل","بانتظار موافقة العميل") for c in cfg["columns"]))


def pause(name):
	rec = record(name, True)
	running = [x for x in rec["items"] if x["started"]]
	for x in running:
		stop(x)
	if running:
		save(name,rec)


def restate(line, entry, sent):
	"""The window says what the line is and who does it. Recorded time and expenses stay; rates follow the new work."""
	service, outside = sent.get("service"), bool(sent.get("outside"))
	if service not in ("design","print","other"):
		return entry
	if not entry or (entry.get("service"),bool(entry.get("outside")))!=(service,outside):
		fresh = new_row(line,dict(service=service,outside=outside))
		entry = {**fresh, **{k:v for k,v in (entry or {}).items() if k not in ("service","outside","hourly","overhead","parts","productivePct")}}
	if "supplier" in sent or not outside:
		entry["supplier"] = supplier_of(sent)
	from atelier.simple import cost_admin
	if "pay" in sent and cost_admin():
		entry["other"] = number(sent.get("pay") or 0)
	return entry


def remap(name, rows):
	# Draft saves recreate child IDs. Follow the submitted identity, never the title.
	rows = [r for r in rows if r.get("item_code") or (r.get("text") or "").strip()]
	keys = [r.get("row") for r in rows]
	doc = frappe.get_doc("Sales Order",name)
	for kind in ("time","rollquote"):
		key = _key(kind,name)
		data = _archive_rows(key,True)
		stated = kind=="time" and any(r.get("service") in ("design","print","other") for r in rows)
		if not data and not stated:
			continue
		if not data:
			data = [dict(items=[],shared=0,rev=0)]
		old = {r["row"]:r for r in (data[0]["items"] if kind=="time" else data)}
		items = []
		for k,line,sent in zip(keys,doc.items,rows):
			entry = dict(old.pop(k),row=line.name) if k in old else None
			if entry and kind=="time" and entry.get("spec")!=signature(line):
				entry.pop("stock",None)
			if stated:
				entry = restate(line,entry,sent)
			if entry:
				items.append(entry)
		if kind=="time":
			data[0]["items"]=items
			save(name,data[0])
		else:
			_store_archive(key,items)


def view(doc, costs):
	from atelier.additions import frozen
	rec = record(doc.name)
	old = {x["row"]:x for x in rec["items"]}
	items = []
	for line in doc.items:
		row = old.get(line.name) or new_row(line,{})
		parts = [x for x in costs if x.get("row")==line.name]
		if not parts and "stock" in row and row.get("spec")==signature(line) and not line.get("atelier_montage"):
			part=dict(row=line.name,label=frappe.utils.strip_html(line.description or line.item_name),type="خامة وتشغيل",amount=row["stock"])
			costs.append(part)
			parts.append(part)
		items.append(dict(row, label=frappe.utils.strip_html(line.description or line.item_name),
			sale=None if line.atelier_price_pending else float(line.net_amount),
			base=round(sum(x["amount"] or 0 for x in parts)+frozen(row),2), added=frozen(row),
			reserve=sum(x.get("reserve",0) for x in parts),
			incomplete=any(x["amount"] is None for x in parts) or bool((row.get("adds") or {}).get("gap")),
			issued=any(x.get("issued") is not None for x in parts), production=bool(parts), material=bool(line.get("atelier_material"))))
	return dict(rec,items=items,now=int(time.time()))


@frappe.whitelist(methods=["POST"])
def line_time(name, data):
	require_cost_admin()
	api.lock_order(name)
	doc = frappe.get_doc("Sales Order", name)
	doc.check_permission("write")
	if doc.docstatus==2 or doc.company!=api._company():
		frappe.throw("راجع الطلب")
	d = frappe.parse_json(data)
	rec = record(name,True)
	if rec["rev"] != d.get("rev"):
		frappe.throw("تغيّر الوقت في نافذة أخرى. أعد فتح الطلب")
	by_id = {x["row"]:x for x in rec["items"]}
	incoming = {x["row"]:x for x in d["items"]}
	if set(incoming) != {line.name for line in doc.items}:
		frappe.throw("تغيّرت البنود. أعد فتح الطلب")
	for line in doc.items:
		x = incoming[line.name]
		row = by_id.setdefault(line.name,new_row(line,{}))
		row.update(values(x))
		if not row["started"]:
			actual = number(x.get("actual",0),600000)
			if round(row["seconds"]/60,2)!=actual:
				row["seconds"] = round(actual*60)
		if row["started"] and d.get("pause")==line.name:
			stop(row)
		if d.get("start")==line.name:
			if waiting(doc):
				frappe.throw("الطلب ينتظر موافقة العميل")
			if any(i["started"] for i in by_id.values()):
				frappe.throw("أوقف المؤقت الحالي أولًا")
			row["started"]=int(time.time())
	rec.update(items=list(by_id.values()),shared=number(d.get("shared",0)))
	save(name,rec)
	from atelier.studio_production import order_costs
	return view(doc,order_costs(doc))


def _covered(row, suppliers):
	"""The supplier's invoice, or the cost entered for the whole order, replaces what was expected for his line."""
	if not row.get("outside") or not suppliers:
		return False
	return "*" in suppliers or not row.get("supplier") or row["supplier"] in suppliers


def period_costs(orders, issued, ink, by_order, billed=None):
	"""Use posted consumption in preference to the corresponding quote component. `billed` = {order: suppliers whose
	real charge is already counted}."""
	import hashlib
	from atelier.additions import frozen
	from atelier.calculator import archive_batch
	from atelier.simple import cost_admin

	if not cost_admin():
		return {}
	keys = [_key(kind,s.name) for s in orders for kind in ("time","rollquote")]
	batch = archive_batch(keys)
	results = {}
	for s in orders:
		name = s.name
		recorded = batch.get(_key("time",name))
		if not recorded:
			continue
		rec = recorded[0]
		rolls = {r["row"]:r for r in batch.get(_key("rollquote",name),[])}
		signatures = {l.name:hashlib.sha256(l.atelier_montage.encode()).hexdigest() for l in by_order.get(name,[])}
		amount = rec["shared"]
		minutes = 0
		for x in rec["items"]:
			elapsed = max(0,int(time.time())-x["started"]) if x["started"] else 0
			duration = (x["seconds"]+elapsed)/60+x["revisions"] or x["minutes"]
			minutes += duration
			duration_exact = (decimal_amount(x["seconds"]+elapsed)/60 + decimal_amount(x["revisions"])) or decimal_amount(x["minutes"])
			amount += float(cash(duration_exact*decimal_amount(x["hourly"])/60*(1+decimal_amount(x["overhead"])/100)+(0 if _covered(x,(billed or {}).get(name)) else decimal_amount(x["other"]))))
			amount += frozen(x, issued.get(name,()))
			snap = rolls.get(x["row"])
			if snap and snap["signature"]==signatures.get(x["row"]):
				r = snap["result"]
				p = r["parts"]
				amount += r["cost"]-float(cash(p["reserve"]))
				if snap.get("material") in issued.get(name,set()) or (not snap.get("material") and name in issued):
					amount -= float(cash(p["material"]))
				if name in ink:
					amount -= float(cash(p["ink"]))
			elif x.get("stock"):
				code = x["spec"][2]
				if name not in issued or (code and code not in issued[name]):
					amount += x["stock"]
				else:
					amount += x["stock"]*x["overhead"]/(100+x["overhead"])
		results[name] = dict(work=round(amount,2),minutes=round(minutes,2))
	return results
