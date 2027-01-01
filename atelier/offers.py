"""Independent Quotations created from the order editor."""
import json
import math
from collections import defaultdict
from shutil import which
from types import SimpleNamespace

import frappe
from frappe import _
from frappe.utils import add_days, flt, getdate, nowdate

from atelier import additions, api, calculator, ink, materials, montage, montage_saved, simple, studio
from atelier.labour import supplier_of

KIND = "devis"


def _sales():
	if simple.is_worker() or not frappe.has_permission("Quotation", "read"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)


def _offer(name, *, write=False):
	_sales()
	if write:
		frappe.db.sql("select name from `tabQuotation` where name=%s for update", name)
	doc = frappe.get_doc("Quotation", name)
	doc.check_permission("write" if write else "read")
	if doc.company != api._company() or not doc.atelier_offer or doc.atelier_kind != KIND:
		frappe.throw(_("عرض السعر غير متاح"))
	return doc


def _check_edit(doc, modified):
	if doc.docstatus or doc.atelier_order:
		frappe.throw(_("هذا العرض مرتبط ببون أو مقفل."))
	if str(doc.modified) != str(modified):
		frappe.throw(_("تغيّر عرض السعر منذ فتحه. أغلقه وافتحه مجددًا."))


def _cost_access():
	return simple.cost_admin() and api._can("GL Entry")


def _state(doc):
	record = json.loads(doc.atelier_offer)
	cost = json.loads(doc.atelier_offer_cost or "{}").get("current", {}) if _cost_access() else {}
	return {"name": doc.name, "modified": str(doc.modified), "order": doc.atelier_order,
		"editable": doc.docstatus == 0 and not doc.atelier_order and doc.has_permission("write"),
		"can_delete": doc.docstatus == 0 and doc.has_permission("delete"),
		"can_undo": bool(record.get("previous")), "valid_till": str(doc.valid_till),
		"customer": {"name": doc.party_name, "customer_name": doc.customer_name,
			"customer_type": frappe.db.get_value("Customer", doc.party_name, "customer_type"), "price_kind": api._price_kind(doc.party_name)},
		"subject": doc.atelier_subject, "description": doc.atelier_description, "delivery": flt(record.get("delivery")),
		"lines": [{**{k: v for k, v in row.items() if k != "pay" or _cost_access()}, "montage": montage.public_plan(row.get("montage"))} for row in record["lines"]], "grand_total": doc.grand_total,
		**cost}


@frappe.whitelist()
def sales_offers():
	_sales()
	return frappe.get_list("Quotation", filters={"company": api._company(), "atelier_kind": KIND,
		"atelier_offer": ["is", "set"], "docstatus": ["<", 2]},
		fields=["name", "customer_name", "atelier_subject", "atelier_order", "valid_till", "grand_total"],
		order_by="modified desc", limit_page_length=100)


@frappe.whitelist()
def get_sales_offer(name):
	return _state(_offer(name))


def _copy_lines(rows, cooked):
	return [{
		"text": line["description"] or frappe.db.get_value("Item", line["item_code"], "item_name"),
		"item_code": line["item_code"], "qty": flt(raw["qty"]), "rate": line["rate"],
		"unit": line.get("atelier_unit"), "width": line.get("atelier_width"), "height": line.get("atelier_height"),
		"length": line.get("atelier_length"), "pieces": line.get("atelier_pieces"), "category": line.get("atelier_category"),
		"stock_role": line.get("atelier_stock_role"), "material": line.get("atelier_material"), "per": line.get("atelier_per_sheet"),
		"way": line.get("atelier_way"), "additions": additions.for_window(line), "delivery": additions.is_delivery(line),
		**({"service": raw["service"], "outside": bool(raw.get("outside")), "supplier": supplier_of(raw)} if raw.get("service") in simple.UNIT_KINDS else {}),
		**({"pay": raw["pay"]} if raw.get("pay") and (raw.get("outside") or raw.get("service") == "other") else {}),
		**({"minutes": api._amount(raw["minutes"])} if raw.get("service") == "design" and not raw.get("outside") and raw.get("minutes") else {}),
		"montage": montage.actual_plan(line) or montage.saved(line.get("atelier_montage")),
	} for raw, line in zip(rows, cooked, strict=True)]


