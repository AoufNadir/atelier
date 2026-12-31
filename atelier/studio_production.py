"""Press capacities, stock candidates and subcontract estimates for the montage studio."""
import json
import math

import frappe
from frappe import _
from frappe.utils import cint, flt

from atelier import montage


def presses(company):
	rows = frappe.parse_json(frappe.db.get_default("atelier_presses:" + company) or "[]")
	return [{"id": "roll", "kind": "roll", **montage._machine(company)}, *rows]


GRIPS = ("long", "short")  # the edge of the sheet that the grippers hold


LOSS = {"sheets": "ورق الضبط", "percent": "نسبة التالف", "start": "ما يضيع أول السحب", "end": "ما يضيع آخر السحب"}


def clean_loss(raw, roll):
	"""What a job spends besides its printed media: make-ready sheets for each set of plates (for each paper on a digital
	press), a share of the run that comes out spoiled, and the length lost at both ends of a roll feed."""
	if not isinstance(raw, dict):
		frappe.throw(_("راجع أرقام الضبط والتالف."))
	return {k: montage._number(raw.get(k) or 0, LOSS[k], 0, {"percent": 100}.get(k, 10000), integer=k == "sheets")
		for k in (("percent", "start", "end") if roll else ("sheets", "percent"))}


def plate_sets(raw):
	"""How many times the press is made ready for one sheet: another set of plates for its other side."""
	if (raw.get("execution") or {}).get("tech", raw.get("kind")) != "offset":
		return 1
	state = raw.get("state") if isinstance(raw.get("state"), dict) else {}
	if state.get("method") in ("bascule", "double-pince"):
		return 1
	extra = state.get("raqmi") if isinstance(state.get("raqmi"), dict) else {}
	return 2 if raw.get("kind") == "booklet" or state.get("method") == "recto-verso" or extra.get("faces") == 2 else 1


def _one_back(raw):
	"""Cards of one size with one drawing on all their backs: every sheet is a part of the same grid, so one set of plates
	prints the back of them all."""
	state = raw.get("state") if isinstance(raw.get("state"), dict) else {}
	stickers, designs = state.get("stickers"), raw.get("designs")
	if (state.get("method") != "recto-verso" or not isinstance(stickers, list) or not isinstance(designs, list)
			or len(stickers) != len(designs) or not stickers):
		return False
	face = lambda x: isinstance(x, dict) and isinstance(x.get("back"), dict) and x["back"].get("h") and [x["back"].get(k) for k in ("h", "p", "fit", "box", "bl")]
	first = face(stickers[0])
	if not first or any(face(x) != first for x in stickers) or any(d[:2] != designs[0][:2] for d in designs):
		return False
	places = [{(round(p[1], 1), round(p[2], 1), p[7]) for p in f["pieces"]} for f in raw["forms"]]
	return set().union(*places) == max(places, key=len)


def job_sets(raw):
	"""The same for the whole job: each different sheet has its own plates, except a back that they all share."""
	if raw.get("kind") == "booklet":
		return plate_sets(raw) * math.ceil(raw["book"]["pageCount"] / 4)
	forms = len(raw.get("forms") or [1])
	return forms + 1 if forms > 1 and plate_sets(raw) == 2 and _one_back(raw) else plate_sets(raw) * forms


def plate_cost(raw, company, stocked=None):
	"""Plates and fixed make-ready of a job on our own offset press, at today's plate price. None: nothing is set for it.
	A plan made before losses were counted has no "loss", and keeps the figures it had."""
	from atelier.materials import offset_profile

	run = raw.get("execution") or {}
	if "loss" not in raw or run.get("mode") != "inside" or run.get("tech") != "offset":
		return None
	profile = offset_profile(company, run["press"])
	if not profile:
		return None
	sets = job_sets(raw)
	plates = profile["plates"] * sets if stocked is None else stocked
	rate = profile["rate"]
	return {"sets": sets, "plates": plates, "item": profile["item"], "rate": rate, "base": profile["base"],
		"cost": None if plates and rate is None else round(profile["base"] + plates * flt(rate), 2)}


