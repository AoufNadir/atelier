"""Cost calculator: price a job before the order exists.

Materials come from the service recipe at their stock valuation; the person adds machine,
labour or subcontracting lines. Waste applies to material lines only, exactly like the card's
Cost Estimate, so a calculation turned into an order shows the same cost on the card.
Suggested price = unit cost / (1 - margin), margin taken on the selling price.
"""

import base64
import json
import zlib
import re
import uuid

import frappe
from frappe import _
from frappe.utils import add_days, cint, flt, now_datetime, nowdate

from atelier import api
from atelier.stock_cost import sale_rates, stock_rates

MARGINS_KEY = "atelier_calc_margins"
SAVED_KEY = "atelier_calcs"
MARGIN_DEFAULTS = {"Individual": 40, "Company": 30}
AREA = re.compile(r"(²|m2|sq|متر مربع)", re.I)


def _manager():
	from atelier.simple import _cost_manager

	_cost_manager()


def margins():
	m = dict(MARGIN_DEFAULTS)
	try:
		m.update(json.loads(frappe.db.get_default(MARGINS_KEY) or "{}"))
	except ValueError:
		pass
	return m


def _summary(row):
	return {**{k: row[k] for k in ("id", "title", "at", "by")}, "revision": row.get("revision", 1)}


def _listed(row):
	return {**_summary(row), "service": row.get("data",{}).get("item_code"), "qty": row.get("data",{}).get("qty"), "versions": [_summary(v) for v in row.get("history", [])]}


def _versioned(row, previous):
	if not previous:
		return {**row, "revision": 1, "history": []}
	last = {**_summary(previous), "data": previous["data"]}
	return {**row, "revision": last["revision"] + 1, "history": [last, *previous.get("history", [])[:8]]}


def _archive_parent(key):
	return "atelier:archive:" + key


def _archive_rows(key, lock=False):
	# Fetch every part in one consistent read. Only the legacy calculator used a global key.
	suffix = " for update" if lock else ""
	parts = frappe.db.sql("select defkey, defvalue from tabDefaultValue where parent=%s order by defkey" + suffix,
		(_archive_parent(key),))
	if not parts:
		if key != SAVED_KEY:
			return []
		old = frappe.db.sql("select defvalue from tabDefaultValue where parent='__default' and defkey=%s" + suffix, (key,))
		return json.loads(old[0][0]) if old else []
	raw = base64.b64decode("".join(value for _, value in parts), validate=True)
	return json.loads(zlib.decompress(raw))


def archive_batch(keys):
	"""Same wire format as _archive_rows, without one query per report row."""
	parents = {_archive_parent(k):k for k in keys}
	if not parents:
		return {}
	buffers = {}
	for parent,part in frappe.db.sql("select parent,defvalue from tabDefaultValue where parent in %s order by parent,defkey", (list(parents),)):
		buffers.setdefault(parents[parent], []).append(part)
	return {k:json.loads(zlib.decompress(base64.b64decode("".join(parts),validate=True))) for k,parts in buffers.items()}


def _store_archive(key, rows):
	raw = json.dumps(rows, ensure_ascii=False, separators=(",", ":" )).encode()
	encoded = base64.b64encode(zlib.compress(raw)).decode("ascii")
	parent = _archive_parent(key)
	old = {k for k, in frappe.db.sql("select defkey from tabDefaultValue where parent=%s for update", (parent,))}
	for index in range(0, len(encoded), 48000):
		part = f"part{index:010d}"
		frappe.db.set_default(part, encoded[index:index+48000], parent=parent)
		old.discard(part)
	for part in old:
		frappe.db.set_default(part, None, parent=parent)


def _locked_calcs(key=SAVED_KEY):
	# This row exists even when two operators save for the first time.
	frappe.db.sql("select name from tabDocType where name='Cost Estimate' for update")
	return _archive_rows(key, lock=True)


def _check_revision(saved, key, revision):
	previous = next((c for c in saved if c["id"] == key), None)
	if not previous or str(previous.get("revision", 1)) != str(revision):
		frappe.throw(_("تغيّر التقدير أو حُذف. افتح أحدث إصدار قبل المتابعة."))
	return previous