def _supplier_costs(rows, old, *, trusted):
	"""What the supplier takes is entered by who sees costs. For anyone else the recorded amount stays with its line."""
	if trusted:
		for r in rows:
			if api._amount(r.get("pay"), optional=True) < 0:
				frappe.throw(_("تكلفة المورد لا تكون سالبة."))
		return [{**r, "pay": api._amount(r.get("pay"), optional=True)} for r in rows]
	kept = {}
	for r in old:
		if r.get("pay"):
			kept.setdefault((r.get("text"), r.get("supplier") or ""), []).append(r["pay"])
	out = []
	for r in rows:
		found = kept.get(((r.get("text") or "").strip(), supplier_of(r)))
		out.append({**r, "pay": found.pop(0) if found and (r.get("outside") or r.get("service") == "other") else 0})
	return out


def _options(rows):
	return [{**row, "montage": p["input"] if "input" in p else {**p["options"], "roll_width": p["roll_width"]}}
		if (p := row.get("montage")) else row for row in rows]


def _taxes(doc):
	return [{k: row.get(k) for k in ("charge_type", "account_head", "description", "rate", "included_in_print_rate")} for row in doc.taxes]


def _write_offer(doc, data, *, previous=None, restoring=False):
	prior_cost = json.loads(doc.atelier_offer_cost or "{}")
	rows = [r for r in data.get("lines") or [] if r.get("item_code") or (r.get("text") or "").strip()]
	if not rows or len(rows) > 100:
		frappe.throw(_("أضف من بند واحد إلى 100 بند."))
	for row in rows:
		if api._amount(row.get("qty")) <= 0 or api._amount(row.get("rate")) < 0:
			frappe.throw(_("تحقّق من الكمية وسعر البيع في كل بند."))
		if (not row.get("stock_role") and not row.get("montage") and row.get("material")
				and materials._cfg_family(row["material"]) == "roll"
				and not (flt(row.get("length")) > 0 and any(
					u["name"] == row.get("unit") and u["calc"] == "count" for u in simple.units()))):
			frappe.throw(_("اعتمد مونتاج اللفّة في البند «{0}».").format(row.get("text")))
	old_plans = [r.get("montage") for r in (previous or {}).get("lines", [])]
	rows = [{**r, "montage": montage.restore_private_rate(r.get("montage"), old_plans)} for r in rows]
	rows = _supplier_costs(rows, (previous or {}).get("lines", []), trusted=restoring or _cost_access())
	cooked = simple._order_lines({"lines": rows})
	if sum(r["qty"] * r["rate"] for r in cooked) <= 0:
		frappe.throw(_("حدّد سعر البيع قبل حفظ العرض."))
	customer = data.get("customer")
	if not customer:
		customer = api._new_customer(data.get("new_customer") or {})
	party = frappe.get_doc("Customer", customer)
	party.check_permission("read")
	doc.party_name = party.name
	doc.selling_price_list = api._price_list(api._price_kind(party.name))
	doc.atelier_subject = (data.get("subject") or "").strip()[:120] or simple._order_subject(cooked)
	doc.atelier_description = (data.get("description") or "").strip()[:5000]
	doc.set("items", [])
	for line in cooked:
		doc.append("items", {k: line[k] for k in ("item_code", "qty", "rate", "description", "atelier_unit", "atelier_size", "atelier_additions") if k in line})
	doc.taxes_and_charges = None
	doc.set("taxes", [])
	if restoring:
		doc.valid_till = data["valid_till"]
		doc.taxes_and_charges = data.get("taxes_and_charges")
		doc.set("taxes", data["taxes"])
	else:
		if getdate(doc.valid_till) < getdate(nowdate()):
			doc.valid_till = add_days(nowdate(), max(1, int(simple.doc_settings().get("quote_days") or 15)))
		simple.apply_tva(doc, customer=party.name)
	doc.atelier_offer = montage.dumps({"lines": _copy_lines(rows, cooked), "delivery": max(0, api._amount(data.get("delivery"), optional=True)), "previous": previous})
	doc.save()
	prior = prior_cost.get("current", {})
	cost = {}
	for key in ("extra", "margin"):
		value = data.get(key) if _cost_access() or restoring else prior.get(key)
		cost[key] = None if value in (None, "") else api._amount(value)
	if cost["extra"] is not None and cost["extra"] < 0:
		frappe.throw(_("التكاليف الإضافية يجب أن تكون موجبة أو صفرًا."))
	if cost["margin"] is not None and not 0 <= cost["margin"] < 100:
		frappe.throw(_("أدخل هامش ربح من صفر إلى أقل من 100%."))
	doc.db_set("atelier_offer_cost", json.dumps({"current": cost, "previous": prior}), update_modified=False)
	if data.get("proofs"):
		from atelier.layout_library import initial
		initial("Quotation",doc.name,data["proofs"])
	montage_saved.sync_offer(doc)
	return _state(doc)


