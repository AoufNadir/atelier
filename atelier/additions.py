"""What the workshop does to a line beside printing it (cutting, rings, wrapping…) and how the order reaches the client.

One rule sells every addition: its number × its price, never under its least price. Cutting is counted by the metre the
knife travels, what is counted by the piece, putting up by the hour. The line's own rate holds the print and its additions
together; the amounts kept here say which part of it each addition is.

What an addition costs is another matter: the minutes and the goods it takes. That is never sent by the window: it is
worked out here and frozen with the order's recorded work, where only who sees costs reads it."""
import json
import math
import re

import frappe
from frappe import _
from frappe.utils import cint, flt

FIELD = "atelier_additions"
DELIVERY = "atelier_delivery"
BY = ("perimeter", "step", "piece", "hour")
SKYCUT = {"name": "قص SkyCut", "by": "perimeter", "minutes": 0.17, "step": 0, "item": "", "per": 0, "first": 1, "show": 0}
WEED = {"name": "نزع الزوائد والكبس", "by": "piece", "minutes": 3, "step": 0, "item": "", "per": 0, "first": 0, "show": 0}
DEFAULTS = [
	{"name": "قص يدوي", "by": "perimeter", "minutes": 0.5, "step": 0, "item": "", "per": 0, "first": 1, "show": 0},
	SKYCUT,
	{"name": "Anneaux", "by": "step", "minutes": 0.5, "step": 50, "item": "", "per": 1, "first": 1, "show": 1},
	{"name": "تغليف", "by": "piece", "minutes": 3, "step": 0, "item": "", "per": 0, "first": 1, "show": 0},
	{"name": "تركيب", "by": "hour", "minutes": 60, "step": 0, "item": "", "per": 0, "first": 1, "show": 1},
	{"name": "لحام الحواف", "by": "perimeter", "minutes": 1, "step": 0, "item": "", "per": 0, "first": 0, "show": 0},
	WEED,
]
# where a price starts before the workshop writes its own: never under what the work costs with the usual margin
START = {"machine": (10, 200), "perimeter": (15, 200), "step": (20, 0), "piece": (50, 0), "hour": (1000, 1000)}
MACHINE = re.compile(r"sky\s*cut|plotter|بلوتر|ماكين|machine", re.I)
CUT = re.compile(r"قص|cut|d[eé]coup|coupe", re.I)
READY = 2  # minutes to load the cutting machine and read its marks, once for each line
SHAPED = 3  # letters and drawings with no cutting line to measure: about three times their frame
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


def cutting(row):
	"""Who cuts: "machine", "hand", or "" for what is not a cut. The name says it, so nothing more is asked."""
	name = row.get("name") or ""
	return "" if row.get("by") != "perimeter" else "machine" if MACHINE.search(name) else "hand" if CUT.search(name) else ""


def by_machine(row):
	"""The line asks for the cutting machine: its cost is the addition's, not the montage's as well."""
	return any(isinstance(a, dict) and cutting(a) == "machine" for a in row.get("additions") or [])


def unit_cost(row):
	"""What one metre, piece or hour of an addition costs the workshop."""
	found = costs([{**row, "n": 1}], ready=0)[0]
	return found["work"] + found["goods"]


def _tidy(value):
	"""A price as it is said: up to the next round figure of its size."""
	step = next(s for top, s in ((5, 1), (50, 5), (200, 10), (2000, 50), (math.inf, 100)) if value < top)
	return math.ceil(round(value / step, 6)) * step


def proposed(row):
	"""(price, least price) for an addition that has none yet."""
	from atelier.calculator import margins

	price, least = START["machine" if cutting(row) == "machine" else row["by"]]
	margin = min(90, max(0, flt(margins().get("Individual", 40))))
	return max(price, _tidy(unit_cost(row) * 100 / (100 - margin))), least


def listed(rows):
	"""The workshop's list as the window reads it. What has no price yet receives a proposal; nothing written is changed."""
	out = []
	for raw in rows:
		row = {**raw, "cut": cutting(raw)}
		if row.get("price") in (None, "") or row.get("min") in (None, ""):
			price, least = proposed({**definition(row), "name": row.get("name") or ""})
			row["price"] = price if row.get("price") in (None, "") else row["price"]
			row["min"] = least if row.get("min") in (None, "") else row["min"]
		out.append(row)
	return out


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