def _defaults(kind, margins, pince, bar=None, grip=None, loss=None, strip=None):
	"""What a machine cannot print on. A job starts from these values; missing ones keep the studio's own."""
	out = {}
	if margins is not None:
		raw = frappe.parse_json(margins) or {}
		if not isinstance(raw, dict):
			frappe.throw(_("راجع هوامش الماكينة."))
		out["margins"] = {k: montage._number(raw.get(k) or 0, "هوامش الماكينة", 0, 1000) for k in ("top", "bottom", "right", "left")}
	if loss is not None:
		out["loss"] = clean_loss(frappe.parse_json(loss), kind == "roll")
	if kind == "roll" and strip is not None:  # unprinted width under this is header; from here on it is a strip worth keeping
		out["strip"] = montage._number(strip or 0, "حد الهيدر", 0, 10000)
	if kind == "offset":
		if pince is not None:
			out["pince"] = montage._number(pince or 0, "مسكة الورق", 0, 1000)
		if bar is not None:
			out["bar"] = montage._number(bar or 0, "شريط الألوان", 0, 1000)
		if grip is not None:
			if grip not in GRIPS:
				frappe.throw(_("اختر جهة المسكة."))
			out["grip"] = grip
	return out


def _set_main(company, press_id, main):
	"""One usual machine per technique."""
	rows = presses(company)
	kind = next(r["kind"] for r in rows if r["id"] == press_id)
	for row in rows:
		if row["id"] == press_id:
			row["main"] = 1 if cint(main) else 0
		elif cint(main) and row["kind"] == kind:
			row["main"] = 0
	_store(company, rows)


def _store(company, rows):
	roll, *others = rows
	frappe.db.set_default(montage.MACHINE_KEY + company,
		json.dumps({k: v for k, v in roll.items() if k not in ("id", "kind")}, ensure_ascii=False))
	frappe.db.set_default("atelier_presses:" + company, json.dumps(others, ensure_ascii=False))


@frappe.whitelist(methods=["POST"])
def save_studio_press(name, kind, width_mm, height_mm=None, press_id=None, margins=None, pince=None, main=None, bar=None, grip=None, loss=None, strip=None):
	from atelier.simple import _manager_only

	company = montage._company()
	_manager_only()
	if kind not in ("roll", "digital", "offset") or not str(name or "").strip():
		frappe.throw(_("اختر تقنية الطباعة وأدخل اسم الماكينة."))
	if press_id == "roll":
		if kind != "roll":
			frappe.throw(_("ماكينة اللفّات مخصّصة للرولو."))
		extra = _defaults(kind, margins, pince, loss=loss, strip=strip)
		montage.save_montage_machine(name, width_mm)
		if extra:
			roll, *others = presses(company)
			_store(company, [{**roll, **extra}, *others])
	else:
		rows = presses(company)[1:]
		old = next((r for r in rows if r["id"] == press_id), None) if press_id else {}
		if old is None:
			frappe.throw(_("الماكينة غير متوفرة."))
		row = {**old, **_defaults(kind, margins, pince, bar, grip, loss, strip), "id": press_id or frappe.generate_hash(length=12), "kind": kind, "name": name.strip()[:80],
			"width_mm": montage._number(width_mm, "عرض التغذية", 1, 10000)}
		if kind != "roll":
			row["height_mm"] = montage._number(height_mm, "طول الورقة", 1, 10000)
		rows = [row if r["id"] == row["id"] else r for r in rows] + ([] if old else [row])
		frappe.db.set_default("atelier_presses:" + company, json.dumps(rows, ensure_ascii=False))
		press_id = row["id"]
	if main is not None:
		_set_main(company, press_id, main)
	return presses(company)


def job_grip(raw):
	"""The gripped edge that a saved offset job names, or None for the machine's own."""
	state = raw.get("state")
	extra = state.get("raqmi") if isinstance(state, dict) else None
	return extra.get("grip") if isinstance(extra, dict) else None