def _previous(doc):
	return {"customer": doc.party_name, "subject": doc.atelier_subject, "description": doc.atelier_description,
		"valid_till": str(doc.valid_till), "taxes_and_charges": doc.taxes_and_charges, "taxes": _taxes(doc),
		"lines": json.loads(doc.atelier_offer)["lines"], "delivery": json.loads(doc.atelier_offer).get("delivery")}


@frappe.whitelist(methods=["POST"])
def save_sales_offer(data, name=None, modified=None):
	_sales()
	data = frappe.parse_json(data)
	if name:
		doc = _offer(name, write=True)
		_check_edit(doc, modified)
		return _write_offer(doc, data, previous=_previous(doc))
	days = max(1, int(simple.doc_settings().get("quote_days") or 15))
	doc = frappe.get_doc({"doctype": "Quotation", "quotation_to": "Customer", "company": api._company(),
		"order_type": "Sales", "atelier_kind": KIND, "transaction_date": nowdate(), "valid_till": add_days(nowdate(), days)})
	return _write_offer(doc, data)


@frappe.whitelist(methods=["POST"])
def undo_sales_offer(name, modified):
	doc = _offer(name, write=True)
	_check_edit(doc, modified)
	previous = json.loads(doc.atelier_offer).get("previous")
	if not previous:
		frappe.throw(_("لا توجد نسخة سابقة لهذا العرض."))
	previous["lines"] = _options(previous["lines"])
	previous.update(json.loads(doc.atelier_offer_cost or "{}").get("previous") or {})
	return _write_offer(doc, previous, previous=_previous(doc), restoring=True)


@frappe.whitelist(methods=["POST"])
def delete_sales_offer(name, modified):
	doc = _offer(name, write=True)
	_check_edit(doc, modified)
	montage_saved.forget("Quotation", doc.name)
	doc.delete()