def _knife(line):
	"""Metres to cut for one piece, when the line's montage knows the shape of its pieces."""
	from atelier.montage_files import cut_metres

	try:
		raw = (json.loads(line.get("atelier_montage") or "null") or {}).get("input") or {}
	except (ValueError, AttributeError):
		return 0
	return cut_metres(raw) if raw.get("studio") and raw.get("kind") != "booklet" else 0


def number(by, step, line, typed, own=False, shaped=False):
	"""Metres to cut, rings, pieces or hours. What the user wrote is kept (`own`); else the size and the montage say it.
	A line without a size has no edges to measure: its number comes from the window."""
	if own:
		return _figure(typed, 1_000_000)
	w, h = flt(line.get("atelier_width")), flt(line.get("atelier_height"))
	pieces = flt(line.get("atelier_pieces"))
	if by == "perimeter" and line.get("atelier_montage") and (around := _knife(line)):
		return round(around * (pieces if w > 0 and h > 0 and pieces > 0 else flt(line.get("qty"))) * (SHAPED if shaped else 1), 2)
	if by in ("perimeter", "step") and w > 0 and h > 0 and pieces > 0:  # sold by its area: the size is in the unit's scale
		if "سم" in (line.get("atelier_size") or ""):
			w, h = w / 100, h / 100
		if by == "perimeter":
			return round(2 * (w + h) * pieces * (SHAPED if shaped else 1), 2)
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
		own, shaped = bool(cint(raw.get("own"))), cutting(row) == "machine" and bool(cint(raw.get("shaped")))
		row["n"] = number(row["by"], row["step"], line, raw.get("n"), own, shaped)
		row["show"] = 1 if cint(raw.get("show")) else 0
		price = _figure(raw.get("price"), 10_000_000)
		row.update({k: 1 for k, v in (("own", own), ("shaped", shaped and not own)) if v})
		if cutting(row) == "machine":
			row["pieces"] = flt(line.get("atelier_pieces")) or flt(line.get("qty"))
		if price:
			row.update(price=price, min=_figure(raw.get("min"), 10_000_000), qty=flt(line.get("qty")))
			row["amount"] = sale(row)
		out.append(row)
	return json.dumps(out, ensure_ascii=False) if out else None


def sale(row):
	"""What the client pays for one addition."""
	n, price = flt(row.get("n")), flt(row.get("price"))
	return max(flt(row.get("min")), math.floor(round(n * price * 100, 4) + 0.5) / 100) if n > 0 and price > 0 else 0


def _raw(line):
	try:
		return json.loads(line.get(FIELD) or "null")
	except ValueError:
		return None


def of(line):
	rows = _raw(line)
	return rows if isinstance(rows, list) else []


PRICES = ("price", "min", "amount")


def for_window(line, money=True):
	"""The additions as the order window reads them. Who sees no price receives none."""
	return [{**{k: v for k, v in r.items() if money or k not in PRICES}, "cut": cutting(r)} for r in of(line)]


def print_rate(line):
	"""The unit price of a sold line without its additions."""
	sold, qty = 0, 0
	for r in of(line):
		sold, qty = sold + flt(r.get("amount")), flt(r.get("qty")) or qty
	if not (sold and qty):
		return flt(line.get("rate"))
	rate = max(0, flt(line.get("rate")) - sold / qty)
	return round(rate, 2) if abs(rate - round(rate, 2)) < 2e-6 else round(rate, 9)