def accepts(machine, width, height, grip=None):
	if machine["kind"] == "roll":
		return width <= machine["width_mm"]
	a, b = sorted((width, height))
	x, y = sorted((machine["width_mm"], machine["height_mm"]))
	if machine["kind"] == "offset" and grip in GRIPS and grip != machine.get("grip", "long"):
		return a <= y and b <= x  # the sheet enters by its other edge
	return a <= x and b <= y


def execution(raw, company):
	"""Legacy studio plans had no execution choice and retain their original interpretation."""
	info = raw.get("execution")
	if info is None:
		return None, None
	if not isinstance(info, dict):
		frappe.throw(_("اختر مكان التنفيذ."))
	mode, tech = info.get("mode"), info.get("tech")
	if tech not in ("roll", "digital", "offset") or (raw["kind"] != tech and not (raw["kind"] == "booklet" and tech != "roll")):
		frappe.throw(_("راجع تقنية الطباعة."))
	if mode == "inside":
		press = next((p for p in presses(company) if p["id"] == info.get("press") and p["kind"] == tech), None)
		if not press or not accepts(press, raw["sheet_width"], raw["sheet_height"], job_grip(raw)):
			frappe.throw(_("مقاس الخامة يتجاوز تغذية الماكينة المختارة."))
		return {"mode": mode, "tech": tech, "press": press["id"], "source": "stock"}, press
	if mode != "outside" or info.get("source") not in ("supplier", "stock"):
		frappe.throw(_("اختر مكان التنفيذ ومصدر الخامة."))
	supplier = info.get("supplier")
	if not supplier or not frappe.db.exists("Supplier", {"name": supplier, "disabled": 0}):
		frappe.throw(_("اختر المورد الذي سينفّذ الطباعة."))
	basis = info.get("basis")
	if basis not in ("job", "piece", "sheet", "area") or (basis == "sheet" and tech == "roll"):
		frappe.throw(_("اختر أساس تسعير المورد."))
	return {"mode": mode, "tech": tech, "source": info["source"], "supplier": supplier,
		"basis": basis, "rate": montage._number(info.get("rate"), "سعر المورد", 0.001, 1e12)}, {"name": supplier}


def sheet_draw(good, loss, sets=1):
	"""Sheets to take from stock: the run, what each set of plates spends to be made ready, and what is spoiled."""
	setup, spoil = int(loss["sheets"]) * sets, math.ceil(round(good * loss["percent"] / 100, 6))
	return {"need": good + setup + spoil, "loss": {"good": good, "setup": setup, "spoil": spoil}}


def roll_draw(area, width, loss):
	"""The same for a roll, in square metres."""
	setup, spoil = width * (loss["start"] + loss["end"]) / 1e6, area * loss["percent"] / 100
	return {"draw": round(area + setup + spoil, 9), "loss": {"good": round(area, 9), "setup": round(setup, 9), "spoil": round(spoil, 9)}}


def supplier_fee(info, quantity, sheets, area):
	units = {"job": 1, "piece": quantity, "sheet": sheets, "area": area}[info["basis"]]
	return round(info["rate"] * units, 2)


def _same_roll(a, b):
	"""Match only identical unclassified product names apart from roll dimensions."""
	import re

	if a["kind"] != "roll" or b["kind"] != "roll":
		return False
	if a["group"][1] != a["item_code"] or b["group"][1] != b["item_code"] or a["group"][2:] != b["group"][2:]:
		return False
	def label(item):
		name = item["item_name"].casefold()
		return re.sub(r"\s*\d+(?:[.,]\d+)?\s*m?\s*[*×x]\s*\d+(?:[.,]\d+)?\s*m?\s*$", "", name).strip()
	return bool(label(a)) and label(a) == label(b)