def _consumption(rows, rolls, *, availability=False, checked=False):
	"""Return confirmed amounts, along with lines that lack an input for costing."""
	if not checked:
		simple._check_finishes(rows)
	required, missing, production_costs = defaultdict(float), [], []
	store = materials.store_for(api._company())
	sheets = materials._sheets(store)
	normalized, planned = [], {}
	models = history = None
	for index, row in enumerate(rows):
		qty = api._amount(row.get("qty"))
		if qty <= 0:
			frappe.throw(_("تحقّق من كمية كل بند."))
		if row.get("stock_role"):
			simple._stock_line(row, qty)
			required[row["material"]] += qty
			continue
		line = frappe._dict({"name": str(index), "item_code": row.get("item_code") or simple.GENERAL_ITEM, "qty": qty, **simple._measure(row, qty)})
		if row.get("montage") is not None:
			options = row["montage"]
			if isinstance(options, dict) and options.get("studio"):
				line.atelier_material = row.get("material")
				plan = studio.plan(options, api._company())
				if not studio.fits_line(plan, line):
					frappe.throw(_("تغيّرت بيانات البند. أعد اعتماد المونتاج."))
				planned[line.name] = plan
				if plan.get("supplier_fee") is not None:
					production_costs.append({"name": _("طباعة عند مورد") + " · " + (row.get("text") or ""),
						"qty": 1, "uom": "", "amount": plan["supplier_fee"]})
				elif plan.get("execution") and not availability:
					if models is None:
						models = ink.rates(api._company())
					amount = ink.estimate(plan, models)
					production_costs.append({"name": _("الحبر التقديري") + " · " + (row.get("text") or ""),
						"qty": ink.printed_area(plan), "uom": "م²", "amount": amount, "ink": True})
				for material in plan["stock"]:
					if not availability and plan["kind"] in ("digital", "offset") and (plan.get("execution") or {}).get("mode") == "inside":
						if history is None:
							history = materials._cycle_allowances()
						code = material["item_code"]
						if h := history.get(code):
							last = montage._purchase(code, api._company())
							rate = flt(last.rate) if last and flt(last.rate)>0 else flt(frappe.db.get_value("Bin", {"warehouse": store, "item_code": code}, "valuation_rate"))
							production_costs.append({"name": _("فرق الجرد التقديري") + " · " + (row.get("text") or ""),
								"qty": h["percent"], "uom": "%", "amount": round(round(material["need"] * rate, 2) * h["percent"] / 100, 2) if rate > 0 else None})
					required[material["item_code"]] += material["need"] if availability else material.get("draw", material["need"])
				normalized.append(line)
				continue
			roll = rolls.get(row.get("material"))
			if isinstance(options, dict) and "item_code" in options:
				line.atelier_material = row.get("material")
				stored = montage.order_plan(options, line)
				plan = montage.stock_amounts(montage.read_plan(stored)) if stored else None
				cfg = materials.material_cfg(roll.atelier_packs) if roll else {}
				fits = plan and roll and (
					not cfg.get("length") or plan["length"] <= cfg["length"])
				if availability and fits:
					available = max(0, flt(roll.actual_qty) - max(0, flt(roll.reserved_qty)))
					fits = plan["need"] <= available + 1e-8
			else:
				job = montage._job(row.get("unit"), row.get("width"), row.get("height"), row.get("pieces"), options)
				plan = montage._candidate(roll, job) if roll else None
				fits = plan and options.get("roll_width", plan["roll_width"]) == plan["roll_width"] and (
					not availability or plan["can_fit"])
			if not fits:
				frappe.throw(_("راجع مونتاج «{0}» واختر لفّة تكفي للطباعة.").format(row.get("text")))
			planned[line.name] = plan
			required[plan["item_code"]] += plan["need" if availability else "draw"]
		if line.get("atelier_length") and line.get("atelier_width") and not row.get("montage"):
			feed = materials.piece_feed(row["material"], line.atelier_width / 1000, line.atelier_length)
			planned[line.name] = feed
			required[row["material"]] += feed["need"]
		recipe = materials._recipe(line.item_code) if line.item_code else []
		sheet = sheets.get(row.get("material"))
		if sheet and line.name not in planned and not any(c["item_code"] == row["material"] for c in recipe):
			per = max(1, api._amount(row.get("per"), optional=True)) if sheet["paper"] else 1
			required[row["material"]] += math.ceil(round(line.qty / per * (1 + sheet["waste"] / 100), 6))
		if not (line.name in planned or sheet or recipe):
			missing.append(row.get("text"))
		normalized.append(line)
	for code, qty in materials._needed(SimpleNamespace(items=normalized), planned).items():
		if frappe.db.get_value("UOM", frappe.db.get_value("Item", code, "stock_uom"), "must_be_whole_number"):
			qty = math.ceil(round(qty, 6))
		required[code] += qty
	return store, required, missing, production_costs


@frappe.whitelist(methods=["POST"])
def sales_offer_cost(lines, customer_type=None):
	return line_costs(lines, customer_type)


