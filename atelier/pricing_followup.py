"""Manager-only snapshots and measured roll usage. No ledger or price writes."""
import hashlib
import json

import frappe
from frappe.utils import now_datetime



def _key(kind, name):
	return "pricing-" + kind + hashlib.sha256(name.encode()).hexdigest()[:24]


def _profile(rows):
	return {quality: round(sum(r["ml"] for r in group)/sum(r["area"] for r in group), 4)
		for quality in ("10","14","20")
		if len(group := [r for r in rows if r["quality"] == quality][:10]) >= 3}


@frappe.whitelist(methods=["POST"])
def ink_profile(quality=None, area=None, ml=None, ref=None, remove=None):
	from atelier.api import _company
	from atelier.simple import _cost_manager
	from atelier.calculator import _locked_calcs, _archive_rows, _store_archive
	_cost_manager()
	key = _key("ink", _company())
	write = quality is not None or remove
	rows = _locked_calcs(key) if write else _archive_rows(key)
	if remove:
		rows = [r for r in rows if r["id"] != remove]
	elif quality is not None:
		ref = str(ref or "").strip()
		try:
			area, ml = float(area or 0), float(ml or 0)
		except (TypeError, ValueError):
			frappe.throw("أدخل المساحة والحبر بالأرقام")
		if not 0 < area <= 10000 or not 0 < ml <= 100000 or not .1 <= ml/area <= 100 or str(quality) not in ("10","14","20"):
			frappe.throw("راجع المساحة والكمية بالملليلتر")
		if not 1 <= len(ref) <= 80 or any(r["ref"] == ref for r in rows):
			frappe.throw("أدخل مرجع طبعة غير مكرر")
		rows.insert(0, dict(id=frappe.generate_hash(length=12), quality=str(quality), area=area, ml=ml, ref=ref))
		rows = rows[:150]
	if write:
		_store_archive(key, rows)
	return dict(rows=rows, rates=_profile(rows))


@frappe.whitelist(methods=["POST"])
def cost_links(order, row=None, calc=None, revision=None, previous=None):
	from atelier.api import _company
	from atelier.simple import require_cost_admin
	from atelier.calculator import _locked_calcs, _archive_rows, _store_archive
	require_cost_admin()
	from atelier.calculator import get_calc, pricing_preview
	doc = frappe.get_doc("Sales Order", order)
	doc.check_permission("read")
	if doc.company != _company():
		raise frappe.PermissionError
	key = _key("links", order)
	records = _locked_calcs(key) if row else _archive_rows(key)
	links = {r["row"]:r for r in records}
	def unit(line):
		return line.get("atelier_unit") or {"Nos":"قطعة","Feuille":"ورقة"}.get(line.uom,line.uom)

	def signature(line):
		return [str(line.get(k) or "") for k in ("item_code","description","qty","uom","atelier_unit","atelier_width","atelier_height","atelier_material","atelier_montage")]
	def fingerprint(line):
		return hashlib.sha256(json.dumps(signature(line)).encode()).hexdigest()
	if row:
		doc.check_permission("write")
		line = next((l for l in doc.items if l.name == row), None)
		if not line or doc.docstatus == 2 or (links.get(row) or {}).get("stamp") != previous:
			frappe.throw("تغيّر الطلب أو الربط. أعد فتح الطلب")
		links.pop(row, None)
		if calc:
			saved = get_calc(calc)
			data = saved["data"]
			if str(saved["revision"]) != str(revision) or data.get("item_code") and line.item_code not in ("SRV-GENERAL",data["item_code"]):
				frappe.throw("راجع الخدمة وإصدار الحساب")
			result = pricing_preview(data)
			label = {"Nos":"قطعة","Feuille":"ورقة"}.get(result.get("uom"),result.get("uom"))
			if label != unit(line):
				frappe.throw("وحدة الحساب لا تطابق وحدة البيع لهذا البند")
			if not result.get("cost") or result["materialsOnly"] or abs(result["units"]-line.qty)>.00005:
				frappe.throw("طابق كمية البيع ووحدتها وأكمل التشغيل أولًا")
			links[row] = dict(row=row, title=saved["title"], revision=revision, cost=result["cost"],
				stamp=str(now_datetime()), signature=fingerprint(line), data=data)
		_store_archive(key,list(links.values()))
	return [dict(row=l.name, title=frappe.utils.strip_html(l.description or l.item_name)[:100], qty=l.qty, unit=unit(l),
		link=links.get(l.name), stale=l.name in links and links[l.name]["signature"] != fingerprint(l)) for l in doc.items]


def one_size(raw):
	return all(d[:2] == raw["designs"][0][:2] for d in raw["designs"])


def _priced_inks(materials):
	return [m["rate"] for m in materials if m["stock_uom"]=="قارورة" and "encre" in m["item_name"].lower() and m.get("rate")]


def roll_gap(code, context):
	"""What the full cost of a roll job still needs, in words, or None. `item` is the stock card that lacks it."""
	stock = next((m for m in context["materials"] if m["item_code"] == code), {})
	if not stock.get("rate"):
		return dict(item=code, text="لا سعر للخامة «%s». سجّل فاتورة شرائها، أو قيمتها عند جرد المخزون." % (stock.get("item_name") or code))
	if (n := len(_priced_inks(context["materials"]))) < 4:
		return dict(item=None, text="سعر الحبر ناقص: يلزم سعر أربعة أحبار في المخزون، والمسعّر منها الآن %s." % n)