def _saved():
	try:
		return _archive_rows(SAVED_KEY)
	except (ValueError, zlib.error):
		frappe.throw(_("تعذرت قراءة الحسابات المحفوظة. راجع البيانات قبل الحفظ."))


@frappe.whitelist()
def calc_data():
	_manager()
	from atelier.simple import custom_list, material_cost_types

	services = frappe.get_all("Item", filters={"disabled": 0, "is_sales_item": 1, "is_stock_item": 0, "name": ["!=", "SRV-GENERAL"]},
		fields=["item_code", "item_name", "stock_uom", "atelier_recipe"], order_by="item_name asc", limit=500)
	for s in services:
		s.recipe = json.loads(s.pop("atelier_recipe") or "[]")
		s.area = 1 if AREA.search(s.stock_uom or "") else 0
	api._with_prices(services)
	from atelier.materials import material_badge
	materials = frappe.get_all("Item", filters={"disabled": 0, "is_stock_item": 1}, fields=["item_code", "item_name", "stock_uom", "atelier_packs"],
		order_by="item_name asc", limit=500)
	rates = sale_rates(api._company(), [m.item_code for m in materials])
	read_date = nowdate()
	for m in materials:
		m.cfg = material_badge(m.pop("atelier_packs", None))
		m.rate = rates.get(m.item_code)
		m.stock_date = read_date if m.rate else None
	types = custom_list("cost_types")
	mat = material_cost_types()
	from atelier.costing import place_rates

	return {
		"places": place_rates(),
		"services": services, "materials": materials,
		"cost_types": [{"value": t["value"], "label": t["label"], "material": 1 if t["value"] in mat else 0} for t in types],
		"margins": margins(), "saved": [_listed(c) for c in _saved()],
		"can_price": api._can("Item Price", "write"),
	}


@frappe.whitelist(methods=["POST"])
def save_margins(data):
	_manager()
	d = frappe.parse_json(data) or {}
	m = {k: max(0, min(90, flt(d.get(k, MARGIN_DEFAULTS[k])))) for k in MARGIN_DEFAULTS}
	frappe.db.set_default(MARGINS_KEY, json.dumps(m))
	if d.get("Floor") not in (None, ""):
		from atelier.decision import save_floor
		save_floor(d["Floor"])
	return m


def _clean(data):
	d = frappe.parse_json(data) or {}
	from atelier.montage import _options

	if d.get("estimate_qty") and flt(d.get("estimate_qty")) != flt(d.get("qty")):
		frappe.throw(_("أعد حساب تقدير الكمية الجديدة."))
	if flt(d.get("qty", 1)) <= 0 or min(flt(d.get("width")), flt(d.get("height"))) < 0:
		frappe.throw(_("راجع الكمية والمقاس"))
	lines = []
	for l in d.get("lines") or []:
		text = (l.get("description") or "").strip()[:140]
		if not text:
			continue
		rate = l.get("rate")
		if rate not in ("", None):
			from atelier.pricing_math import amount
			try:
				if amount(rate) < 0:
					raise ValueError
			except (ArithmeticError, ValueError):
				frappe.throw(_("راجع ثمن البند"))
		if not flt(rate) and l.get("source") in ("stock","recipe") and not (l.get("manual_rate") or l.get("edited")):
			rate = None
		line = {"cost_type": l.get("cost_type") or "Autre", "description": text, "item": l.get("item") or None,
			"qty": flt(l.get("qty")), "rate": None if rate in (None, "") else flt(rate), "source": (l.get("source") or "")[:40]}
		if line["source"] in ("stock", "recipe"):
			line["uom"] = str(l.get("uom") or "")[:40]
			if l.get("edited") or l.get("manual_rate"):
				line["manual_rate"] = True
			if line["source"] == "recipe" and l.get("per") is not None:
				line["per"] = flt(l["per"])
		if line["source"] == "place":
			# وقت ماكينة: الكمية بالساعات والثمن ثمن الساعة كما كان وقت الحساب
			line["place"] = str(l.get("place") or "")[:40]
			line["min"] = flt(l.get("min"))
		if line["source"] == "montage":
			plan = _options((l.get("montage") or {}).get("input"))
			if (plan["width_mm"] != round(flt(d.get("width")) * 1000, 3)
				or plan["height_mm"] != round(flt(d.get("height")) * 1000, 3)
				or plan["qty"] != flt(d.get("qty")) or plan["item_code"] != line["item"]):
				frappe.throw(_("أعد حساب المونتاج بعد تغيير المقاس أو الكمية."))
			line.update(montage={"input": plan}, purchase_date=l.get("purchase_date"), uom="م²")
		lines.append(line)
	return {
		"estimate_qty": flt(d.get("estimate_qty")) or None,
		"client": "Company" if d.get("client") == "Company" else "Individual",
		"item_code": d.get("item_code") or None, "title": (d.get("title") or "").strip()[:140],
		"qty": flt(d.get("qty", 1)), "width": flt(d.get("width")), "height": flt(d.get("height")),
		"waste_percent": max(0, min(100, flt(d.get("waste_percent")))), "lines": lines,
		"margins": {k: max(0, min(90, flt((d.get("margins") or {}).get(k, v)))) for k, v in margins().items()},
	}


