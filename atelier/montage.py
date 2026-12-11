"""One-roll layouts for a wide-format print line."""

import json
import math

import frappe
from frappe import _
from frappe.utils import flt

from atelier import api, materials, simple

DEFAULT_EDGE_CM = 2
DEFAULT_LEAD_CM = 3


def _job(unit, width, height, pieces, options):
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
	store = materials.store_for(company)
	if not store or not frappe.db.has_column("Item", "atelier_family"):
		return {}
	rows = frappe.db.sql("""select i.name, i.item_name, i.atelier_packs, b.actual_qty, b.reserved_qty, b.valuation_rate
		from `tabItem` i left join `tabBin` b on b.item_code=i.name and b.warehouse=%s
		where i.disabled=0 and i.is_stock_item=1 and i.atelier_family='roll' and i.stock_uom='م²'
		order by i.item_name, i.name""", store, as_dict=True)
	return {r.name: r for r in rows}


def _candidate(row, job, can_cost=False):
	cfg = materials.material_cfg(row.atelier_packs)
	width, length = cfg["width"], cfg["length"]
	if not all(math.isfinite(x) and x > 0 for x in (width, length)):
		return None
	plan = layout(job, width)
	if not plan or plan["length"] > length:
		return None
	available = max(0, flt(row.actual_qty) - max(0, flt(row.reserved_qty)))
	# The stock ledger stores m². Treat open stock as an estimate, capped by the size of a single roll.
	continuous = min(length, available / width)
	can_fit = plan["length"] <= continuous + 1e-8 and plan["need"] <= available + 1e-8
	cost = round(plan["draw"] * flt(row.valuation_rate), 2) if can_cost and flt(row.valuation_rate) > 0 else None
	w, h, n, options = job
	return {**plan, "item_code": row.name, "item_name": row.item_name, "roll_width": width, "roll_length": length,
		"printable_width": round(width - 2 * options["edge"] / 100, 8),
		"piece_width": w, "piece_height": h, "pieces": n, "options": options,
		"available": round(available, 4), "continuous": round(continuous, 3), "can_fit": can_fit, "cost": cost}


@frappe.whitelist()
def suggest_roll_montage(material, unit, width, height, pieces, options=None, grade=None, service=None):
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
	can_cost = simple.app_role() == "manager" and api._can("GL Entry")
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
	api._require("Bin")
	grades = {}
	for roll in _rolls(api._company()).values():
		grade = materials.material_cfg(roll.atelier_packs)["print_grade"]
		if grade:
			grades.setdefault(grade.casefold(), grade)
	return sorted(grades.values(), key=str.casefold)


def saved(raw):
	return json.loads(raw) if raw else None


def for_line(line, options):
	"""Validate against current material geometry. Store the plan without live inventory or costs."""
	job = _job(line.get("atelier_unit"), line.get("atelier_width"), line.get("atelier_height"), line.get("atelier_pieces"), options)
	row = _rolls(api._company()).get(line.get("atelier_material"))
	plan = _candidate(row, job) if row else None
	if not plan or ("roll_width" in options and flt(options["roll_width"]) != plan["roll_width"]):
		frappe.throw(_("تعذّر تطبيق المونتاج على اللفّة المحددة. أعد حسابه."))
	for key in ("available", "continuous", "can_fit", "cost"):
		plan.pop(key)
	return json.dumps(plan, ensure_ascii=False)