def _estimated_roll(row, catalog, context):
	"""Cost of an area line from its roll alone, before any montage: pieces side by side, or in strips when wider than the roll."""
	code = row.get("material")
	if code not in catalog or row.get("montage") or row.get("outside") or row.get("stock_role") or materials._recipe(row.get("item_code") or simple.GENERAL_ITEM):
		return None
	unit = next((u for u in simple.units() if u["name"] == row.get("unit")), None)
	width = materials.material_cfg(catalog[code].atelier_packs)["width"] * 1000
	if not unit or unit["calc"] != "area" or width <= 0:
		return None
	scale = 10 if unit.get("scale") == "cm" else 1000
	w, h, qty = flt(row.get("width")) * scale, flt(row.get("height")) * scale, math.ceil(flt(row.get("pieces") or row.get("qty")))
	machine = montage._machine(api._company())
	edge = machine.get("margins") or {}
	side = max(flt(edge.get("left", 20)), flt(edge.get("right", 20)))
	usable = width - 2 * side
	if w <= 0 or h <= 0 or qty <= 0 or usable <= 0 or width > machine["width_mm"]:
		return None
	ways = []
	for across, feed in ((w, h), (h, w)):
		strips = math.ceil(round(across / usable, 6))
		plan = montage._layout({"width_mm": across / strips, "height_mm": feed, "qty": qty * strips, "gap_mm": 0, "rotation": "fixed",
			"side_mm": side, "lead_mm": flt(edge.get("top", 30)), "trail_mm": flt(edge.get("bottom", 0))}, width, machine["width_mm"])
		ways.append((plan["consumed_m2"], strips))
	area, strips = min(ways)
	from atelier.pricing_followup import price_roll, roll_gap
	from atelier.pricing_math import amount
	from atelier.studio_production import roll_draw
	if gap := roll_gap(code, context):
		return {"gap": gap}
	area = roll_draw(area, width, {"start": 0, "end": 0, "percent": 0, **(machine.get("loss") or {})})["draw"]
	options = row.get("rollQuote") or {}
	return {**price_roll(code, qty, qty, 1, amount(area), amount(0), {"speed": options.get("speed", 14), "company": context["company"]}, context, round(w * h * qty / 1e6, 6)),
		"estimate": {"name": catalog[code].item_name, "area": round(area, 3), "strips": strips, "roll": round(width / 10, 1)}, "need": area}