@frappe.whitelist(methods=["POST"])
def pricing_preview(data, bid=None):
	"""Read only. The caller may inspect a saved version or the calculator draft."""
	_manager()
	from atelier.pricing_math import calculation, summary
	from atelier.simple import material_cost_types

	raw = frappe.parse_json(data)
	if not isinstance(raw, dict) or not isinstance(raw.get("lines"), list) or len(raw["lines"]) > 250:
		frappe.throw(_("راجع بنود التكلفة"))
	calc = _clean(raw)
	uom = frappe.db.get_value("Item", calc["item_code"], "stock_uom") if calc["item_code"] else ""
	try:
		total, units, missing, operations = calculation(calc, bool(AREA.search(uom or "")), material_cost_types())
		if not total or missing:
			return {"missing": missing or ["التكلفة"], "partial": float(total)}
		result = summary(total, units, calc["margins"], bid if bid not in (None, "") else None)
		return dict(result, materialsOnly=not operations, uom=uom or "قطعة")
	except (ArithmeticError, ValueError, TypeError):
		frappe.throw(_("راجع الكمية والمقاس وثمن العرض"))


def _match_stock(lines):
	"""Record a match at save time, never trust a client-provided valuation."""
	rows = [l for l in lines if l["source"] in ("stock", "recipe") and l.get("item")]
	if not rows:
		return
	rates = sale_rates(api._company(), [l["item"] for l in rows])
	for line in rows:
		rate = rates.get(line["item"])
		if rate and rate == line["rate"]:
			line.pop("manual_rate", None)
			line["stock_rate"] = rate
			line["stock_date"] = nowdate()


@frappe.whitelist(methods=["POST"])
def save_calc(data, id=None, revision=None):
	"""Keep a calculation to reopen later (the latest 50)."""
	_manager()
	calc = _clean(data)
	if not calc["title"]:
		frappe.throw(_("اكتب اسمًا للحساب"))
	from atelier.montage import _purchase_cost

	_match_stock(calc["lines"])
	for line in calc["lines"]:
		if line["source"] != "montage" or line["qty"] <= 0:
			continue
		price = _purchase_cost({"input": line["montage"]["input"], "consumed_m2": line["qty"]}, api._company())
		if price and price["date"] == line["purchase_date"] and price["rate"] == line["rate"]:
			line["matched_purchase"] = price["source"]
	saved = _locked_calcs()
	previous = _check_revision(saved, id, revision) if id else None
	rows = [c for c in saved if c["id"] != id]
	row = {"id": id or uuid.uuid4().hex[:10], "title": calc["title"], "at": str(now_datetime())[:16],
		"by": frappe.utils.get_fullname(frappe.session.user), "data": calc}
	row = _versioned(row, previous)
	rows = ([row] + rows)[:50]
	_store_archive(SAVED_KEY, rows)
	return {**_listed(row), "data": calc}