@frappe.whitelist()
def recommend_studio_media(
	item_code, press_id, width_mm, height_mm, qty, side_mm=0, lead_mm=0, trail_mm=0,
	gap_mm=0, pince_mm=12, rotation="auto", method="recto", gutter_mm=10, grip_mm=10, block_spec=None,
):
	from atelier import studio

	company = montage._company()
	media = studio.catalog(company)
	base = media.get(item_code)
	press = next((p for p in presses(company) if p["id"] == press_id), None)
	if not press:
		frappe.throw(_("اختر ماكينة للمقارنة."))
	short_grip = press["kind"] == "offset" and press.get("grip") == "short"
	if item_code and not base:
		frappe.throw(_("الخامة المختارة لم تعد متاحة."))
	form = montage._options({"item_code": item_code or "stock", "rotation": rotation, "width_mm": width_mm, "height_mm": height_mm,
		"qty": qty, "side_mm": side_mm, "lead_mm": lead_mm, "trail_mm": trail_mm, "gap_mm": gap_mm})
	w, h, q, gap = (form[k] for k in ("width_mm", "height_mm", "qty", "gap_mm"))
	pince = montage._number(pince_mm, "مسكة الورق", 0, 1000) if press["kind"] == "offset" else 0
	gutter = montage._number(gutter_mm, "مساحة القلب", 0, 1000) if method == "bascule" else 0
	grip = montage._number(grip_mm, "مسكتا الورق", 0, 1000) if method == "double-pince" else 0
	if press["kind"] == "offset":
		form["lead_mm"] += flt(press.get("bar"))  # the colour bar stands at the end of the sheet
	orientations = [(a, b) for key, a, b in (("fixed", w, h), ("rotated", h, w)) if rotation in ("auto", key)]
	choices, short, length_limited = [], [], []
	loss = {"sheets": 0, "percent": 0, "start": 0, "end": 0, **(press.get("loss") or {})}
	price_access = montage.can_view_cost()
	rates = None
	if block_spec and press["kind"] == "roll":
		from atelier.regular_roll import regular_roll
		from atelier.pricing_followup import price_roll, roll_rates
		from atelier.pricing_math import amount
		from atelier.simple import _is_manager

		raw = frappe.parse_json(block_spec)
		if not isinstance(raw, dict):
			frappe.throw(_("راجع إعدادات البلوك"))
		grid = {k: montage._number(raw.get(k), k, 0, 10000) for k in ("limit", "inset", "across", "between")}
		grid["arrow"] = montage._number(raw.get("arrow", 0), "arrow", 0, 10000)
		grid.update(columns=montage._number(raw.get("columns"), "التقسيم", 1, 20, integer=True),
			fill=raw.get("fill") is True, independent=raw.get("independent") is True)
		if price_access and _is_manager():
			rates = roll_rates()
	else:
		block_spec = None
	for code, item in media.items():
		W, H = item["width_mm"], item["height_mm"]
		if (base and item["group"] != base["group"] and not (block_spec and _same_roll(base, item))) or (press["kind"] == "roll") != (item["kind"] == "roll") or not accepts(press, W, H):
			continue
		if press["kind"] == "offset":
			W, H = sorted((W, H), reverse=not short_grip)  # the grippers hold the bottom edge
		usable = W - 2 * form["side_mm"]
		if item["kind"] == "roll":
			if not any(a <= usable for a, _b in orientations):
				continue
			layout = regular_roll(form, W, grid) if block_spec else montage._layout(form, W, press["width_mm"])
			if not layout:
				continue
			area = roll_draw(layout["consumed_m2"], W, loss)["draw"]
			need = math.ceil(round(area * 1000, 8)) / 1000
			restricted = None
			if H and layout["length_mm"] + loss["start"] + loss["end"] > H:
				restricted = H
				if not block_spec:
					length_limited.append({"code": code, "name": item["item_name"], "need_mm": layout["length_mm"], "max_mm": H})
					continue
			active = item["open_length_mm"]
			if (restricted is None and active is not None and (active or not item["closed_rolls"]) and item["available"] >= need
					and need > active * W / 1e6 + 1e-8):
				length_limited.append({"code": code, "name": item["item_name"], "need_mm": layout["length_mm"],
					"max_mm": active, "active": True})
				if not block_spec:
					continue
				restricted = active
		else:
			usable_h = H - form["lead_mm"] - form["trail_mm"]
			folded = method in ("bascule", "double-pince")
			if method == "bascule":
				usable = W / 2 - gutter - max(form["side_mm"], 0)
				usable_h -= pince
			elif method == "double-pince":
				if W <= H and not short_grip:
					usable = W / 2 - max(form["side_mm"], grip)
					usable_h -= pince
				else:
					usable_h = H / 2 - max(form["lead_mm"], form["trail_mm"] + pince, grip)
			else:
				usable_h -= pince
			per = max(max(0, math.floor((usable + gap) / (a + gap))) * max(0, math.floor((usable_h + gap) / (b + gap)))
				for a, b in orientations)
			if folded:
				per *= 2
			if not per:
				continue
			good = math.ceil(q / per)
			need = sheet_draw(good, loss)["need"]
			area = need * W * H / 1e6
		entry = {"code": code, "name": item["item_name"], "need": need, "uom": item["uom"],
			"short": round(max(0, need - item["available"]), 3), "waste": round(area - q*w*h/1e6, 6)}
		if item["kind"] == "sheet":
			entry.update(per_sheet=per, good=good)
		price = montage._purchase(code, company) if price_access and not block_spec else None
		entry["cost"] = round(float(price.rate) * (area if item["kind"] == "roll" else need), 2) if price else None
		if block_spec:
			entry.update(layout, limited=restricted)
			entry["cost"] = None
			if rates and any(m["item_code"]==code and m.get("rate") for m in rates["materials"]) and sum(
				1 for m in rates["materials"] if m["stock_uom"]=="قارورة" and "encre" in m["item_name"].lower() and m.get("rate"))>=4:
				length = amount(2*(w+h))*layout["produced"]/1000
				quote = price_roll(code, q, layout["produced"], layout["blocks"], amount(area), length, raw, rates, amount(w)*amount(h)*layout["produced"]/1000000)
				entry.update(cost=quote["cost"], sale=quote["sale"])
		(short if entry["short"] or entry.get("limited") is not None else choices).append(entry)
	if block_spec:
		choices.sort(key=lambda r:(r["waste"],r["cost"] or math.inf,r["code"]))
		missing = [w for w in (1060, 1270) if not any(x["width"] == w for x in choices + short)]
		return dict(choices=choices, short=short, length_limited=[], basis="blocks", missing=missing)
	priced = bool(choices) and all(r["cost"] is not None for r in choices)
	choices.sort(key=lambda r: (r["cost"] if priced else r["waste"], r["waste"], r["code"]))
	return {"choices": choices, "short": short, "length_limited": length_limited, "basis": "cost" if priced else "waste"}