def split(line):
	"""A priced line on the client's paper: what stays in its own row, and a row for each addition that has one.
	None when nothing leaves it. An invoice for a part of the order takes the same part of each addition."""
	rows = [r for r in of(line) if r.get("show") and flt(r.get("amount")) > 0 and flt(r.get("qty")) > 0]
	qty, amount = flt(line.get("qty")), flt(line.get("amount"))
	if not rows or not qty or not amount or cint(line.get("atelier_price_pending")):
		return None
	out = []
	for r in rows:
		part = qty / flt(r["qty"])
		part = round(part) if abs(part - round(part)) < 1e-9 else part
		total = round(flt(r["amount"]) * part, 2)
		whole = abs(round(flt(r["n"]) * flt(r["price"]), 2) - flt(r["amount"])) > 0.011  # its least price, not a number × a price
		n = (1 if qty > 0 else -1) if whole else round(flt(r["n"]) * part, 3)
		out.append({"name": r["name"], "by": "" if whole else r["by"], "n": n, "price": abs(total) if whole else flt(r["price"]), "amount": total})
	rest = round(amount - sum(r["amount"] for r in out), 2)
	if rest * amount <= 0:  # the line was sold for less than its additions: they are named, not priced apart
		return None
	return {"amount": rest, "rate": rest / qty, "rows": out, "names": [r["name"] for r in of(line) if r.get("show") and r not in rows]}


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
	from atelier import api
	from atelier.stock_cost import sale_rates

	return flt(sale_rates(api._company(), [code]).get(code))


def _hours(pricing, share):
	"""An hour of work by hand, and an hour of the cutting machine with who runs it."""
	from atelier.labour import worker_hour

	known = pricing["finishRate"] or pricing["finishConfigured"]
	return (flt(worker_hour()) * (1 if pricing["detailed"] else 1 + share),
		(flt(pricing["printRate"]) + flt(pricing["finishRate"] if known else 350)) * (1 if known else 1 + share))


def costs(rows, ready=READY):
	"""The cost of each addition: the time it takes, the goods, and the running share the workshop adds to both."""
	from atelier.labour import overhead, rates

	pricing, share = rates(), flt(overhead()) / 100
	hour, machine = _hours(pricing, share)
	out = []
	for r in rows:
		mine = cutting(r) == "machine"
		minutes, need = flt(r["n"]) * flt(r["minutes"]) + (ready + flt(r.get("pieces")) / 60 if mine and flt(r["n"]) else 0), flt(r["n"]) * flt(r["per"]) if r.get("item") else 0
		price = _price(r["item"]) if need else 0
		goods_cost = round(need * price, 2)
		out.append({"name": r["name"], "n": r["n"], "minutes": round(minutes, 2), "item": r["item"] if need else "", "goods": goods_cost,
			"work": round(minutes / 60 * (machine if mine else hour) + goods_cost * share, 2), "gap": bool(need and not price)})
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
		kept = of(line)
		rows = costs(kept)
		found[str(index)] = {"total": round(sum(r["work"] + r["goods"] for r in rows), 2), "rows": rows,
			# what the additions with a price bring and cost: the rest stays inside the price of the print
			"sale": round(sum(flt(r.get("amount")) for r in kept), 2),
			"sold": round(sum(c["work"] + c["goods"] for r, c in zip(kept, rows, strict=True) if flt(r.get("amount"))), 2)}
		for code, qty in goods(line).items():
			need[code] = need.get(code, 0) + qty
	return found, need


@frappe.whitelist()
def addition_costs(rows):
	"""For the settings list: what one metre, piece or hour of each addition costs, what starting the job adds once, and the
	price the program proposes where none is written."""
	from atelier.simple import _cost_manager

	_cost_manager()
	out = []
	for raw in (frappe.parse_json(rows) or [])[:60]:
		row = definition(raw if isinstance(raw, dict) else {})
		one = costs([{**row, "n": 1}], ready=0)[0]
		whole = costs([{**row, "n": 1, "pieces": 1}])[0]
		price, least = proposed(row)
		out.append({"each": round(one["work"] + one["goods"], 4), "once": round(whole["work"] - one["work"], 4), "gap": one["gap"], "price": price, "min": least})
	return out


def _work(raw):
	"""The part of the kept additions that decides their cost: a new price or a word on the paper does not."""
	try:
		rows = json.loads(raw)
	except ValueError:
		return raw
	return [{k: v for k, v in r.items() if k not in (*PRICES, "qty", "show", "own", "shaped")} for r in rows] if isinstance(rows, list) else raw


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
		kept = (entry or {}).get("adds") or {}
		if kept.get("spec") == raw or (kept and _work(kept["spec"]) == _work(raw)):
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