@frappe.whitelist()
def get_calc(id, revision=None):
	_manager()
	for c in _saved():
		if c["id"] == id:
			for version in [c, *c.get("history", [])]:
				if revision is None or str(version.get("revision", 1)) == str(revision):
					return {**_summary(version), "data": version["data"]}
	frappe.throw(_("الحساب غير موجود"))


@frappe.whitelist(methods=["POST"])
def delete_calc(id, revision=None):
	_manager()
	saved = _locked_calcs()
	_check_revision(saved, id, revision)
	_store_archive(SAVED_KEY, [c for c in saved if c["id"] != id])
	return True


def _card_line(l):
	"""Machine time goes to the card as one amount: hours rounded to three decimals would change it."""
	line = {"cost_type": l["cost_type"], "description": l["description"], "qty": l["qty"] or 1,
		"rate": l["rate"], "source": l["source"]}
	if l["source"] == "place":
		line.update(description="%s · %g دقيقة" % (l["description"], l["min"]), qty=1,
			rate=flt(flt(l["qty"]) * flt(l["rate"]), 2))
	return line


@frappe.whitelist(methods=["POST"])
def calc_order(data, customer=None, rate=None, column=None):
	"""Turn the calculation into a card: one order line at the chosen price, and the cost on the card."""
	_manager()
	from atelier.simple import _cash_customer, quick_order, save_card_cost

	calc = _clean(data)
	if not calc["item_code"] and not calc["title"]:
		frappe.throw(_("اختر الخدمة"))
	if not calc["lines"] or any(not (line["rate"] is not None and line["rate"] >= 0 and line["qty"] > 0) for line in calc["lines"]):
		frappe.throw(_("أكمل كميات وأسعار بنود التكلفة قبل إنشاء الطلب."))
	service_uom = frappe.db.get_value("Item", calc["item_code"], "stock_uom") if calc["item_code"] else None
	area = bool(AREA.search(service_uom or ""))
	from atelier.pricing_math import calculation
	from atelier.simple import material_cost_types
	try:
		units = calculation(calc, area, material_cost_types())[1]
		units = float(units)
	except (ArithmeticError, ValueError):
		frappe.throw(_("أكمل الكمية والمقاس قبل إنشاء الطلب."))
	text = calc["title"]
	if area and calc["width"] and calc["height"]:
		text = "%s — %s قطعة %g×%g م" % (text or frappe.db.get_value("Item", calc["item_code"], "item_name"), cint(calc["qty"]), calc["width"], calc["height"])
	line = {"item_code": calc["item_code"], "text": text, "qty": units, "rate": None if rate in (None, "") else flt(rate)}
	montage = next((l for l in calc["lines"] if l["source"] == "montage"), None)
	if montage and area:
		from atelier.simple import units as selling_units

		unit = next((u for u in selling_units() if u["calc"] == "area" and u.get("scale") != "cm"), None)
		if unit:
			line.update(unit=unit["name"], width=calc["width"], height=calc["height"], pieces=calc["qty"],
				material=montage["item"], montage=montage["montage"]["input"])
	res = quick_order(json.dumps({
		"customer": customer or _cash_customer(), "column": column or None,
		"lines": [line],
		"delivery_date": add_days(nowdate(), 3),
	}, ensure_ascii=False))
	so = res["sales_order"]
	if calc["lines"]:
		save_card_cost(so, json.dumps({"qty": units, "waste_percent": calc["waste_percent"],
			"lines": [_card_line(l) for l in calc["lines"]]}, ensure_ascii=False))
	return so


def overhead():
	value = frappe.db.get_default("atelier_overhead:" + api._company())
	return flt(value) if value not in (None, "") else None


@frappe.whitelist(methods=["POST"])
def save_overhead(value):
	_manager()
	rate = api._amount(value)
	if not 0 <= rate <= 1000:
		frappe.throw(_("راجع نسبة التشغيل."))
	frappe.db.set_default("atelier_overhead:" + api._company(), str(round(rate, 2)))
	return overhead()