def subcontract_bills(project):
	"""Active net amounts per order line, excluding canceled documents and including returns."""
	if not project or not frappe.db.has_column("Purchase Invoice Item", "atelier_sales_line"):
		return {}
	return {row.order_line: row for row in frappe.db.sql("""select i.atelier_sales_line as order_line,
			sum(i.base_net_amount) amount, max(case when d.is_return=0 then d.name end) invoice
		from `tabPurchase Invoice Item` i join `tabPurchase Invoice` d on d.name=i.parent
		where i.project=%s and d.docstatus=1 and ifnull(i.atelier_sales_line, '')!=''
		group by i.atelier_sales_line""", project, as_dict=True)}


def print_plans(lines, supplier=None):
	plans = {}
	for line in lines:
		plan = montage.read_plan(line.get("atelier_montage")) or {}
		execution = plan.get("execution") or {}
		if execution.get("mode") == "outside" and (not supplier or execution["supplier"] == supplier):
			plans[line.name] = plan
	return plans


def unallocated_bills(project):
	"""Supplier invoices with project-level costs, including historical bills without a category."""
	if not project:
		return []
	has_line = frappe.db.has_column("Purchase Invoice Item", "atelier_sales_line")
	scope = "ifnull(i.atelier_cost_scope, '')" if frappe.db.has_column("Purchase Invoice Item", "atelier_cost_scope") else "''"
	return frappe.db.sql(f"""select d.name invoice, d.supplier, {scope} scope, sum(i.base_net_amount) amount
		from `tabPurchase Invoice Item` i join `tabPurchase Invoice` d on d.name=i.parent
		left join `tabItem` it on it.name=i.item_code
		where i.project=%s and d.docstatus=1 and ifnull(it.is_stock_item, 0)=0
		{"and ifnull(i.atelier_sales_line, '')=''" if has_line else ""}
		group by d.name, d.supplier, scope order by d.name""", project, as_dict=True)