def line_costs(lines, customer_type=None, estimate=False):
	if not _cost_access():
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	rows = frappe.parse_json(lines) or []
	from atelier.pricing_followup import billed_pieces, one_size, roll_gap, roll_rates, studio_price
	from atelier.studio_production import plate_cost
	rolls, gaps, other, context, roll_needs = {}, {}, [], None, defaultdict(float)
	catalog = None
	for index, row in enumerate(rows):
		raw = row.get("montage")
		if isinstance(raw, dict) and raw.get("studio") and raw.get("kind") == "roll" and row.get("rollQuote"):
			plan = studio.plan(raw, api._company())
			if plan["execution"]["mode"] == "inside":
				line = frappe._dict({"qty": api._amount(row.get("qty")), **simple._measure(row, row["qty"])})
				line.atelier_material = row.get("material")
				if not studio.fits_line(plan, line):
					frappe.throw(_("راجع مقاس البند والكمية قبل التسعير"))
				context = context or roll_rates()
				gap = roll_gap(plan["input"]["item_code"], context) if one_size(plan["input"]) else dict(
					item=None, text=_("للتسعير المستقل، افصل المقاسات المختلفة في بنود"))
				if gap:
					gaps[str(index)] = gap
					other.append(row)
					continue
				options = row["rollQuote"]
				for material in plan["stock"]:
					roll_needs[material["item_code"]] += material["need"]
				rolls[str(index)] = studio_price(plan, dict(billed=billed_pieces(plan, line),company=customer_type=="Company",
					cut=bool(options.get("cut")) and not additions.by_machine(row),speed=options.get("speed",14)), context)
				continue
		if estimate and row.get("material"):
			catalog = catalog or montage._rolls(api._company())
			if row["material"] in catalog:
				context = context or roll_rates()
				guess = _estimated_roll(row, catalog, {**context, "company": customer_type == "Company"})
				if guess and "gap" in guess:
					gaps[str(index)] = guess["gap"]
				elif guess:
					roll_needs[row["material"]] += guess.pop("need")
					rolls[str(index)] = guess
					continue
		other.append(row)
	simple._check_finishes(rows)
	catalog = catalog or montage._rolls(api._company())
	store, required, missing, production_costs = _consumption(other, catalog, checked=True)
	costs = []
	for code, qty in required.items():
		item = frappe.db.get_value("Item", code, ["item_name", "stock_uom", "disabled", "last_purchase_rate"], as_dict=True)
		is_studio = any(isinstance(r.get("montage"), dict) and r["montage"].get("studio") and (
			r["montage"].get("item_code") == code or r["montage"].get("cover_code") == code) for r in rows)
		purchase = montage._purchase(code, api._company()) if is_studio else None
		rate = (flt(purchase.rate) if purchase else 0) if is_studio else (
			flt(frappe.db.get_value("Bin", {"item_code": code, "warehouse": store}, "valuation_rate")) if item and not item.disabled else 0)
		valuation = False
		if rate <= 0 and is_studio and item and not item.disabled:  # entered by a stock count: no invoice, but a value
			rate = flt(frappe.db.get_value("Bin", {"item_code": code, "warehouse": store}, "valuation_rate"))
			valuation = rate > 0
		costs.append({"item_code": code, "valuation": valuation, "unit_cost": rate or None, "name": item.item_name if item else code, "qty": qty, "uom": item.stock_uom if item else "",
			"amount": round(qty * rate, 2) if rate > 0 else None,
			"purchase_date": str(purchase.posting_date) if purchase and not valuation else None,
			"last_purchase": flt(item.last_purchase_rate) if item and item.last_purchase_rate and flt(item.last_purchase_rate, 2) != flt(rate, 2) else None})
	pending = any(r.get("ink") and r["amount"] is None for r in production_costs)
	setups = []
	for row in rows:
		plan = row.get("montage")
		run = (plan.get("execution") or {}) if isinstance(plan, dict) else {}
		if run.get("mode") == "inside" and (plan.get("kind") == "offset" or "loss" in plan and run.get("tech") == "offset"):
			if "loss" in plan:
				setups.append((plate_cost(plan, api._company()) or {}).get("cost"))
			else:
				setups.append((materials.offset_profile(api._company(), plan["execution"]["press"]) or {}).get("total"))
	suggestion = flt(sum(setups), 2) if setups and None not in setups else None
	from atelier.labour import rates
	individual, breakdown = {}, {}
	known = {r["item_code"]: r for r in costs}
	for idx,row in enumerate(rows):
		if str(idx) in rolls:
			continue
		if len(other)==1:
			need, absent, services = required,missing,production_costs
		else:
			_store,need,absent,services = _consumption([row],catalog,checked=True)
		unit = {r["item_code"]:r["unit_cost"] for r in costs}
		valid = not absent and all(unit.get(k) for k in need) and all(r["amount"] is not None for r in services)
		breakdown[str(idx)] = [*({**known[k], "qty": v, "amount": round(unit[k]*v, 2) if unit[k] else None} for k, v in need.items() if k in known), *services]
		individual[str(idx)] = round(sum(unit[k]*v for k,v in need.items())+sum(r["amount"] for r in services),2) if valid else None
	gaps = {k: v for k, v in gaps.items() if individual.get(k) is None}  # priced from the purchase and the ink readings instead
	wage = rates()
	basis = "ثمن الساعة المعتمد في «التكاليف»" if wage.get("designApproved") else "تكلفة محددة يدويًا" if wage["manualHour"] else f'الأجر الشهري ÷ {wage["productiveHours"]:.6g} ساعة إنتاجية شهريًا'
	for code, qty in required.items():
		roll_needs[code] += qty
	added, goods = additions.quote(rows)
	for code, qty in goods.items():
		roll_needs[code] += qty
	return {"additions": added, "individual":individual, "breakdown": breakdown, "needs": dict(roll_needs), "hourly":wage["designRate"], "hourBasis":basis, "designParts":wage["parts"] if wage["detailed"] else [], "rolls": rolls, "gaps": gaps, "setup_suggestion": suggestion, "overhead": calculator.overhead(), "materials": [*costs, *(r for r in production_costs if r["amount"] is not None)], "ink_pending": pending, "missing": missing, "margin": calculator.margins().get(customer_type or "Individual", 40)}


