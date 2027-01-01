"""Roll imposition in millimetres. A plan describes consumption without posting stock."""

import json
import math

import frappe
from frappe import _
from frappe.utils import flt

from atelier.material_units import material_cost, roll_area

MACHINE_KEY = "atelier_montage_machine:"
DEFAULT_MACHINE = {"name": "طابعة اللفّات", "width_mm": 1800}


def _company():
	from atelier import api
	from atelier.purchase_requests import staff

	if not staff():
		frappe.throw(_("المونتاج مخصّص لحسابات الفريق."), frappe.PermissionError)
	company = api._company()
	if not company:
		frappe.throw(_("اختر الشركة أولًا."))
	return company


def _machine(company):
	return frappe.parse_json(frappe.db.get_default(MACHINE_KEY + company) or "{}") or DEFAULT_MACHINE.copy()


def _number(value, label, minimum, maximum, *, integer=False):
	try:
		number = float(value)
	except (TypeError, ValueError, OverflowError):
		number = math.nan
	if not minimum <= number <= maximum or (integer and not number.is_integer()):
		frappe.throw(_("راجع قيمة «{0}».").format(_(label)))
	return int(number) if integer else round(number, 3)


@frappe.whitelist()
def montage_data():
	from atelier import materials

	from atelier import studio, studio_production

	company = _company()
	rolls = materials._rolls(materials.store_for(company))
	media = studio.catalog(company)
	cost = can_view_cost()
	if cost:
		paid = last_rates(company, media)
		from atelier.stock_cost import stock_rates
		# entered by a stock count, with no purchase invoice: its value in the store is its price
		for code, rate in {**stock_rates(company, [c for c in media if c not in paid]), **paid}.items():
			media[code]["rate"] = rate
	from atelier.simple import app_role

	presses = studio_production.presses(company)
	# what a set of plates costs on each offset press, and the stock items that can be plates
	plates = {p["id"]: materials.offset_profile(company, p["id"]) for p in presses if p["kind"] == "offset"} if cost else {}
	plate_items = [r for r in frappe.get_all("Item", filters={"atelier_family": "count", "disabled": 0, "is_stock_item": 1},
		fields=["item_code", "item_name"], order_by="item_name") if r.item_code not in media] if cost and app_role() == "manager" else []
	return {"plates": plates, "plate_items": plate_items, "cost": cost, "machine": _machine(company), "rates": studio_production.rate_templates(company), "presses": presses, "media": list(media.values()),
		"hidden": studio.hidden_media(company, media), "rolls": sorted(
		(r for r in rolls.values() if r["width"] > 0), key=lambda r: (r["item_name"], r["width"]))}


@frappe.whitelist(methods=["POST"])
def save_montage_machine(name=None, width_mm=None):
	from atelier.simple import _manager_only

	company = _company()
	_manager_only()
	name = (name or "").strip()[:80]
	if not name:
		frappe.throw(_("أدخل اسم الماكينة."))
	machine = {**_machine(company), "name": name, "width_mm": _number(width_mm, "عرض الماكينة", 1, 10000)}
	frappe.db.set_default(MACHINE_KEY + company, json.dumps(machine, ensure_ascii=False))
	return machine


def _options(raw):
	if not isinstance(raw, dict) or not isinstance(raw.get("item_code"), str) or not raw["item_code"]:
		frappe.throw(_("اختر لفّة من المخزون."))
	rotation = raw.get("rotation") or "auto"
	if rotation not in ("auto", "fixed", "rotated"):
		frappe.throw(_("اختر اتجاهًا صالحًا للقطعة."))
	return {"item_code": raw["item_code"], "rotation": rotation,
		"width_mm": _number(raw.get("width_mm"), "عرض القطعة", 0.001, 100000),
		"height_mm": _number(raw.get("height_mm"), "ارتفاع القطعة", 0.001, 100000),
		"qty": _number(raw.get("qty"), "عدد القطع", 1, 1_000_000, integer=True),
		**{key: _number(raw.get(key) or 0, label, 0, 1000) for key, label in (
			("side_mm", "الهامش الجانبي"), ("lead_mm", "هامش البداية"),
			("trail_mm", "هامش النهاية"), ("gap_mm", "التباعد"))}}