def subcontract_costs(project, plans):
	"""Use the same invoice/estimate decision in the card and the margin report."""
	bills = subcontract_bills(project)
	unallocated = unallocated_bills(project)
	unresolved = {r.supplier for r in unallocated if r.scope != "other"}
	lines = {}
	for name, plan in plans.items():
		if bill := bills.get(name):
			lines[name] = {"type": _("فاتورة المورد"), "amount": flt(bill.amount), "invoice": bill.invoice}
		elif plan["execution"]["supplier"] not in unresolved:
			lines[name] = {"type": _("تقدير المورد"), "amount": flt(plan["supplier_fee"])}
	extras = [{"type": _("مصروف مورد") if b.scope == "other" else _("فاتورة مورد غير موزّعة"),
		"amount": flt(b.amount), "invoice": b.invoice, "scope": b.scope} for b in unallocated]
	return lines, extras


def issued_roll_costs(so):
	"""Only submitted issues traced to this order line may replace its estimate."""
	if not so.project or not frappe.db.has_column("Stock Entry", "atelier_sales_line"):
		return {}
	rows = frappe.db.sql("""select se.atelier_sales_line, d.item_code, sum(d.amount)
		from `tabStock Entry` se join `tabStock Entry Detail` d on d.parent=se.name
		where se.docstatus=1 and se.stock_entry_type='Material Issue' and se.project=%s
		and coalesce(se.atelier_sales_line,'')!='' group by se.atelier_sales_line,d.item_code""", so.project)
	return {(line,code):flt(value) for line,code,value in rows}


def order_costs(so):
	from atelier import ink, studio

	plans = print_plans(so.items)
	print_costs, extras = subcontract_costs(so.project, plans)
	if not plans:
		extras = [r for r in extras if r["scope"] == "other"]
	costs = []
	models = ink.rates(so.company)
	import hashlib
	from atelier.pricing_followup import frozen_rolls
	saved = frozen_rolls(so.name)
	issued = issued_roll_costs(so) if saved else {}
	for line in so.items:
		plan = montage.actual_plan(line) or {}
		setup = plan.get("execution")
		if not setup:
			continue
		label = frappe.utils.strip_html(line.description or line.item_name)
		snap = saved.get(line.name)
		if snap and snap["signature"] == hashlib.sha256(line.atelier_montage.encode()).hexdigest():
			from atelier.pricing_math import cash
			result = snap["result"]
			parts = result["parts"]
			value = cash(result["cost"])
			posted = issued.get((line.name,line.get("atelier_material")))
			if posted is not None:
				value += cash(posted) - cash(parts["material"])
				learned = ink.estimate(plan,models)
				if learned is not None:
					value += cash(learned) - cash(parts["ink"])
			costs.append({"row": line.name, "label": label,
				"type": _("تكلفة الرولو بعد صرف الخامة") if posted is not None else _("تكلفة الرولو عند الحفظ شاملة التشغيل"),
				"amount": float(value), "issued": posted, "reserve": float(cash(parts.get("reserve",0)))})
			continue
		prices = studio.purchase(plan, so.company)
		if prices:
			known = all(p["cost"] is not None for p in prices)
			lost = round(sum(p["lost"] for p in prices), 2) if known else 0
			costs.append({"row": line.name, "label": label, "type": _("خامات المونتاج"), "amount": (
				round(sum(p["cost"] for p in prices) - lost, 2) if known else None)})
			if lost:
				costs.append({"row": line.name, "label": label, "type": _("خامة الضبط والتالف"), "amount": lost})
		if plates := plate_cost(plan["input"], so.company, (plan.get("plate_stock") or {}).get("qty")):
			if plates["cost"] != 0:
				costs.append({"row": line.name, "label": label, "type": _("الألواح والضبط"), "amount": plates["cost"]})
		if setup["mode"] == "outside":
			if charge := print_costs.get(line.name):
				costs.append({"row": line.name, "label": label, **charge})
		elif (amount := ink.estimate(plan, models)) is not None:
			costs.append({"row": line.name, "label": label, "type": _("حبر الطباعة"), "amount": amount})
	return costs + [{"label": r["invoice"], **r} for r in extras]