@frappe.whitelist()
def overhead_history():
	"""Suggest only. Match unallocated workshop expenses to project stock issues."""
	from frappe.utils import add_months, get_first_day

	_manager()
	api._require("GL Entry")
	end = get_first_day(nowdate())
	start = add_months(end, -3)
	company = api._company()
	expenses = flt(frappe.db.sql("""
		select sum(g.debit-g.credit) from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.posting_date>=%s and g.posting_date<%s and g.is_cancelled=0
		and ifnull(g.project,'')='' and g.voucher_type not in ('Stock Entry','Period Closing Voucher')
		and a.root_type='Expense' and a.account_number in ('6148','6073','6152','6263','63111')
	""", (company, start, end))[0][0])
	base = flt(frappe.db.sql("""
		select sum(d.amount) from `tabStock Entry` e join `tabStock Entry Detail` d on d.parent=e.name
		where e.company=%s and e.posting_date>=%s and e.posting_date<%s and e.docstatus=1
		and e.stock_entry_type='Material Issue' and ifnull(e.project,'')!=''
		and exists(select 1 from `tabSales Order` o where o.project=e.project and o.docstatus=1)
	""", (company, start, end))[0][0])
	return {"start": start, "end": add_days(end, -1), "expenses": expenses, "base": base,
		"rate": round(100 * expenses / base, 2) if expenses > 0 and base > 0 else None}


@frappe.whitelist(methods=["POST"])
def study_roll(data):
	"""Simulate only. The selected roll is always read in the current workshop."""
	_manager()
	from atelier import materials, montage, study

	d = frappe.parse_json(data)
	if not isinstance(d, dict):
		frappe.throw(_("راجع بيانات الدراسة"))
	code = d.get("item")
	if not isinstance(code, str) or not code:
		frappe.throw(_("اختر خامة الرولو"))
	item = frappe.db.get_value("Item", {"name": code, "disabled": 0, "is_stock_item": 1},
		["stock_uom", "atelier_packs", "item_name"], as_dict=True)
	if not item or item.stock_uom not in ("م²", "m²", "m2", "sq m"):
		frappe.throw(_("تحتاج الدراسة إلى خامة بالمتر المربع"))
	cfg = materials.material_cfg(item.atelier_packs)
	if cfg["width"] <= 0:
		frappe.throw(_("عرض اللفّة غير مسجّل"))
	d["roll"] = round(cfg["width"] * 1000, 3)
	company = api._company()
	store = materials.store_for(company)
	if not store:
		frappe.throw(_("حدّد مخزن الورشة"))
	balance = frappe.db.get_value("Bin", {"warehouse": store, "item_code": code},
		["actual_qty", "reserved_qty", "valuation_rate"], as_dict=True) or {}
	on_hand = flt(balance.get("actual_qty"))
	available = max(0, on_hand - max(0, flt(balance.get("reserved_qty"))))
	source = d.get("source")
	ref = {}
	net, quantity = None, 1
	try:
		if source == "purchase":
			p = montage._purchase(code, company)
			if p and p.rate > 0 and p.stock_uom == item.stock_uom:
				net, quantity = p.base_net_amount, p.stock_qty
				ref = {"invoice": p.invoice, "line": p.invoice_line, "date": str(p.posting_date)}
		elif source == "stock":
			net = stock_rates(company, [code]).get(code)
		elif source == "manual":
			net = study.number(d, "manual", optional=True)
		else:
			raise ValueError("اختر مصدر التكلفة")
		result = study.simulate(d, net, quantity)
	except (ValueError, ArithmeticError) as exc:
		frappe.throw(_(str(exc)) if isinstance(exc, ValueError) else _("راجع دقة الأرقام"))
	order = d.get("order")
	if order:
		if not isinstance(order, str) or len(order) > 140:
			frappe.throw(_("رقم الطلب غير صالح"))
		doc = frappe.get_doc("Sales Order", order.strip())
		doc.check_permission("read")
		if doc.company != company or doc.docstatus != 1 or not doc.project:
			frappe.throw(_("اختر طلبًا معتمدًا مرتبطًا بمشروع الورشة"))
		if frappe.db.count("Sales Order", {"project": doc.project, "docstatus": 1}) != 1:
			frappe.throw(_("المشروع يضم عدة طلبات ولا يمكن عزل استهلاك هذا الطلب"))
		actual = frappe.db.sql("""select -sum(l.actual_qty), -sum(l.stock_value_difference)
			from `tabStock Ledger Entry` l join `tabStock Entry` e on e.name=l.voucher_no
			where l.voucher_type='Stock Entry' and l.company=%s and l.warehouse=%s and l.item_code=%s
			and l.is_cancelled=0 and e.docstatus=1 and e.project=%s and e.company=%s
			and e.stock_entry_type='Material Issue' and ifnull(e.atelier_printer_test,0)=0
			and ifnull(e.atelier_issue_reason,'') in ('','production')""",
			(company, store, code, doc.project, company))[0]
		result["actual"] = study.variance(result, *actual)
	active = materials.open_roll_length(cfg, on_hand)
	return {**result, "item_name": item.item_name, "roll": d["roll"], "available": available,
		"active": active, "source": source, "reference": ref, "read_date": nowdate(),
		"rate": float(net) / float(quantity) if net else None}


