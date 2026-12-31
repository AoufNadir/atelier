"""What the workshop does to a line beside printing it (cutting, rings, wrapping…) and how the order reaches the client.

An addition is written on its line: its number, the worker's minutes and the goods it takes. Amounts are never sent by the
window: they are worked out here and frozen with the order's recorded work, where only who sees costs reads them."""
import json
import math
import re

import frappe
from frappe import _
from frappe.utils import cint, flt

FIELD = "atelier_additions"
DELIVERY = "atelier_delivery"
BY = ("perimeter", "step", "piece", "hour")
DEFAULTS = [
	{"name": "القص", "by": "perimeter", "minutes": 0.5, "step": 0, "item": "", "per": 0, "first": 1},
	{"name": "Anneaux", "by": "step", "minutes": 0.5, "step": 50, "item": "", "per": 1, "first": 1},
	{"name": "تغليف", "by": "piece", "minutes": 3, "step": 0, "item": "", "per": 0, "first": 1},
	{"name": "لحام الحواف", "by": "perimeter", "minutes": 1, "step": 0, "item": "", "per": 0, "first": 0},
	{"name": "تركيب", "by": "hour", "minutes": 60, "step": 0, "item": "", "per": 0, "first": 0},
]
RING = re.compile(r"anneau|[oœ]e?illet|eyelet|حلق", re.I)
CARRIAGE = re.compile(r"نقل|توصيل|livraison|transport|delivery", re.I)


def defaults():
	"""The list before the workshop edits it. The rings it already stocks are linked by their name."""
	rows = [dict(r) for r in DEFAULTS]
	found = next((i.name for i in frappe.get_all("Item", filters={"disabled": 0, "is_stock_item": 1},
		or_filters=[["item_name", "like", f"%{w}%"] for w in ("annea", "illet", "eyelet", "حلق")], fields=["name", "item_name"], order_by="creation")
		if RING.search(i.item_name or "")), "")
	for r in rows:
		if r["by"] == "step":
			r["item"] = found
	return rows


def _figure(value, high):
	value = flt(value)
	return round(min(high, max(0, value)), 4) if math.isfinite(value) else 0


def definition(row):
	"""One entry of the workshop's list, or the copy a line keeps of it."""
	by = row.get("by") if row.get("by") in BY else "piece"
	item = str(row.get("item") or "").strip()[:140]
	return {"name": " ".join(str(row.get("name") or "").split())[:60], "by": by, "minutes": _figure(row.get("minutes"), 600),
		"step": (_figure(row.get("step"), 1000) or 50) if by == "step" else 0,
		"item": item if item and frappe.db.get_value("Item", item, "is_stock_item") else "", "per": _figure(row.get("per"), 1000) if item else 0}


def number(by, step, line, typed):
	"""Metres around the pieces, rings, pieces or hours. A line without a size has no edges to measure: its number is typed."""
	w, h = flt(line.get("atelier_width")), flt(line.get("atelier_height"))
	pieces = flt(line.get("atelier_pieces"))
	if by in ("perimeter", "step") and w > 0 and h > 0 and pieces > 0:  # sold by its area: the size is in the unit's scale
		if "سم" in (line.get("atelier_size") or ""):
			w, h = w / 100, h / 100
		if by == "perimeter":
			return round(2 * (w + h) * pieces, 2)
		return 2 * (math.ceil(round(w * 100 / step, 6)) + math.ceil(round(h * 100 / step, 6))) * pieces
	return _figure(typed, 1_000_000)


def pack(rows, line, delivery=False):
	"""The additions of one line as the order keeps them, or None."""
	if delivery:
		return json.dumps({"delivery": 1})
	out, seen = [], set()
	for raw in rows or []:
		if not isinstance(raw, dict):
			continue
		row = definition(raw)
		if not row["name"] or row["name"] in seen or len(out) >= 20:
			continue
		seen.add(row["name"])
		row["n"] = number(row["by"], row["step"], line, raw.get("n"))
		row["show"] = 1 if cint(raw.get("show")) else 0
		out.append(row)
	return json.dumps(out, ensure_ascii=False) if out else None


def _raw(line):
	try:
		return json.loads(line.get(FIELD) or "null")
	except ValueError:
		return None


def of(line):
	rows = _raw(line)
	return rows if isinstance(rows, list) else []


def is_delivery(line):
	"""The line «توصيل» that the client pays, written by the order's delivery choice."""
	rows = _raw(line)
	return isinstance(rows, dict) and bool(rows.get("delivery"))


def shown(line):
	"""The names the client reads under the line."""
	return [r["name"] for r in of(line) if r.get("show")]


def told(line, lang="ar"):
	"""What the worker has to do, with its number."""
	unit = {"perimeter": " m", "hour": " h"} if lang == "fr" else {"perimeter": " م", "hour": " ساعة"}
	return [r["name"] + (f' {flt(r["n"]):g}{unit.get(r["by"], "")}' if flt(r.get("n")) and r["by"] != "piece" else "") for r in of(line)]