def subcontract_lines(order, *, lock=False):
	so = frappe.get_doc("Sales Order", order)
	so.check_permission("read")
	if so.company != montage._company() or so.docstatus == 2 or not so.project:
		frappe.throw(_("اختر طلبًا نشطًا مرتبطًا بمشروع."))
	if lock:
		billed = {row[0] for row in frappe.db.sql("""select i.atelier_sales_line
			from `tabPurchase Invoice Item` i join `tabPurchase Invoice` d on d.name=i.parent
			where i.project=%s and d.docstatus=1 and d.is_return=0 and ifnull(i.atelier_sales_line, '')!=''
			for update""", so.project)}
	else:
		billed = {key for key, row in subcontract_bills(so.project).items() if row.invoice}
	rows = []
	for line in so.items:
		plan = montage.read_plan(line.get("atelier_montage")) or {}
		info = plan.get("execution") or {}
		if info.get("mode") != "outside" or line.name in billed:
			continue
		rows.append({"id": line.name, "label": line.description or line.item_name,
			"supplier": info["supplier"], "amount": plan["supplier_fee"]})
	return so, rows


@frappe.whitelist()
def unbilled_print_lines(order, supplier):
	from atelier.simple import _need_buying

	_need_buying()
	_, rows = subcontract_lines(order)
	return [{key: row[key] for key in ("id", "label")} for row in rows if row["supplier"] == supplier]


def rate_templates(company):
	if not montage.can_view_cost():
		return []
	return frappe.parse_json(frappe.db.get_default("atelier_print_rates:" + company) or "[]")


@frappe.whitelist(methods=["POST"])
def manage_studio_option(action, info=None, press_id=None):
	from atelier.simple import _manager_only

	_manager_only()
	company = montage._company()
	frappe.db.get_value("Company", company, "name", for_update=True)
	if action in ("archive", "restore", "remove"):
		rows = presses(company)[1:]
		row = next((p for p in rows if p["id"] == press_id), None)
		if not row:
			frappe.throw(_("الماكينة غير متوفرة."))
		# Historical plans still resolve their original press.
		if action == "remove":
			for dt, field in (("Sales Order Item", "atelier_montage"), ("Quotation", "atelier_offer")):
				if frappe.db.has_column(dt, field) and frappe.db.exists(dt, {field: ["like", "%" + press_id + "%"]}):
					frappe.throw(_("الماكينة مرتبطة بمستند سابق. استخدم التعطيل لحفظ سجله."))
			from atelier.montage_saved import uses_press
			if uses_press(press_id):
				frappe.throw(_("الماكينة مستعملة في مونتاج محفوظ. أوقفها بدل حذفها."))
			rows.remove(row)
		elif action == "restore":
			row.pop("archived", None)
		else:
			row["archived"] = True
			row.pop("main", None)
		frappe.db.set_default("atelier_presses:" + company, json.dumps(rows, ensure_ascii=False))
		return presses(company)
	if action not in ("save", "delete") or not montage.can_view_cost():
		frappe.throw(_("غير مسموح"), frappe.PermissionError)
	info = frappe.parse_json(info)
	clean, _press = execution({"execution": info, "kind": info.get("tech")}, company)
	if clean["mode"] != "outside":
		frappe.throw(_("اختر موردًا."))
	keys = ("supplier", "tech", "source", "basis")
	rows = [r for r in rate_templates(company) if any(r[k] != clean[k] for k in keys)]
	if action == "save":
		rows.append(clean)
	frappe.db.set_default("atelier_print_rates:" + company, json.dumps(rows, ensure_ascii=False))
	return rows