@frappe.whitelist(methods=["POST"])
def study_text(text, online=0):
	_manager()
	from atelier.study_text import classify_cut, extract

	if not isinstance(text, str) or len(text) > 1500:
		frappe.throw(_("النص طويل جدًا"))
	result = extract(text)
	from atelier.study_settings import credentials
	config = credentials()
	result["configured"] = bool(config.get("key") and config.get("model"))
	if cint(online) and result["configured"]:
		try:
			result["suggestion"] = classify_cut(text, config["key"], config["model"])
		except Exception:
			result["suggestion"] = None
	return result


@frappe.whitelist(methods=["POST"])
def study_dimensions(content, dpi=None):
	_manager()
	from atelier.study_files import dimensions

	try:
		if not isinstance(content, str) or len(content) > 7000000:
			raise ValueError
		return dimensions(base64.b64decode(content, validate=True), dpi)
	except Exception:
		frappe.throw(_("تعذرت قراءة المقاس. تحقّق من الملف وأبعاده ودقة الطباعة."))


def _study_key():
	import hashlib

	company = api._company()
	if not company:
		frappe.throw(_("حدّد الشركة"))
	return "atelier_study_" + hashlib.sha256(company.encode()).hexdigest()[:24]


@frappe.whitelist()
def roll_versions(key=None, revision=None):
	_manager()
	rows = _archive_rows(_study_key())
	if not key:
		return [_listed(r) for r in rows]
	for row in rows:
		if row["id"] == key:
			for v in [row, *row.get("history", [])]:
				if str(v["revision"]) == str(revision):
					return {**_summary(v), "data": v["data"]}
	frappe.throw(_("الإصدار غير موجود"))


@frappe.whitelist(methods=["POST"])
def save_roll_version(data, title, key=None, revision=None):
	_manager()
	if not isinstance(title, str) or not title.strip() or len(title) > 120:
		frappe.throw(_("أدخل اسم الدراسة"))
	d = frappe.parse_json(data)
	if not isinstance(d, dict) or len(json.dumps(d)) > 5000:
		frappe.throw(_("راجع بيانات الدراسة"))
	fields = set(("item source manual product qty width height cols rows gap extra side rotate short mixed cut "
		"printer_width cutter_width max_feed speed printer_hour cutter_hour cut_minutes ink setup hours labour "
		"overhead allocate monthly monthly_hours price basis target order laminate film eyelets eyelet_rate printer cutter "
		"quality speed4 speed6 speed8 ink_mode bottle_ml bottle_price rip_ml ink_extra ink_density density_profile "
		"payroll salary productive_hours workers").split())
	d = {k: v for k, v in d.items() if k in fields and isinstance(v, (str, int, float, bool))}
	report = study_roll(d)
	name = _study_key()
	rows = _locked_calcs(name)
	previous = _check_revision(rows, key, revision) if key else None
	record = _versioned({"id": key or uuid.uuid4().hex, "title": title.strip(), "at":str(now_datetime())[:16],
		"by": frappe.utils.get_fullname(frappe.session.user), "data": {"input": d, "report": report}}, previous)
	rows = [record] + [row for row in rows if row["id"] != key]
	_store_archive(name, rows[:50])
	return {**_listed(record), "report": report}
