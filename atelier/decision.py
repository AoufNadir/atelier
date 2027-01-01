"""What helps the manager decide a price in the order and offer window. Read only.

The cost comes from `offers.line_costs`. This adds what the workshop already knows: the least margin it accepts,
what it sold the same work for, how long similar designs really took, and the material that will run short.
"""
import re
from statistics import median

import frappe
from frappe.utils import flt

from atelier import api

FLOOR_KEY = "atelier_floor_margin"
FLOOR_DEFAULT = 20
SPACES = re.compile(r"[^\w×.]+")
SIZE = re.compile(r"(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)", re.I)
FILLERS = {"في", "من", "على", "مع", "او", "الى", "عدد", "قطعة", "de", "du", "des", "la", "le", "les", "et", "en", "pour", "avec"}


def floor_margin():
	"""The least margin the workshop accepts, on the selling price."""
	value = frappe.db.get_default(FLOOR_KEY)
	return FLOOR_DEFAULT if value in (None, "") else flt(value)


def save_floor(value):
	frappe.db.set_default(FLOOR_KEY, str(max(0, min(90, flt(value)))))


def words(text):
	"""A description as comparable words: «بطاقات زيارة، وجهان» and «بطاقات الزيارة وجهان» are the same work."""
	text = SIZE.sub(lambda m: f" {m[1]}×{m[2]} ", frappe.utils.strip_html(text or "").lower().replace(",", "."))
	text = re.sub("[\u064b-\u0652\u0640]", "", text).translate(str.maketrans("أإآةى٠١٢٣٤٥٦٧٨٩", "اااهي0123456789"))
	out = set()
	for w in SPACES.sub(" ", text).split():
		w = w.strip(".")
		if len(w) > 4 and w.startswith("وال"):
			w = w[3:]
		elif len(w) > 4 and w.startswith("ال"):
			w = w[2:]
		if w and w not in FILLERS:
			out.add(w)
	return out


def alike(a, b):
	"""From 0 to 1. Two different sizes are two different products, and a shared number alone says nothing."""
	both = a & b
	if not any(not w[0].isdigit() for w in both):
		return 0
	sizes = [{w for w in x if "×" in w} for x in (a, b)]
	if sizes[0] and sizes[1] and sizes[0] != sizes[1]:
		return 0
	return len(both) / len(a | b)


def _sold(company):
	adds = "i.atelier_additions," if frappe.db.has_column("Sales Order Item", "atelier_additions") else ""
	return frappe.db.sql(f"""select i.description, i.item_name, i.rate, i.qty, {adds} i.atelier_unit unit, so.customer, so.transaction_date date
		from `tabSales Order Item` i join `tabSales Order` so on so.name=i.parent
		where so.company=%s and so.docstatus<2 and i.rate>0 and ifnull(i.atelier_price_pending,0)=0
		order by so.transaction_date desc, so.creation desc limit 800""", (company,), as_dict=True)


def _measured(row):
	"""Billable quantity, as the order stores it: area, length or pieces."""
	from atelier.simple import units

	qty = flt(row.get("qty"))
	calc = next((u["calc"] for u in units() if u["name"] == row.get("unit")), "count")
	return qty * (flt(row.get("width")) * flt(row.get("height")) if calc == "area" else flt(row.get("length")) if calc == "length" else 1)


def past_prices(rows, price_kind, company):
	"""The last three unit prices of the same work, for the same kind of client and a comparable quantity."""
	sold, kinds, out = None, {}, {}
	for index, row in enumerate(rows):
		mine, qty = words(row.get("text")), _measured(row)
		if not mine or qty <= 0:
			continue
		if sold is None:
			from atelier.additions import print_rate
			sold = _sold(company)
			for s in sold:
				s.words = words(s.description or s.item_name)
		found = []
		for s in sold:
			if (s.unit or "") != (row.get("unit") or "") or not qty / 3 <= flt(s.qty) <= qty * 3 or alike(mine, s.words) < 0.5:
				continue
			if s.customer not in kinds:
				kinds[s.customer] = api._price_kind(s.customer)
			if kinds[s.customer] == price_kind:
				found.append({"rate": print_rate(s), "date": str(s.date), "qty": flt(s.qty)})
				if len(found) == 3:
					break
		if found:
			out[str(index)] = found
	return out


def _designs(company):
	"""Designs whose real time was recorded, newest first: words and minutes for one design."""
	from atelier.calculator import archive_batch
	from atelier.pricing_followup import _key

	names = frappe.db.sql_list("""select name from `tabSales Order` where company=%s and docstatus<2
		order by transaction_date desc, creation desc limit 300""", (company,))
	out = []
	records = archive_batch([_key("time", n) for n in names])
	timed = {x["row"]: x for rec in records.values() for x in (rec[0]["items"] if rec else [])
		if x.get("service") == "design" and not x.get("outside") and flt(x.get("seconds")) > 0}
	if not timed:
		return out
	for line in frappe.get_all("Sales Order Item", {"name": ["in", list(timed)]}, ["name", "description", "item_name", "qty"], order_by="creation desc"):
		x = timed[line.name]
		out.append((words(line.description or line.item_name), (flt(x["seconds"]) / 60 + flt(x.get("revisions"))) / max(1, flt(line.qty))))
	return out


def design_time(rows, company):
	"""Expected minutes of each design from the time similar ones really took. Nothing similar: no guess."""
	out, history = {}, None
	for index, row in enumerate(rows):
		if row.get("service") != "design" or row.get("outside"):
			continue
		if history is None:
			history = _designs(company)
		mine = words(row.get("text"))
		near = [m for w, m in history if alike(mine, w) >= 0.4][:7]
		every = not near and len(history) >= 3
		if every:
			near = [m for _w, m in history[:15]]
		if near:
			out[str(index)] = {"minutes": max(1, round(median(near) * flt(row.get("qty") or 1))), "count": len(near), "any": every,
				"from": round(min(near)), "to": round(max(near))}
	return out


def shortages(needs, company):
	from atelier.materials import store_for

	store, out = store_for(company), []
	for code, need in needs.items():
		bin_ = frappe.db.get_value("Bin", {"item_code": code, "warehouse": store}, ["actual_qty", "reserved_qty"], as_dict=True)
		have = max(0, flt(bin_.actual_qty) - max(0, flt(bin_.reserved_qty))) if bin_ else 0
		if need > have + 1e-6:
			item = frappe.db.get_value("Item", code, ["item_name", "stock_uom"], as_dict=True)
			out.append({"item_code": code, "name": item.item_name if item else code, "uom": item.stock_uom if item else "",
				"need": round(need, 3), "have": round(have, 3)})
	return out


@frappe.whitelist(methods=["POST"])
def order_decision(lines, customer_type=None):
	"""The cost of the order or offer being written, with what is needed to judge its price. Managers only."""
	from atelier.calculator import margins
	from atelier.offers import line_costs

	data = line_costs(lines, customer_type, estimate=True)  # checks the permission first
	rows, company = frappe.parse_json(lines) or [], api._company()
	data["decision"] = {"floor": floor_margin(), "margins": margins(), "time": design_time(rows, company),
		"past": past_prices(rows, "Company" if customer_type == "Company" else "Individual", company),
		"short": shortages(data["needs"], company)}
	return data