def _rows(orientations, qty, gap):
	"""Find the shortest combination of horizontal rows, including mixed orientations."""
	first, *other = orientations
	if not other:
		return [(first, math.ceil(qty / first["capacity"]))]
	second = other[0]
	best = None
	# Equal-capacity blocks can always be replaced by the cheaper orientation.
	a, b = first["capacity"], second["capacity"]
	g = math.gcd(a, b)
	x, y = b // g, a // g
	prefer_first = (round(x * (first["height_mm"] + gap), 6), x, 0) <= (
		round(y * (second["height_mm"] + gap), 6), y, y)
	limit = min(y - 1, (qty + b - 1) // b) if prefer_first else min(x - 1, (qty + a - 1) // a)
	for k in range(limit + 1):
		if prefer_first:
			turned, straight = k, max(0, (qty - k * b + a - 1) // a)
		else:
			straight, turned = k, max(0, (qty - k * a + b - 1) // b)
		length = straight * (first["height_mm"] + gap) + turned * (second["height_mm"] + gap)
		score = (round(length, 6), straight + turned, turned)
		if best is None or score < best:
			best = score
			choice = [(first, straight), (second, turned)]
	return [(row, count) for row, count in choice if count]


def _layout(form, roll_width, machine_width):
	if roll_width > machine_width:
		frappe.throw(_("عرض هذه اللفّة يتجاوز الحد الأقصى للماكينة."))
	w, h, gap = form["width_mm"], form["height_mm"], form["gap_mm"]
	usable = round(roll_width - 2 * form["side_mm"], 3)
	orientations = []
	for rotation, across, feed in (("fixed", w, h), ("rotated", h, w)):
		if form["rotation"] not in ("auto", rotation) or across > usable:
			continue
		capacity = min(form["qty"], math.floor(round((usable + gap) / (across + gap), 9)))
		orientations.append({"width_mm": across, "height_mm": feed, "capacity": capacity, "rotation": rotation})
	if not orientations:
		frappe.throw(_("القطعة لا تدخل في عرض اللفّة بعد الهوامش. غيّر اللفّة أو اتجاه القطعة."))
	bands = _rows(orientations, form["qty"], gap)
	# Sort partial rows last by filling each band up to its capacity.
	length = sum((row["height_mm"] + gap) * count for row, count in bands) - gap + form["lead_mm"] + form["trail_mm"]
	printed = w * h * form["qty"] / 1_000_000
	consumed = float(roll_area(roll_width, length))
	return {"input": form, "roll_width_mm": roll_width, "length_mm": round(length, 3),
		"usable_width_mm": usable, "printed_m2": round(printed, 9), "consumed_m2": round(consumed, 9),
		"waste_m2": round(max(0, consumed - printed), 9),
		"waste_percent": round(100 * max(0, consumed - printed) / consumed, 2),
		"bands": [{**row, "count": count} for row, count in bands]}


def _plan(form, company):
	from atelier import materials

	rolls = materials._rolls(materials.store_for(company), form["item_code"])
	roll = rolls.get(form["item_code"])
	if not roll or not roll["width"]:
		frappe.throw(_("اختر لفّة نشطة لها عرض محدد في المخزون."))
	machine = _machine(company)
	return {**_layout(form, round(1000 * roll["width"], 3), machine["width_mm"]),
		"item_name": roll["item_name"], "machine": machine}, roll


def _purchase(item_code, company):
	from atelier import materials

	rows = frappe.db.sql("""select pi.posting_date, pi.name invoice, pii.name invoice_line,
			pii.base_net_amount, pii.stock_qty, pii.stock_uom,
			pii.base_net_amount / nullif(pii.stock_qty, 0) as rate
		from `tabPurchase Invoice Item` pii join `tabPurchase Invoice` pi on pi.name=pii.parent
		where pii.item_code=%s and pi.company=%s and pii.warehouse=%s and pi.docstatus=1
			and pi.update_stock=1 and pi.is_return=0 and pii.stock_qty>0
		order by pi.posting_date desc, pi.posting_time desc, pi.creation desc, pii.idx desc limit 1""",
		(item_code, company, materials.store_for(company)), as_dict=True)
	return rows[0] if rows and rows[0].rate is not None else None


def last_rates(company, codes):
	"""Last purchase price per stock unit: the rule of `_purchase`, for the whole catalogue in one query."""
	from atelier import materials

	if not codes:
		return {}
	rows = frappe.db.sql("""select item_code, rate from (
			select pii.item_code, pii.base_net_amount / pii.stock_qty as rate, row_number() over (partition by pii.item_code
				order by pi.posting_date desc, pi.posting_time desc, pi.creation desc, pii.idx desc) as n
			from `tabPurchase Invoice Item` pii join `tabPurchase Invoice` pi on pi.name=pii.parent
			where pii.item_code in %(codes)s and pi.company=%(company)s and pii.warehouse=%(store)s and pi.docstatus=1
				and pi.update_stock=1 and pi.is_return=0 and pii.stock_qty>0) r
		where n=1 and rate is not null""", {"codes": tuple(codes), "company": company, "store": materials.store_for(company)})
	return {code: flt(rate) for code, rate in rows}


def can_view_cost():
	from atelier import api
	from atelier.simple import cost_admin

	return cost_admin() and api._can("GL Entry")


def _purchase_cost(plan, company):
	purchase = _purchase(plan["input"]["item_code"], company)

	if not purchase or purchase.stock_uom not in ("م²", "m²", "m2", "sq m") or purchase.rate <= 0:
		return None
	return {
		"date": str(purchase.posting_date), "rate": flt(purchase.rate),
		"cost": float(material_cost(purchase.base_net_amount, purchase.stock_qty, plan["consumed_m2"])),
		"source": {"invoice": purchase.invoice, "line": purchase.invoice_line,
			"stock_uom": purchase.stock_uom, "net": str(purchase.base_net_amount),
			"stock_qty": str(purchase.stock_qty)},
	}


@frappe.whitelist()
def calculate_montage(data, pricing=None):
	company = _company()
	raw = frappe.parse_json(data)
	if isinstance(raw, dict) and raw.get("studio"):
		from atelier import studio

		plan = studio.plan(raw, company)
		if can_view_cost():
			plan["prices"] = studio.purchase(plan, company)
			plan["plate_cost"] = studio.studio_production.plate_cost(plan["input"], company)
		if pricing and can_view_cost():
			from atelier.pricing_followup import studio_price
			return {"plan":public_plan(plan), "pricing":studio_price(plan,frappe.parse_json(pricing))}
		return {"plan": public_plan(plan)}
	form = _options(raw)
	plan, roll = _plan(form, company)
	result = {"plan": plan, "available_m2": roll["on_hand"], "roll_length_m": roll["length"]}
	if can_view_cost():
		result["purchase"] = _purchase_cost(plan, company)
	return result


def read_plan(value):
	try:
		data = frappe.parse_json(value) if value else None
	except (TypeError, ValueError):
		return None
	return data if isinstance(data, dict) and isinstance(data.get("input"), dict) else None


def public_plan(plan, can_price=None):
	if not plan or (can_price if can_price is not None else can_view_cost()):
		return plan
	plan = {k:v for k,v in plan.items() if k not in ("purchase","prices","supplier_fee","plate_cost")}
	if (plan.get("execution") or {}).get("mode") != "outside":
		return plan
	execution = {k: v for k, v in plan["execution"].items() if k != "rate"}
	raw = {**plan["input"], "execution": {k: v for k, v in plan["input"]["execution"].items() if k != "rate"}}
	return {**plan, "input": raw, "execution": execution, "supplier_fee": None}


def restore_private_rate(raw, previous):
	if not isinstance(raw, dict) or not isinstance(raw.get("execution"), dict):
		return raw
	info = raw["execution"]
	if info.get("mode") != "outside" or info.get("rate") is not None:
		return raw
	for old in previous:
		if old and public_plan(old, False).get("input") == raw:
			return old["input"]
	return raw


def _fits_line(form, line):
	from atelier.simple import units

	unit = next((u for u in units() if u["name"] == line.get("atelier_unit") and u["calc"] == "area"), None)
	if not unit:
		return False
	scale = 10 if unit.get("scale") == "cm" else 1000
	return (line.get("atelier_material") == form["item_code"]
		and flt(line.get("atelier_pieces")) == form["qty"]
		and round(flt(line.get("atelier_width")) * scale, 3) == form["width_mm"]
		and round(flt(line.get("atelier_height")) * scale, 3) == form["height_mm"])


def dumps(value):
	"""JSON for a text field. A design named with a tag must not make Frappe clean the whole text as if it were HTML."""
	return json.dumps(value, ensure_ascii=False).replace("<", "\\u003c")


def order_plan(raw, line, previous=None, company=None):
	"""Keep an unchanged plan as saved, and calculate a new one from validated inputs."""
	if isinstance(raw, dict) and raw.get("studio"):
		from atelier import studio

		old = read_plan(previous)
		raw = restore_private_rate(raw, [old])
		if old and old["input"] == raw and studio.fits_line(old, line):
			return previous
		plan = studio.plan(raw, company or _company())
		execution = plan.get("execution") or {}
		if execution.get("mode") == "inside" and (plan["kind"] == "offset" or "loss" in raw and execution["tech"] == "offset"):
			from atelier.materials import offset_profile
			profile = offset_profile(company or _company(), execution["press"])
			if profile and profile["item"] and profile["plates"]:
				sets = studio.studio_production.job_sets(raw) if "loss" in raw or "forms" in raw else 1
				plan["plate_stock"] = {"code": profile["item"], "qty": profile["plates"] * sets}
		if not studio.fits_line(plan, line):
			frappe.throw(_("تغيّرت بيانات البند. أعد اعتماد المونتاج."))
		return dumps(plan)
	form = _options(raw)
	if not _fits_line(form, line):
		return None
	saved = read_plan(previous)
	if saved and saved["input"] == form:
		return previous
	company = company or _company()
	plan, _roll = _plan(form, company)
	return dumps(plan)


def actual_plan(line):
	plan = read_plan(line.get("atelier_montage"))
	if plan and plan["input"].get("studio"):
		from atelier import studio

		return plan if studio.fits_line(plan, line) else None
	return plan if plan and _fits_line(plan["input"], line) else None


def stock_amounts(plan):
	"""Express a full-page plan in the units used by the stock issue and offer forms."""
	area = plan["consumed_m2"]
	return {"item_code": plan["input"]["item_code"], "item_name": plan["item_name"],
		"roll_width": plan["roll_width_mm"] / 1000, "length": plan["length_mm"] / 1000,
		"need": math.ceil(round(area * 1000, 8)) / 1000, "draw": area}


def visible_plan(line, company, can_price):
	plan = actual_plan(line)
	if plan and plan["input"].get("studio") and plan["kind"] != "booklet" and "cut_m" not in plan:  # approved before it was measured
		from atelier.montage_files import cut_metres

		plan["cut_m"] = cut_metres(plan["input"])
	if plan and can_price:
		if plan["input"].get("studio"):
			from atelier import studio

			plan["prices"] = studio.purchase(plan, company)
			plan["plate_cost"] = studio.studio_production.plate_cost(plan["input"], company, (plan.get("plate_stock") or {}).get("qty"))
		else:
			plan["purchase"] = _purchase_cost(plan, company)
	return public_plan(plan, can_price)


DEFAULT_EDGE_CM = 2
DEFAULT_LEAD_CM = 3


def _job(unit, width, height, pieces, options):
	from atelier import api, simple

	spec = next((u for u in simple.units() if u["name"] == unit and u["calc"] == "area"), None)
	scale = 0.01 if spec and spec.get("scale") == "cm" else 1
	w, h, n = api._amount(width) * scale, api._amount(height) * scale, api._amount(pieces)
	if not spec or not (1e-6 <= w <= 10000 and 1e-6 <= h <= 10000 and 1 <= n <= 1_000_000) or n != int(n):
		frappe.throw(_("أدخل عرضًا وارتفاعًا صالحين وعدد قطع صحيحًا."))
	if not isinstance(options, dict):
		frappe.throw(_("خيارات المونتاج غير صالحة."))
	margins = {k: api._amount(options.get(k, default), optional=True) for k, default in
		(("edge", DEFAULT_EDGE_CM), ("gap", 0), ("lead", DEFAULT_LEAD_CM), ("tail", 0))}
	if any(not math.isfinite(x) or not 0 <= x <= 1000 for x in margins.values()):
		frappe.throw(_("أدخل الهوامش بالسنتيمتر بين صفر و1000."))
	return round(w, 8), round(h, 8), int(n), {**margins, "rotate": options.get("rotate", True) is True}


def layout(job, roll_width):
	"""Compare straight rows in each permitted orientation. Edge applies on both sides."""
	w, h, n, options = job
	edge, gap, lead, tail = (options[k] / 100 for k in ("edge", "gap", "lead", "tail"))
	usable = roll_width - 2 * edge
	choices = []
	for across, along, rotated in [(w, h, False), *([(h, w, True)] if options["rotate"] and w != h else [])]:
		per = min(n, math.floor((usable + gap + 1e-9) / (across + gap)))
		if per < 1:
			continue
		rows = (n + per - 1) // per
		length = round(lead + rows * along + (rows - 1) * gap + tail, 8)
		area = round(roll_width * length, 8)
		choices.append({"across": across, "along": along, "rotated": rotated, "per": per, "rows": rows,
			"length": length, "draw": area, "need": math.ceil(round(area * 1000, 8)) / 1000,
			"printed": round(w * h * n, 8), "waste": max(0, round(area - w * h * n, 8))})
	return min(choices, key=lambda p: (p["length"], p["rows"], p["across"]), default=None)


def _rolls(company):
	from atelier import materials

	store = materials.store_for(company)
	if not store or not frappe.db.has_column("Item", "atelier_family"):
		return {}
	rows = frappe.db.sql("""select i.name, i.item_name, i.atelier_packs, b.actual_qty, b.reserved_qty, b.valuation_rate
		from `tabItem` i left join `tabBin` b on b.item_code=i.name and b.warehouse=%s
		where i.disabled=0 and i.is_stock_item=1 and i.atelier_family='roll' and i.stock_uom='م²'
		order by i.item_name, i.name""", store, as_dict=True)
	return {r.name: r for r in rows}


def _candidate(row, job, can_cost=False):
	from atelier import materials

	cfg = materials.material_cfg(row.atelier_packs)
	width, length = cfg["width"], cfg["length"]
	if not all(math.isfinite(x) and x > 0 for x in (width, length)):
		return None
	plan = layout(job, width)
	if not plan or plan["length"] > length:
		return None
	available = max(0, flt(row.actual_qty) - max(0, flt(row.reserved_qty)))
	active = materials.open_roll_length(cfg, flt(row.actual_qty))
	continuous = min(length if active is None or (not active and cfg["closed"]) else active, available / width)
	can_fit = plan["length"] <= continuous + 1e-8 and plan["need"] <= available + 1e-8
	cost = round(plan["draw"] * flt(row.valuation_rate), 2) if can_cost and flt(row.valuation_rate) > 0 else None
	w, h, n, options = job
	return {**plan, "item_code": row.name, "item_name": row.item_name, "roll_width": width, "roll_length": length,
		"printable_width": round(width - 2 * options["edge"] / 100, 8),
		"piece_width": w, "piece_height": h, "pieces": n, "options": options,
		"available": round(available, 4), "continuous": round(continuous, 3), "can_fit": can_fit, "cost": cost}


@frappe.whitelist()
def suggest_roll_montage(material, unit, width, height, pieces, options=None, grade=None, service=None):
	from atelier import api, materials

	api._require("Bin")
	job = _job(unit, width, height, pieces, frappe.parse_json(options) if options else {})
	rolls = _rolls(api._company())
	seed = rolls.get(material)
	if not seed and service and not grade and not material:
		recipe_rolls = [rolls[r["item_code"]] for r in materials._recipe(service) if r["item_code"] in rolls]
		if len(recipe_rolls) == 1:
			seed = recipe_rolls[0]
			material = seed.name
	if not seed and not grade:
		frappe.throw(_("اختر لفّة مفعّلة من المخزون."))
	group = materials.material_cfg(seed.atelier_packs)["print_grade"].casefold() if seed else str(grade).strip().casefold()
	can_cost = can_view_cost()
	candidates = []
	for code, row in rolls.items():
		if code == material or (group and group == materials.material_cfg(row.atelier_packs)["print_grade"].casefold()):
			if plan := _candidate(row, job, can_cost):
				candidates.append(plan)
	available = [p for p in candidates if p["can_fit"]]
	compare_cost = bool(available) and can_cost and all(p["cost"] is not None for p in available)
	available.sort(key=lambda p: (p["cost"] if compare_cost else p["draw"], p["waste"], p["item_code"] != material, p["item_name"]))
	return {"choices": available[:2], "basis": "cost" if compare_cost else "draw", "group": group != "",
		"has_fit": bool(candidates)}


@frappe.whitelist()
def roll_grades():
	from atelier import api, materials

	api._require("Bin")
	grades = {}
	for roll in _rolls(api._company()).values():
		grade = materials.material_cfg(roll.atelier_packs)["print_grade"]
		if grade:
			grades.setdefault(grade.casefold(), grade)
	return sorted(grades.values(), key=str.casefold)


def saved(raw):
	try:
		plan = frappe.parse_json(raw) if raw else None
	except (TypeError, ValueError):
		return None
	required = ("item_code", "options", "need", "roll_width", "length")
	return plan if isinstance(plan, dict) and all(key in plan for key in required) else None


def for_line(line, options, *, company=None):
	"""Validate against current material geometry. Store the plan without live inventory or costs."""
	from atelier import api

	job = _job(line.get("atelier_unit"), line.get("atelier_width"), line.get("atelier_height"), line.get("atelier_pieces"), options)
	row = _rolls(company or api._company()).get(line.get("atelier_material"))
	plan = _candidate(row, job) if row else None
	if not plan or ("roll_width" in options and flt(options["roll_width"]) != plan["roll_width"]):
		frappe.throw(_("تعذّر تطبيق المونتاج على اللفّة المحددة. أعد حسابه."))
	for key in ("available", "continuous", "can_fit", "cost"):
		plan.pop(key)
	return dumps(plan)