def studio_price(plan, request, context=None):
	"""Price only the geometry just validated by studio.plan on the server."""
	from atelier.simple import _cost_manager
	from atelier.pricing_math import amount

	_cost_manager()
	raw = plan["input"]
	if plan["kind"] != "roll" or plan["execution"]["mode"] != "inside":
		frappe.throw("تسعير الملصقات في الدردشة يتطلب طباعة الرولو داخل المطبعة")
	if not one_size(raw) or sum(d[2] for d in raw["designs"]) != plan["qty"]:
		frappe.throw("للتسعير المستقل، افصل المقاسات المختلفة في بنود")
	produced = len(raw["pieces"])*raw["runs"]
	area = amount(plan["consumed_m2"])
	from atelier.montage_files import knives
	around = [amount(round(mm,4)) for mm in knives(raw)]
	length = sum(around[p[0]] for p in raw["pieces"])*raw["runs"]/1000
	blocks = max(1,raw.get("block_count") or 0)*raw["runs"]
	from atelier.ink import printed_area
	billed = amount(request.get("billed",plan["qty"]))
	if billed != int(billed) or not 1 <= billed <= produced:
		frappe.throw("راجع عدد القطع المباعة")
	return price_roll(raw["item_code"], int(billed), produced, blocks, area, length, request, context or roll_rates(), printed_area(plan))


def roll_rates():
	from atelier.simple import _cost_manager
	from atelier.calculator import calc_data, margins, overhead

	_cost_manager()
	materials = calc_data()["materials"]
	# used up or never valued: the last price paid still says what it costs
	if bare := [m["item_code"] for m in materials if not m.get("rate")]:
		from atelier.api import _company
		from atelier.montage import last_rates
		paid = last_rates(_company(), bare)
		for m in materials:
			m["rate"] = m.get("rate") or paid.get(m["item_code"])
	return dict(materials=materials, rates=ink_profile()["rates"], margins=margins(), overhead=overhead())


def price_roll(code, qty, produced, blocks, area, length, request, context, printed=None):
	from atelier.pricing_math import amount, cash, unit_price
	from atelier.quote_chat import workshop_cost

	speed = request.get("speed",14)
	extra = amount(request.get("extra") or 0)
	if speed not in (10,14,20) or not 0 <= extra <= 999999999:
		frappe.throw("راجع الجودة والمصاريف")
	materials = context["materials"]
	stock = next((m for m in materials if m["item_code"] == code), {})
	inks = [amount(rate) for rate in _priced_inks(materials)]
	if not stock.get("rate") or len(inks)<4:
		frappe.throw("أكمل سعر الخامة والأحبار قبل الاعتماد")
	density = amount(context["rates"].get(str(speed),6.6))
	per_ml = sum(inks)/len(inks)/1000
	printed = area if printed is None else amount(printed)
	job = dict(area=area,ink_area=printed,cut_m=length,groups=blocks,slots=produced,patterns=[])
	cost, parts = workshop_cost(job,produced,speed,bool(request.get("cut")),amount(stock["rate"]),per_ml*density,context["overhead"])
	parts.update(printed=printed,cut_m=length if request.get("cut") else 0,ink_ml=printed*density,ink_rate=per_ml,density=density)
	cost = cash(cost+extra)
	target = context["margins"]["Company" if request.get("company") else "Individual"]
	unit = unit_price(cost,target,qty)
	return dict(cost=float(cost), sale=float(unit*qty), unit=float(unit), margin=target,
		produced=produced, blocks=blocks, extra=float(extra), parts={k:float(v) for k,v in parts.items()})


def billed_pieces(plan, line):
	"""A line by the square metre sells the pieces of its layout; a line by the piece says its own number."""
	from atelier.simple import units

	unit = next((u for u in units() if u["name"] == line.get("atelier_unit")), None)
	return plan["qty"] if unit and unit["calc"] == "area" else line.get("qty")


def freeze_roll_costs(order, rows):
	from atelier.calculator import _store_archive
	from atelier.montage import actual_plan
	from atelier.simple import _cost_manager

	_cost_manager()
	doc = frappe.get_doc("Sales Order", order)
	from atelier.additions import by_machine
	context = roll_rates()
	saved = []
	for line, row in zip(doc.items, rows):
		options = row.get("rollQuote")
		if not options:
			continue
		plan = actual_plan(line)
		if not plan or not plan["input"].get("studio"):
			frappe.throw("راجع المونتاج قبل الحفظ")
		if not one_size(plan["input"]) or roll_gap(plan["input"]["item_code"], context):
			continue  # a missing price must not hold the order back: its cost is worked out later from the stock issue
		result = studio_price(plan, dict(billed=billed_pieces(plan, line), cut=bool(options.get("cut")) and not by_machine(row), speed=options.get("speed",14)), context)
		saved.append(dict(row=line.name, material=line.get("atelier_material"), signature=hashlib.sha256(line.atelier_montage.encode()).hexdigest(), result=result))
	if saved:
		_store_archive(_key("rollquote",order), saved)


def frozen_rolls(order):
	from atelier.calculator import _archive_rows
	return {r["row"]:r for r in _archive_rows(_key("rollquote",order))}