def goods(line):
	need = {}
	for r in of(line):
		if r.get("item") and flt(r["n"]) * flt(r["per"]) > 0:
			need[r["item"]] = need.get(r["item"], 0) + flt(r["n"]) * flt(r["per"])
	return need


def _price(code):
	from atelier import api, materials

	rate = flt(frappe.db.get_value("Bin", {"item_code": code, "warehouse": materials.store_for(api._company())}, "valuation_rate"))
	return rate if rate > 0 else flt(frappe.db.get_value("Item", code, "last_purchase_rate"))


def costs(rows):
	"""The cost of each addition: the worker's time, the goods, and the running share the workshop adds to both."""
	from atelier.labour import overhead, rates, worker_hour

	pricing, share = rates(), flt(overhead()) / 100
	hour = flt(worker_hour()) * (1 if pricing["detailed"] else 1 + share)
	out = []
	for r in rows:
		minutes, need = flt(r["n"]) * flt(r["minutes"]), flt(r["n"]) * flt(r["per"]) if r.get("item") else 0
		price = _price(r["item"]) if need else 0
		goods_cost = round(need * price, 2)
		out.append({"name": r["name"], "n": r["n"], "minutes": round(minutes, 2), "item": r["item"] if need else "", "goods": goods_cost,
			"work": round(minutes / 60 * hour + goods_cost * share, 2), "gap": bool(need and not price)})
	return out


def quote(lines):
	"""{index: {total, rows}} for the window, and the goods all of them take."""
	from atelier import simple

	found, need = {}, {}
	for index, row in enumerate(lines):
		if not row.get("additions") or row.get("stock_role"):
			continue
		line = simple._measure(row, flt(row.get("qty")) or 1)
		line[FIELD] = pack(row["additions"], line)
		rows = costs(of(line))
		found[str(index)] = {"total": round(sum(r["work"] + r["goods"] for r in rows), 2), "rows": rows}
		for code, qty in goods(line).items():
			need[code] = need.get(code, 0) + qty
	return found, need


def freeze(order):
	"""Keep today's cost of the additions with the order's work. A line whose additions did not change keeps its own."""
	from atelier.labour import new_row, record, save

	if not frappe.db.has_column("Sales Order Item", FIELD):
		return
	doc = frappe.get_doc("Sales Order", order)
	if not any(i.get(FIELD) for i in doc.items) and not any("adds" in x for x in record(order)["items"]):
		return
	rec = record(order, True)
	by_row = {x["row"]: x for x in rec["items"]}
	for line in doc.items:
		entry, raw = by_row.get(line.name), line.get(FIELD)
		if not raw:
			if entry:
				entry.pop("adds", None)
			continue
		if is_delivery(line):  # what the client pays goes to whoever carries the order
			raw = f"{raw}{flt(line.net_amount)}"
		if entry and (entry.get("adds") or {}).get("spec") == raw:
			continue
		if not entry:
			entry = new_row(line, {})
			rec["items"].append(entry)
		if is_delivery(line):
			entry["adds"] = {"spec": raw, "work": round(flt(line.net_amount), 2), "goods": {}, "gap": False}
			continue
		rows, stock = costs(of(line)), {}
		for r in rows:
			if r["item"]:
				stock[r["item"]] = round(stock.get(r["item"], 0) + r["goods"], 2)
		entry["adds"] = {"spec": raw, "work": round(sum(r["work"] for r in rows), 2), "goods": stock, "gap": any(r["gap"] for r in rows)}
	save(order, rec)


def frozen(entry, issued=()):
	"""The kept cost of one line's additions, without the goods whose real issue is already counted."""
	adds = entry.get("adds")
	return round(adds["work"] + sum(v for k, v in adds["goods"].items() if k not in issued), 2) if adds else 0


def set_delivery(order, amount):
	"""Delivery at the workshop's expense, once for the whole order. The client's documents never mention it."""
	from atelier import api, simple

	value = 0 if amount in (None, "") else api._amount(amount)
	if value < 0:
		frappe.throw(_("تكلفة التوصيل لا تكون سالبة."))
	if not frappe.db.has_column("Sales Order", DELIVERY):
		if not value:
			return
		simple.line_fields()
	frappe.db.set_value("Sales Order", order, DELIVERY, value, update_modified=False)


def paid_deliveries(orders):
	"""{order: what its client pays for delivery}"""
	if not orders or not frappe.db.has_column("Sales Order Item", FIELD):
		return {}
	return dict(frappe.db.sql(f"""select parent, sum(net_amount) from `tabSales Order Item`
		where parent in %s and `{FIELD}` like %s group by parent""", [orders, '%"delivery"%']))


def carriage(order, paid_by_client, booked):
	"""The delivery still to count for an order: what was expected, less what was really booked for carrying it."""
	paid_by_client = flt(paid_by_client)
	ours = flt(order.get(DELIVERY))
	paid = sum(flt(r.amount) for r in booked if CARRIAGE.search(f'{r.get("account") or ""} {r.get("description") or ""}'))
	# the client's part is already in the order's work, so a real expense takes it back out
	return round(ours - min(ours + paid_by_client, max(0, paid)), 2) if ours or paid_by_client else 0