@frappe.whitelist(methods=["POST"])
def convert_sales_offer(name, modified):
	doc = _offer(name, write=True)
	if doc.atelier_order:
		return doc.atelier_order
	_check_edit(doc, modified)
	if getdate(doc.valid_till) < getdate(nowdate()):
		frappe.throw(_("انتهت صلاحية العرض. احفظ عرضًا صالحًا قبل التحويل."))
	lines = _options(json.loads(doc.atelier_offer)["lines"])
	store, required, _missing, _costs = _consumption(lines, montage._rolls(api._company()), availability=True)
	for code, qty in required.items():
		bin_ = frappe.db.get_value("Bin", {"item_code": code, "warehouse": store}, ["actual_qty", "reserved_qty"], as_dict=True)
		available = (flt(bin_.actual_qty) - max(0, flt(bin_.reserved_qty))) if bin_ else 0
		item = frappe.db.get_value("Item", code, ["item_name", "stock_uom", "disabled"], as_dict=True)
		if not item or item.disabled:
			frappe.throw(_("الخامة «{0}» غير متاحة. اختر خامة أخرى قبل تحويل العرض.").format(item.item_name if item else code))
		if qty > available + 1e-8:
			frappe.throw(_("ينقص من «{0}» {1} {2} لتحويل العرض.").format(item.item_name, round(qty - max(0, available), 3), item.stock_uom))
	doc.submit()
	cfg = simple.get_config()
	column = next((c["id"] for c in cfg["columns"] if not c.get("deliver")), None)
	pays = [l.pop("pay", 0) for l in lines]
	for l in lines:
		l["designMinutes"] = l.pop("minutes", 0)
	frappe.flags.montage_offer = ("Quotation", doc.name)  # its saved montages follow the job into the order
	try:
		order = simple.quick_order({"customer": doc.party_name, "subject": doc.atelier_subject,
			"description": doc.atelier_description, "lines": lines, "column": column,
			"delivery": json.loads(doc.atelier_offer).get("delivery"),
			"status": [s["id"] for s in cfg["statuses"][:1]]})["sales_order"]
	finally:
		frappe.flags.montage_offer = None
	if any(pays):
		from atelier.labour import carry_pay
		carry_pay(order, pays)
	so = frappe.get_doc("Sales Order", order)
	if abs(so.grand_total - doc.grand_total) > 0.005 or abs(so.net_total - doc.net_total) > 0.005:
		frappe.throw(_("تغيّر الرسم أو مجموع البيع. راجع العرض واحفظه قبل التحويل."))
	from atelier.layout_library import carry
	carry(doc,order)
	doc.db_set("atelier_order", order)
	return order


@frappe.whitelist()
def view_sales_offer(name, download=0):
	from frappe.www.printview import get_print_format_doc, get_print_style, get_rendered_template
	from werkzeug.wrappers import Response

	doc = _offer(name)
	if doc.docstatus == 2:
		frappe.throw(_("هذا العرض ملغى."))
	fmt = get_print_format_doc("الورشة — عربي — Quotation", doc.meta)
	html = get_rendered_template(doc, fmt, meta=doc.meta, no_letterhead=True, settings={"allow_print_for_draft": 1})
	page = '<!doctype html><html dir="rtl"><head><meta charset="utf-8"><style>' + get_print_style(print_format=fmt) + "</style></head><body>" + html + "</body></html>"
	if int(download):
		if which("wkhtmltopdf"):
			from frappe.utils.pdf import get_pdf

			content = get_pdf(page, {"disable-javascript": None})
		else:
			from weasyprint import HTML

			content = HTML(string=page, base_url=frappe.utils.get_url()).write_pdf()

		frappe.local.response.update(type="pdf", filecontent=content, filename=f"{doc.name}.pdf")
		return
	return Response(page, content_type="text/html; charset=utf-8", headers={"Cache-Control": "private, no-store"})
